import asyncio
import json
import logging
import time
import weakref
from pathlib import Path
from typing import Optional
from urllib.parse import unquote

from constants import (
    AGENT_CHAT_JOB_TTL,
    AGENT_CHAT_STORE_NAME,
    GENERATION_JOB_TTL,
    GENERATION_STORE_NAME,
    LEGACY_GENERATION_STORE_NAME,
    MAX_RUNNING_JOBS,
)
from fastapi import HTTPException
from models import AgentChatRequest, ImageGenerateRequest, TextGenerateRequest
from upstream.adapt import convert_size_to_apimart, image_model_capabilities

from services.common import _job_error_text, _snapshot_job, job_expired, number_or_none
from services.agent_runtime import MAX_AGENT_ROUNDS, READ_ONLY_TOOLS, WRITE_TOOLS, prepare_canvas_commands, scope_agent_request
from services.persistence import JobStore
from utils.error_handlers import AgentCandidatePreflightRejected, ConfirmedImageFailure
from services.agent_skills import AgentSkills, SkillError, validate_skill_snapshot, validate_skill_read_args

logger = logging.getLogger(__name__)


class JobService:
    def __init__(self, assets, config, persistence, runtime, settings, upstream, conversations=None):
        self.assets = assets
        self.config = config
        self.persistence = persistence
        self.runtime = runtime
        self.settings = settings
        self.upstream = upstream
        self.conversations = conversations
        self._agent_run_locks = weakref.WeakKeyDictionary()
        self.generation_store = JobStore(
            persistence=self.persistence,
            filename=GENERATION_STORE_NAME,
            ttl=GENERATION_JOB_TTL,
            # 比 Agent 侧多排 `upstreamTasks`：那是上游任务号，不该出现在对外的任务视图里
            public_exclude=frozenset({"request", "upstreamTasks", "projectId"}),
            cache=self.runtime.generation_jobs,
            job_to_project=self.runtime.generation_job_projects,
            project_to_jobs=self.runtime.generation_job_index,
            legacy_filenames=(LEGACY_GENERATION_STORE_NAME,),
        )
        self.agent_chat_store = JobStore(
            persistence=self.persistence,
            filename=AGENT_CHAT_STORE_NAME,
            ttl=AGENT_CHAT_JOB_TTL,
            public_exclude=frozenset({"request", "currentRequest", "projectId", "pendingOperations", "confirmedReceipts", "readScope", "toolContext", "skillSnapshot"}),
            cache=self.runtime.agent_chat_jobs,
            job_to_project=self.runtime.agent_chat_job_projects,
            project_to_jobs=self.runtime.agent_chat_job_index,
        )

    @staticmethod
    def job_owner(job):
        if job and job.get("conversationId"):
            return f"conversation:{job['conversationId']}"
        return str((job or {}).get("projectId") or "")

    def validate_task_source(self, request):
        if request.conversationId:
            self.conversations.require(request.conversationId)
        elif request.projectId:
            self.persistence.index._require_indexed_project(request.projectId)

    async def record_conversation_job(self, job, kind):
        if self.conversations and job.get("conversationId"):
            try:
                await asyncio.to_thread(self.conversations.record_job, _snapshot_job(job), kind)
            except Exception:
                # JobStore 已提交；不能把生成成功改写成失败。启动和 GC 前补齐。
                logger.exception("任务已保存，会话记录更新失败: %s", job.get("jobId"))

    async def sync_conversation_jobs(self, store, kind):
        if self.conversations is None:
            return
        for owner in self.persistence.iter_owner_ids():
            if owner.startswith("conversation:"):
                for job in (await asyncio.to_thread(store.read, owner)).values():
                    if isinstance(job, dict) and job.get("conversationId"):
                        await asyncio.to_thread(self.conversations.record_job, _snapshot_job(job), kind)

    def agent_run_lock(self, job_id: str):
        per_loop = self._agent_run_locks.setdefault(asyncio.get_running_loop(), {})
        return per_loop.setdefault(job_id, asyncio.Lock())

    async def persist_agent_chat_job(self, job_id: str):
        """[R-31] 与生成侧 persist 的唯一差别：只把**这一个** job 并入 store。

        生成侧写的是「本项目全部在内存里的 job」（见 `persist_generation_job`）。差别通过
        `merge_and_write` 的 overlay 回调表达，其余步骤共用 `JobStore` 的同一份实现。
        """
        job = self.runtime.agent_chat_jobs.get(job_id)
        project_id = self.job_owner(job)
        if not job or not project_id:
            return

        def overlay(store):
            store[job_id] = _snapshot_job(job)

        await self.agent_chat_store.merge_and_write(project_id, overlay)
        await self.record_conversation_job(job, "agent")


    async def _record_agent_step(self, job_id: str, result: dict):
        job = self.runtime.agent_chat_jobs.get(job_id)
        if not job:
            return
        step = int(job.get("step") or 0) + 1
        if job.get("request", {}).get("protocolVersion") == 3:
            source = {**job["request"], "canvasContext": job["currentRequest"].get("canvasContext")}
            result["operations"] = prepare_canvas_commands(result.get("operations", []), AgentChatRequest.model_validate(source))
            for index, operation in enumerate(result["operations"]):
                operation["operationId"] = f"{step}-{index}"
            result["protocolVersion"] = 3
        checks = [dict(check) for check in result.get("toolChecks", []) if isinstance(check, dict)]
        result["toolChecks"] = checks
        for index, check in enumerate(checks):
            check["operationId"] = f"{step}-read-{index}" if check.get("tool") in READ_ONLY_TOOLS else f"{step}-{index}"
            if isinstance(check.get("operation"), dict):
                # Bind original read before failed operations are removed; positional
                # matching against validated_operations would shift subsequent IDs.
                if check.get("tool") in READ_ONLY_TOOLS:
                    check["operation"]["operationId"] = check["operationId"]
                check["operation"] = {**check["operation"], "operationId": check["operationId"]}
        read_checks = [check for check in checks if check.get("tool") in READ_ONLY_TOOLS]
        for index, check in enumerate(result.get("toolResults", [])):
            check["operationId"] = read_checks[index]["operationId"] if index < len(read_checks) else f"{step}-read-{index}"
        job["contextMeta"] = result.get("contextMeta")
        history = job.setdefault("toolHistory", [])
        for index, check in enumerate(checks[:60]):
            if not isinstance(check, dict):
                continue
            history.append({
                "step": step,
                "index": index,
                "phase": "validation",
                "operationId": check["operationId"],
                "tool": check.get("tool"),
                "args": check.get("operation", {}).get("args", {}) if isinstance(check.get("operation"), dict) else {},
                "ok": check.get("ok") is True,
                "result": check.get("result"),
                "error": check.get("error"),
                "at": time.time(),
            })
        history[:] = history[-240:]
        job["step"] = step
        job["lastStep"] = step
        job["lastToolResults"] = checks[-60:]
        job["toolContext"] = [*job.get("toolContext", []), {
            "step": step, "reply": result.get("reply", ""),
            "operations": result.get("operations", []), "toolResults": result.get("toolResults", []),
        }]
        job.setdefault("events", []).append({
            "type": "agent_step",
            "step": step,
            "model": (result.get("model") or {}).get("model"),
            "platformId": (result.get("model") or {}).get("platformId"),
            "usage": (result.get("contextMeta") or {}).get("usage", {
                "source": "unknown", "inputTokens": None, "outputTokens": None, "totalTokens": None,
            }),
            "toolCount": len(checks),
            "at": time.time(),
        })
        job["events"] = job["events"][-240:]
        await self.persist_agent_chat_job(job_id)


    async def _read_job_skill_file(self, job_id: str, args):
        job = self.runtime.agent_chat_jobs.get(job_id)
        original = job.get("request", {}) if job else {}
        skill_id = original.get("skillId", "")
        if not skill_id or original.get("protocolVersion", 1) < 3:
            raise SkillError("skill_read_unavailable", "Skill 资料读取不可用，请新建任务")
        snapshot = validate_skill_snapshot(job.get("skillSnapshot"), skill_id)
        if snapshot["schemaVersion"] != 2:
            raise SkillError("skill_read_unavailable", "Skill 资料读取不可用，请新建任务")
        path, offset, limit = validate_skill_read_args(args)
        candidate, record = await asyncio.to_thread(AgentSkills(self.config).prepare_file_read, snapshot, path)
        if candidate is not snapshot:
            job["skillSnapshot"] = candidate
            try:
                if not self.job_owner(job):
                    raise ValueError("Skill requires a persistable source")
                await self.persist_agent_chat_job(job_id)
            except BaseException as error:
                job["skillSnapshot"] = snapshot
                if isinstance(error, asyncio.CancelledError):
                    raise
                raise SkillError("skill_snapshot_persist_failed", "Skill 资料保存失败，未发布读取结果") from None
        text = record["text"]
        content = text[offset:offset + limit]
        next_offset = offset + len(content)
        return {"path": path, "offset": offset, "limit": limit, "content": content,
                "nextOffset": next_offset, "totalChars": len(text), "eof": next_offset >= len(text),
                "version": record["version"]}

    async def request_agent_with_fallback(self, request: AgentChatRequest, job_id: Optional[str] = None, *, skill_snapshot=None):
        request = scope_agent_request(request)
        # Jobs only replay the original selection; naked /chat freezes before any candidate.
        if job_id:
            job = self.runtime.agent_chat_jobs[job_id]
            skill_id = job.get("request", {}).get("skillId", "")
            skill_snapshot = validate_skill_snapshot(job.get("skillSnapshot"), skill_id) if skill_id else None
        elif request.skillId:
            if skill_snapshot is None:
                skill_snapshot = await asyncio.to_thread(AgentSkills(self.config).load_snapshot, request.skillId)
            skill_snapshot = validate_skill_snapshot(skill_snapshot, request.skillId)
        else:
            skill_snapshot = None
        async def record_skill_request(metadata):
            job = self.runtime.agent_chat_jobs[job_id]
            previous_events = job.get("events", [])
            job["events"] = [*previous_events, {"type": "skill_request", **{
                key: metadata[key] for key in ("skillId", "name", "version", "platformId", "model", "at")
            }}][-240:]
            try:
                await self.persist_agent_chat_job(job_id)
            except BaseException as error:
                job["events"] = previous_events
                if isinstance(error, asyncio.CancelledError):
                    raise
                raise SkillError("skill_snapshot_persist_failed", "Skill 请求证据保存失败，未发送上游") from None

        candidates = [{"platformId": request.platformId, "model": request.model}]
        if request.autoModel:
            candidates.extend(request.fallbackTextModels)
        seen = set()
        last_error = None
        for candidate in candidates:
            platform_id = str(candidate.get("platformId") or "")
            model = str(candidate.get("model") or "")
            if not platform_id or not model or (platform_id, model) in seen:
                continue
            seen.add((platform_id, model))
            started = time.monotonic()
            if job_id:
                job = self.runtime.agent_chat_jobs[job_id]
                job.setdefault("events", []).append({"type": "model_switch" if len(seen) > 1 else "model_attempt", "platformId": platform_id, "model": model, "at": time.time()})
                job["events"] = job["events"][-240:]
                await self.persist_agent_chat_job(job_id)
            try:
                text_request = TextGenerateRequest(projectId=request.projectId, platformId=platform_id, model=model, prompt=request.message)
                platform = self.upstream.resolve_text_platform(text_request, self.settings.load_settings(self.config.settings_file))
                attempt = request.model_copy(update={"platformId": platform_id, "model": model}) if hasattr(request, "model_copy") else request.copy(update={"platformId": platform_id, "model": model})
                skill_kwargs = {"skill_snapshot": skill_snapshot} if skill_snapshot is not None else {}
                if job_id and skill_snapshot is not None:
                    skill_kwargs["skill_request_recorder"] = record_skill_request
                if job_id and skill_snapshot is not None and skill_snapshot["schemaVersion"] == 2 and job["request"].get("protocolVersion") == 3:
                    skill_kwargs["skill_reader"] = lambda args: self._read_job_skill_file(job_id, args)
                result = await self.upstream.request_openai_agent(platform, attempt, **skill_kwargs)
                result = {**result, "model": {"platformId": platform_id, "model": model}}
                if job_id:
                    self.runtime.agent_chat_jobs[job_id]["events"].append({"type": "model_selected", "platformId": platform_id, "model": model, "elapsedMs": round((time.monotonic() - started) * 1000), "at": time.time()})
                    await self._record_agent_step(job_id, result)
                return result
            except HTTPException as error:
                if isinstance(error, SkillError) and error.code == "skill_snapshot_persist_failed":
                    raise
                last_error = error
                if job_id:
                    self.runtime.agent_chat_jobs[job_id]["events"].append({"type": "model_failed", "platformId": platform_id, "model": model, "reason": _job_error_text(error), "usage": getattr(error, "agent_usage", {
                        "source": "unknown", "inputTokens": None, "outputTokens": None, "totalTokens": None,
                    }), "elapsedMs": round((time.monotonic() - started) * 1000), "at": time.time()})
                    self.runtime.agent_chat_jobs[job_id]["events"] = self.runtime.agent_chat_jobs[job_id]["events"][-240:]
                    await self.persist_agent_chat_job(job_id)
                # Only structured local budget rejection can safely try another candidate.
                if not isinstance(error, AgentCandidatePreflightRejected):
                    raise
        if last_error:
            raise last_error
        raise HTTPException(status_code=400, detail="没有可用的 Agent 文本模型")


    def next_agent_request(self, job: dict, canvas_context: dict, answer: str | None = None) -> AgentChatRequest:
        previous = job["result"]
        step = int(job.get("step") or 0)
        ledger = list(job.get("toolContext", job.get("currentRequest", {}).get("toolContext", [])))
        checks = []
        seen = set()
        reports = [{"operationId": item["operationId"], "tool": item["tool"],
                    "success": item["success"], "result": item.get("result", {})}
                   for item in job.get("pendingOperations", []) if item.get("status") == "reported"]
        for index, item in enumerate([*previous.get("toolResults", []), *reports]):
            item = {**item, "operationId": item.get("operationId") or f"{step}-read-{index}"}
            if item["operationId"] not in seen:
                checks.append(item)
                seen.add(item["operationId"])
        old = next((entry for entry in ledger if entry.get("step") == step), {})
        entry = {**old, "step": step, "reply": previous.get("reply", ""),
                 "operations": previous.get("operations", []), "toolResults": checks}
        if answer is not None:
            entry["answer"] = answer
        ledger = [entry if item.get("step") == step else item for item in ledger] if old else [*ledger, entry]
        payload = {**job["request"], "canvasContext": canvas_context, "toolContext": ledger}
        if job.get("readScope") is not None:
            payload["readScope"] = job["readScope"]
        result = scope_agent_request(AgentChatRequest.model_validate(payload))
        job["readScope"] = result.readScope.model_dump()
        job["toolContext"] = result.toolContext
        return result

    def _skill_failed(self, job: dict, skill_id: str, error: SkillError):
        job.update(status="error", error=error.detail, completedAt=time.time())
        job.setdefault("events", []).append({"type": "skill_failed", "skillId": skill_id,
            "reason": error.detail, "code": error.code, "at": time.time()})
        job["events"] = job["events"][-240:]

    async def _freeze_job_skill(self, job_id: str):
        job = self.runtime.agent_chat_jobs[job_id]
        skill_id = job.get("request", {}).get("skillId", "")
        if not skill_id:
            return
        if "skillSnapshot" in job:
            validate_skill_snapshot(job["skillSnapshot"], skill_id)
            return
        if job.get("step") or job.get("round") or job.get("currentRequest"):
            validate_skill_snapshot(None, skill_id)
        snapshot = await asyncio.to_thread(AgentSkills(self.config).load_snapshot, skill_id)
        if job.get("status") != "generating":
            return
        job["skillSnapshot"] = snapshot
        try:
            # Persist the actual bytes-derived snapshot before advertising it or sending a model POST.
            # Generic legacy persistence no-ops for an empty project; Skills may not use that escape.
            if not self.job_owner(job):
                raise ValueError("Skill requires a persistable source")
            await self.persist_agent_chat_job(job_id)
        except Exception:
            job.pop("skillSnapshot", None)
            raise SkillError("skill_persist_failed", "Skill 冻结资料保存失败，未请求模型") from None
        if job.get("status") != "generating":
            return
        event = {"type": "skill_loaded", "skillId": skill_id, "name": snapshot["name"],
                 "version": snapshot["version"], "at": time.time()}
        job.setdefault("events", []).append(event)
        try:
            await self.persist_agent_chat_job(job_id)
        except Exception:
            job["events"].remove(event)
            raise SkillError("skill_persist_failed", "Skill 冻结资料保存失败，未请求模型") from None

    async def run_agent_chat_job(self, job_id: str, request: AgentChatRequest):
        job = self.runtime.agent_chat_jobs[job_id]
        request = scope_agent_request(request)
        if job.get("readScope") is not None:
            request = scope_agent_request(AgentChatRequest.model_validate({**request.model_dump(), "readScope": job["readScope"]}))
        job["readScope"] = request.readScope.model_dump()
        try:
            await self._freeze_job_skill(job_id)
            if job.get("status") != "generating":
                return
            if request.protocolVersion < 3:
                job["result"] = await self.request_agent_with_fallback(request, job_id)
                job["status"] = "success"
                return
            while job.get("status") == "generating":
                job["currentRequest"] = request.model_dump()
                result = await self.request_agent_with_fallback(request, job_id)
                if job.get("status") == "cancelled":
                    return
                job["result"] = result
                job["round"] = int(job.get("round") or 0) + 1
                job["pendingOperations"] = [
                    {"operationId": op["operationId"], "tool": op["tool"], "args": op["args"], "status": "pending"}
                    for op in result["operations"] if op["tool"] in WRITE_TOOLS
                ]
                operations = result["operations"]
                if any(op["tool"] == "ask_user" for op in operations):
                    job["status"] = "waiting_user"
                elif job["pendingOperations"]:
                    job["status"] = "waiting_client"
                elif operations and job["round"] < MAX_AGENT_ROUNDS and any(op["tool"] in READ_ONLY_TOOLS or op["tool"] == "plan_update" for op in operations):
                    request = self.next_agent_request(job, request.canvasContext or {})
                    await self.persist_agent_chat_job(job_id)
                    continue
                else:
                    job["status"] = "success"
                break
        except asyncio.CancelledError:
            if self.runtime.agent_chat_jobs[job_id].get("status") == "cancelled":
                self.runtime.agent_chat_jobs[job_id].update({"error": "任务已取消", "completedAt": time.time()})
            else:
                self.runtime.agent_chat_jobs[job_id]["interruptedAt"] = time.time()
            raise
        except SkillError as error:
            self._skill_failed(job, job.get("request", {}).get("skillId", ""), error)
        except Exception as error:
            self.runtime.agent_chat_jobs[job_id].update({
                "status": "error",
                "error": _job_error_text(error),
            })
        finally:
            if self.runtime.agent_chat_jobs[job_id].get("status") in {"success", "error", "cancelled"}:
                self.runtime.agent_chat_jobs[job_id]["completedAt"] = time.time()
            # [R-16] 与 generation 侧对齐：写盘失败只记日志。否则 persist 抛出的异常会替换掉
            # 在途异常（CancelledError / 正常结果），并让下面的 pop 永不执行 —— 任务句柄常驻，
            # active_job_count() 虚高，取消路径还会对着已结束的任务对象操作。
            try:
                await self.persist_agent_chat_job(job_id)
            except Exception as write_error:
                logger.error(f"finally块写盘失败 job={job_id}: {write_error}")
            if self.runtime.agent_chat_tasks.get(job_id) is asyncio.current_task():
                self.runtime.agent_chat_tasks.pop(job_id, None)


    async def restore_agent_chat_jobs(self):
        for project_id in self.persistence.iter_owner_ids():
            for job_id, job in self.agent_chat_store.read(project_id).items():
                if not isinstance(job, dict) or job.get("status") not in {"generating", "waiting_client", "waiting_user"}:
                    continue
                self.runtime.agent_chat_jobs[job_id] = job
                if job["status"] in {"waiting_client", "waiting_user"} and not any(item.get("status") == "executing" for item in job.get("pendingOperations", [])):
                    skill_id = job.get("request", {}).get("skillId", "")
                    if not skill_id:
                        continue
                    try:
                        validate_skill_snapshot(job.get("skillSnapshot"), skill_id)
                        continue
                    except SkillError as error:
                        self._skill_failed(job, skill_id, error)
                else:
                    job.update({
                        "status": "interrupted",
                        "error": "后端已重启，执行状态未确认，请检查画布后重新发起任务",
                        "completedAt": time.time(),
                    })
                # [R-16] 单条隔离：写盘失败（磁盘满/只读）不应中断整个恢复循环，
                # 否则其余项目/任务的 interrupted 标记全部落不了盘，重启后又显示「进行中」。
                try:
                    await self.persist_agent_chat_job(job_id)
                except Exception as write_error:
                    logger.error(f"恢复 Agent 任务写盘失败 job={job_id}: {write_error}")


    def _read_image_size(self, path: Path):
        """同步读取图片像素尺寸——**必须**经 `asyncio.to_thread` 调用（理由同 `_encode_reference_image`）。"""
        from PIL import Image
        with Image.open(path) as image:
            return image.size


    async def generated_image_dimensions(self, url: str, project_id: Optional[str], width: int, height: int, conversation_id=None):
        """[C-01] 从产物文件读回真实像素尺寸。

        `Image.open` 虽是惰性打开（只读文件头、不解码），但仍是一次**同步文件 I/O**，
        在 async 路径上直接调用会短暂阻塞事件循环；`count` 张图并发生成时会重复发生。
        与参考图处理一并收口到 `to_thread`。
        """
        try:
            output_dir = self.assets.output_location(project_id, conversation_id)[0]
            path = output_dir / "output" / Path(unquote(url.rsplit("/", 1)[-1])).name
            return await asyncio.to_thread(self._read_image_size, path)
        except (OSError, ValueError):
            return width, height


    async def generate_image_result(self, request: ImageGenerateRequest, on_image=None, on_task=None, resume_tasks=None, completed_images=None, on_prompt=None):
        if request.conversationId:
            self.validate_task_source(request)
        platform = self.upstream.resolve_image_platform(request, self.settings.load_settings(self.config.settings_file))
        protocol = platform.get("protocol", "openai")
        capabilities = image_model_capabilities(platform, request.model)
        background = request.background if capabilities["background"] else None
        if request.mask and (not capabilities["mask"] or not request.referenceImages):
            raise HTTPException(status_code=400, detail="原生蒙版需要支持的模型及原图")

        if request.layerOutput and not request.referenceImages:
            raise HTTPException(status_code=400, detail="图层缺少参考图，请重新连接原图")
        reference_images = []
        for ref_url in request.referenceImages:
            # [R-08] 安全拒绝（远程地址 / 非法内联图 / 地址无效）会抛 400，不再静默丢弃；
            # 只有「本地文件已不存在」仍返回空串并跳过（历史数据漂移，不该让任务直接失败）。
            data_url = await self.upstream.convert_reference_to_data_url(
                ref_url, max_size=None if request.mask else 1536, project_id=request.projectId
            )
            if not data_url and (request.mask or request.layerOutput):
                detail = "图层的原图或参考图已失效，请重新连接" if request.layerOutput else "局部重绘的原图或参考图已失效，请重新连接"
                raise HTTPException(status_code=400, detail=detail)
            if data_url:
                reference_images.append(data_url)
        mask = None
        if request.mask:
            mask = await self.upstream.convert_reference_to_data_url(request.mask, max_size=None, project_id=request.projectId)
            if not mask:
                raise HTTPException(status_code=400, detail="局部重绘蒙版已失效，请重新创建")
            reference_images[0], mask = await asyncio.to_thread(self.upstream.prepare_masked_images, reference_images[0], mask)

        prompt = f"{request.prompt}\n透明背景" if request.background == "transparent" else request.prompt
        # Record the very value sent upstream, without mutating the replay request.
        if on_prompt:
            await on_prompt(prompt)

        async def generate_one(index):
            existing = (completed_images or {}).get(index)
            if existing:
                return existing
            started_at = time.monotonic()
            source = {"conversation_id": request.conversationId} if request.conversationId else {}
            output_options = dict(source)
            if request.layerOutput:
                # 旧任务未指定背景设置时，沿用前景图的透明要求。
                layer_background = request.background or ("transparent" if request.layerOutput == "foreground" else None)
                output_options["layer_output"] = (layer_background, request.width, request.height)
            if protocol == "openai":
                openai_image = await self.upstream.request_openai_image(
                    platform, request.model, prompt, request.width, request.height, request.quality, reference_images, request.size,
                    background=background, mask=mask,
                )
                if openai_image["type"] == "b64" and request.layerOutput:
                    local_url = await asyncio.to_thread(self.upstream.save_base64_image_to_output, openai_image["value"], request.projectId, **output_options)
                elif openai_image["type"] == "b64":
                    local_url = self.upstream.save_base64_image_to_output(openai_image["value"], request.projectId, **output_options)
                else:
                    local_url = await self.upstream.download_image_to_output(openai_image["value"], request.width, request.height, request.projectId, platform.get("connectionMode", "system"), **output_options)
            else:
                apimart_size, apimart_resolution = convert_size_to_apimart(request.width, request.height)
                task_id = (resume_tasks or {}).get(str(index)) or (resume_tasks or {}).get(index)
                if not task_id and resume_tasks is not None:
                    raise HTTPException(status_code=409, detail="恢复任务缺少远端任务号，结果未确认；未重新提交生成")
                if not task_id:
                    task_id = await self.upstream.submit_apimart_task(
                        platform,
                        request.model,
                        prompt,
                        request.width,
                        request.height,
                        apimart_resolution,
                        reference_images,
                        request.size or apimart_size,
                        background=background, mask=mask,
                    )
                    if on_task: await on_task(index, task_id)
                remote_url = await self.upstream.poll_apimart_task(platform, task_id)
                local_url = await self.upstream.download_image_to_output(remote_url, request.width, request.height, request.projectId, platform.get("connectionMode", "system"), **output_options)

            output_width, output_height = await self.generated_image_dimensions(local_url, request.projectId, request.width, request.height, **source)
            result = {
                "index": index,
                "url": local_url,
                "width": output_width,
                "height": output_height,
                "elapsed": time.monotonic() - started_at,
            }
            if on_image: await on_image(result)
            return result

        completed = await asyncio.gather(*(generate_one(index) for index in range(request.count)), return_exceptions=True)
        # [R27] 部分失败契约：全失败才抛异常；部分成功时返回 images + failed 明细
        results: list = []
        failed: list = []
        for index, outcome in enumerate(completed):
            if isinstance(outcome, Exception):
                # [R-15b] 与 job["error"] 同源：这里也会被回给前端并随任务落盘
                reason = _job_error_text(outcome)
                failed.append({"index": index, "reason": reason or "图片生成失败"})
            else:
                results.append(outcome)
        if failed and not results:
            errors = [item for item in completed if isinstance(item, Exception)]
            # A batch is confirmed failed only when every member has terminal evidence.
            first_error = next((item for item in errors if not isinstance(item, ConfirmedImageFailure)), errors[0] if errors else None)
            raise first_error if first_error is not None else HTTPException(status_code=502, detail="图片生成失败")
        return {"success": True, "images": sorted(results, key=lambda image: image["index"]), "failed": failed, "actualPrompt": prompt}


    async def persist_generation_job(self, job_id: str):
        """[R-31] 与 Agent 侧 persist 的差别：写的是「本项目**全部**在内存里的 job」。

        沿用重构前 `write_project_generation_jobs` 的行为，让同项目的兄弟任务一起落盘；
        读盘/过期清理/持锁/写盘/索引同步则与 Agent 侧共用 `JobStore` 的同一份实现。
        """
        job = self.runtime.generation_jobs.get(job_id)
        project_id = self.job_owner(job)
        if not job or not project_id:
            return

        def overlay(store):
            # 这里必须扫内存 `generation_jobs`，不能改走 GENERATION_JOB_INDEX：
            # 正向索引只在**写盘成功后**由 _sync_job_index 登记，而任务刚创建时的第一次
            # persist 还没进索引 —— 只按索引取 job 会让新建任务永远写不进去
            #（索引为空 -> 写出空 store）。
            for other_id, other in self.runtime.generation_jobs.items():
                if isinstance(other, dict) and self.job_owner(other) == project_id:
                    store[other_id] = _snapshot_job(other)

        try:
            await self.generation_store.merge_and_write(project_id, overlay)
            await self.record_conversation_job(job, "image")
        except Exception as error:
            logger.error(f"写盘失败 job={job_id} project={project_id}: {error}")
            raise


    def reindex_job_stores(self):
        """重建两类任务的正反向索引（启动、切换数据目录、导入/还原项目数据后调用）。

        [R-31] 两类 store 的重建逻辑完全一致，这里一次性遍历项目目录、对两个 store 各做
        一遍；此前是两套各写一段（Agent 侧按文件名 glob、生成侧按目录遍历）。
        """
        for store in (self.generation_store, self.agent_chat_store):
            store.job_to_project.clear()
            # [R-17] 正向索引必须同步重建，否则会残留已不存在的 job_id，
            # 让后续差集越算越大，反而退化成原来的 O(N) 行为。
            store.project_to_jobs.clear()
        # 数据目录已切换，此前按 project_id 建的写锁不再对应同一份存储；清掉避免复用到旧锁。
        # 本函数只在启动/切换目录/导入等无在途写入的时机调用。
        self.runtime.job_store_locks.clear()
        for project_id in self.persistence.iter_owner_ids():
            for store in (self.generation_store, self.agent_chat_store):
                # [R-09] 与 prune 一致：单个项目的脏数据不能中断整个索引重建
                try:
                    jobs = store.read(project_id)
                except (OSError, ValueError, TypeError):
                    logger.exception("[R-09] 重建索引读取任务存储失败，跳过该项目: %s", project_id)
                    continue
                # 与 _sync_job_index 的「空即删键」保持一致：空 store 不留空集合条目，
                # 否则正向索引会长期积累只增不减的空项目键。
                if not jobs:
                    continue
                store.job_to_project.update(dict.fromkeys(jobs, project_id))
                store.project_to_jobs[project_id] = set(jobs)


    async def cleanup_generation_jobs(self):
        await self.sync_conversation_jobs(self.generation_store, "image")
        cutoff = time.time() - self.generation_store.ttl
        expired = [
            job_id for job_id, job in self.runtime.generation_jobs.items()
            if isinstance(job, dict) and job_expired(job, cutoff)
        ]
        for job_id in expired:
            self.runtime.generation_jobs.pop(job_id, None)
        await self.generation_store.prune_all()


    async def cleanup_agent_chat_jobs(self):
        """[H-05] Agent 对话侧的内存表 + 磁盘快照周期清理。

        此前**只有生成侧**挂在 GC 周期任务上：Agent 侧的过期清理仅发生在「该 job 被再次
        写入」时顺带剔除（`persist_agent_chat_job` → `merge_and_write` → `drop_expired`）。
        问题是**已完成且不再被写入**的 job 永远不会触发那次剔除 —— 它同时留在
        `agent_chat_jobs`（内存）与 `agent-chat-tasks.json`（磁盘）里无限增长，
        而且每次重启 `restore_agent_chat_jobs` 会把它们重新读回内存。

        与生成侧完全对称：`job_expired` 对「无 completedAt / 时间戳解析不了」的记录一律
        返回 False（[R-09] 宁可留一条脏记录也不悄悄丢用户历史），所以在途任务不受影响。
        """
        await self.sync_conversation_jobs(self.agent_chat_store, "agent")
        cutoff = time.time() - self.agent_chat_store.ttl
        expired = [
            job_id for job_id, job in self.runtime.agent_chat_jobs.items()
            if isinstance(job, dict) and job_expired(job, cutoff)
        ]
        for job_id in expired:
            self.runtime.agent_chat_jobs.pop(job_id, None)
        await self.agent_chat_store.prune_all()


    async def _job_gc_loop(self):
        while True:
            await asyncio.sleep(3600)
            # [H-05] 两侧 store 必须对称清理：只清生成侧会让 Agent 侧的内存表与任务文件
            # 无限增长。两类清理各自 try，一侧失败不影响另一侧（否则生成侧一个脏项目
            # 会让 Agent 侧也永远得不到清理）。
            for label, cleanup in (("生成", self.cleanup_generation_jobs), ("Agent 对话", self.cleanup_agent_chat_jobs)):
                try:
                    await cleanup()
                except Exception:
                    # [R-09] 循环必须活下来：此前一次异常即永久终止，且异常只在 asyncio 任务
                    # 结束时打印，等于「静默死亡」—— 之后任务文件无限增长、再无清理。
                    logger.exception("[R-09] %s任务 GC 执行失败，将在下个周期重试", label)


    def running_job_count(self):
        active_tasks = sum(1 for task in (*self.runtime.generation_tasks.values(), *self.runtime.agent_chat_tasks.values()) if task and not task.done())
        return active_tasks + len(getattr(self.runtime, "reserved_job_slots", ()))


    def ensure_job_slot(self):
        if self.running_job_count() >= MAX_RUNNING_JOBS:
            raise HTTPException(status_code=429, detail="同时运行的任务过多，请稍后再试")


    async def run_generation_job(self, job_id: str, request: ImageGenerateRequest, resume_tasks=None):
        preflight = resume_tasks is None
        try:
            self.upstream.resolve_image_platform(request, self.settings.load_settings(self.config.settings_file))
            preflight = False
            async def record_prompt(prompt):
                self.runtime.generation_jobs[job_id]["actualPrompt"] = prompt
                await self.persist_generation_job(job_id)

            async def add_task(index, task_id):
                self.runtime.generation_jobs[job_id].setdefault("upstreamTasks", {})[str(index)] = task_id
                try:
                    await self.persist_generation_job(job_id)
                except Exception as write_error:
                    logger.error(f"写盘失败阻止任务启动 job={job_id} index={index}: {write_error}")
                    raise

            async def add_image(image):
                images = self.runtime.generation_jobs[job_id].setdefault("images", [])
                images[:] = [item for item in images if number_or_none(item.get("index")) != number_or_none(image.get("index"))]
                images.append(image)
                try:
                    await self.persist_generation_job(job_id)
                except Exception as write_error:
                    logger.error(f"图片写盘失败 job={job_id} image_index={image.get('index')}: {write_error}")

            existing = {int(image["index"]): image for image in self.runtime.generation_jobs[job_id].get("images", []) if isinstance(image, dict) and str(image.get("index", "")).isdigit()}
            result = await self.generate_image_result(request, add_image, add_task, resume_tasks, existing, on_prompt=record_prompt)
            self.runtime.generation_jobs[job_id].update(result)
            self.runtime.generation_jobs[job_id]["status"] = "success"
        except asyncio.CancelledError:
            if self.runtime.generation_jobs[job_id].get("status") == "cancelled":
                self.runtime.generation_jobs[job_id].update({"success": False, "error": "任务已取消", "completedAt": time.time()})
            else:
                self.runtime.generation_jobs[job_id]["interruptedAt"] = time.time()
            try:
                await self.persist_generation_job(job_id)
            except Exception as write_error:
                logger.error(f"CancelledError写盘失败 job={job_id}: {write_error}")
            raise
        except Exception as error:
            retry_safe = preflight and isinstance(error, HTTPException) and error.status_code in (400, 404)
            self.runtime.generation_jobs[job_id].update({
                "success": False,
                "status": "error",
                "error": _job_error_text(error),
                "retrySafe": retry_safe,
                "failureConfirmed": isinstance(error, ConfirmedImageFailure),
            })
        finally:
            if self.runtime.generation_jobs[job_id].get("status") != "generating":
                self.runtime.generation_jobs[job_id]["completedAt"] = time.time()
            try:
                await self.persist_generation_job(job_id)
            except Exception as write_error:
                logger.error(f"finally块写盘失败 job={job_id}: {write_error}")
            self.runtime.generation_tasks.pop(job_id, None)


    async def restore_generation_jobs(self):
        # [R-37] 遍历项目目录（新旧文件名由 generation_store 的 legacy_filenames 回退处理）
        for project_id in self.persistence.iter_owner_ids():
            # [R-09] 与 prune 一致：单个项目读不出来不能中断整轮恢复（其余项目仍需续接）
            try:
                store = self.generation_store.read(project_id)
            except (OSError, ValueError, TypeError):
                logger.exception("[R-09] 恢复生成任务读取存储失败，跳过该项目: %s", project_id)
                continue
            for job_id, job in store.items():
                if not isinstance(job, dict) or job.get("status") != "generating" or not isinstance(job.get("request"), dict):
                    continue
                self.runtime.generation_jobs[job_id] = job
                try:
                    request = ImageGenerateRequest(**job["request"])
                    platform = self.upstream.resolve_image_platform(request, self.settings.load_settings(self.config.settings_file))
                    if platform.get("protocol", "openai") != "apimart":
                        raise ValueError("当前同步生图协议无法在后端重启后续接")
                    self.runtime.generation_tasks[job_id] = asyncio.create_task(self.run_generation_job(job_id, request, job.get("upstreamTasks", {})))
                except Exception as error:
                    # [R-1] 任务错误会回显给前端，同样先过脱敏（异常里可能带请求 URL 凭据）
                    job.update({"success": False, "status": "error", "error": _job_error_text(error), "completedAt": time.time()})
                    # [R-16] 单条隔离：写盘失败不应中断整轮恢复，否则其余项目/任务不再被处理。
                    try:
                        await self.persist_generation_job(job_id)
                    except Exception as write_error:
                        logger.error(f"恢复生成任务写盘失败 job={job_id}: {write_error}")

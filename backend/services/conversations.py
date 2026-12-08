"""Independent conversations; never reads or rewrites project snapshots."""
import copy
import json
import logging
import math
import re
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path

from constants import AGENT_CHAT_STORE_NAME, GENERATION_STORE_NAME, LEGACY_GENERATION_STORE_NAME
from fastapi import HTTPException
from services.common import now_iso, parse_timestamp
from utils import atomic_write_text

logger = logging.getLogger(__name__)
_CONVERSATION_ID = re.compile(r"[a-f0-9]{32}")
_INDEX_FIELDS = ("id", "title", "revision", "createdAt", "updatedAt", "mode", "pinned", "pinnedAt", "pending")
_MUTABLE_FIELDS = ("title", "messages", "generationLogs", "attachments", "jobIds", "dismissedJobIds", "mode", "draft", "pinned")


class ConversationService:
    # Shared across instances: conversation and index read/modify/write stay together.
    # shortcut: process-local lock; multiple server processes need a file lock.
    _lock = threading.RLock()

    def __init__(self, config, history=None):
        self.config = config
        self.history = history

    def path(self, conversation_id):
        if not isinstance(conversation_id, str) or not _CONVERSATION_ID.fullmatch(conversation_id):
            raise HTTPException(status_code=400, detail="无效的会话 ID")
        return Path(self.config.data_dir) / "conversations" / conversation_id

    def require(self, conversation_id):
        with self._lock:
            path = self.path(conversation_id) / "conversation.json"
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                raise HTTPException(status_code=404, detail="会话不存在") from None
            except (OSError, ValueError) as error:
                logger.exception("会话读取失败: %s", path)
                raise HTTPException(status_code=500, detail="会话数据损坏或不可读") from error
            try:
                if not isinstance(payload, dict) or payload.get("id") != conversation_id:
                    raise ValueError("会话 ID 不匹配")
                if type(payload.get("revision")) is not int or payload["revision"] < 0:
                    raise ValueError("会话版本无效")
                if not isinstance(payload.get("title"), str):
                    raise ValueError("会话标题无效")
                for field in ("createdAt", "updatedAt"):
                    datetime.fromisoformat(payload[field])
                payload.setdefault("dismissedJobIds", [])
                for field in ("messages", "generationLogs", "attachments", "jobIds", "dismissedJobIds"):
                    values = payload[field]
                    item_type = str if field in ("jobIds", "dismissedJobIds") else dict
                    if not isinstance(values, list) or any(not isinstance(item, item_type) for item in values):
                        raise ValueError("会话记录类型无效")
                if payload.get("mode", "image") not in ("image", "agent"):
                    raise ValueError("会话模式无效")
                if not isinstance(payload.get("draft", {}), dict):
                    raise ValueError("会话草稿无效")
                if type(payload.get("pinned", False)) is not bool:
                    raise ValueError("会话置顶状态无效")
                payload.setdefault("pinned", False)
                payload.setdefault("pending", False)
                if type(payload["pending"]) is not bool:
                    raise ValueError("会话暂存状态无效")
                if (type(payload.get("pinnedAt", 0)) not in (int, float)
                        or not math.isfinite(payload.get("pinnedAt", 0))
                        or payload.get("pinnedAt", 0) < 0):
                    raise ValueError("会话置顶时间无效")
                payload.setdefault("pinnedAt", 0)
            except (KeyError, TypeError, ValueError) as error:
                logger.exception("会话数据损坏，保留原文件: %s", path)
                raise HTTPException(status_code=500, detail="会话数据损坏") from error
            return payload

    @staticmethod
    def _summary(payload):
        return {field: payload.get(field, {"mode": "image", "pinned": False, "pinnedAt": 0, "pending": False}.get(field)) for field in _INDEX_FIELDS}

    def _read_index(self):
        root = Path(self.config.data_dir) / "conversations"
        path = root / "index.json"
        try:
            index = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(index, dict) or not isinstance(index.get("items"), list):
                raise ValueError("无效的会话索引")
            for item in index["items"]:
                if isinstance(item, dict):
                    item.setdefault("pinned", False)
                    item.setdefault("pinnedAt", 0)
                    item.setdefault("pending", False)
                if (not isinstance(item, dict) or set(item) != set(_INDEX_FIELDS)
                        or type(item.get("pending")) is not bool
                        or type(item.get("pinned")) is not bool
                        or type(item.get("pinnedAt")) not in (int, float)
                        or not math.isfinite(item["pinnedAt"]) or item["pinnedAt"] < 0
                        or not isinstance(item.get("id"), str)
                        or not _CONVERSATION_ID.fullmatch(item["id"])
                        or not isinstance(item.get("title"), str)
                        or type(item.get("revision")) is not int
                        or not isinstance(item.get("createdAt"), str)
                        or not isinstance(item.get("updatedAt"), str)
                        or item.get("mode") not in ("image", "agent")):
                    raise ValueError("无效的会话索引条目")
            # A soft-deleted snapshot must not reappear through a stale index.
            index["items"] = [item for item in index["items"]
                              if (root / item["id"] / "conversation.json").is_file()]
            return index
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            logger.warning("会话索引不可读，尝试重建: %s", path, exc_info=True)
        items = []
        if root.is_dir():
            for directory in root.iterdir():
                if directory.is_dir() and _CONVERSATION_ID.fullmatch(directory.name):
                    if not (directory / "conversation.json").is_file():
                        continue
                    try:
                        items.append(self._summary(self.require(directory.name)))
                    except HTTPException:
                        # A corrupt conversation remains on disk and GET still reports its error.
                        logger.warning("会话索引重建跳过不可读会话: %s", directory.name)
        index = {"items": items}
        self._write_index(index)
        return index

    def _write_index(self, index):
        path = Path(self.config.data_dir) / "conversations" / "index.json"
        atomic_write_text(path, json.dumps(index, ensure_ascii=False, allow_nan=False))

    def list(self, search=""):
        with self._lock:
            items = self._read_index()["items"]
            needle = search.strip().casefold()
            items = [item for item in items if not item["pending"] and needle in item["title"].casefold()]
            return {"items": sorted(items, key=lambda item: (
                not item["pinned"], -item["pinnedAt"] if item["pinned"] else 0,
                item["createdAt"], item["id"],
            ))}

    def _persist(self, payload):
        index = self._read_index()
        path = self.path(payload["id"]) / "conversation.json"
        atomic_write_text(path, json.dumps(payload, ensure_ascii=False, allow_nan=False))
        summary = self._summary(payload)
        index["items"] = [item for item in index["items"] if item["id"] != payload["id"]]
        index["items"].append(summary)
        try:
            self._write_index(index)
        except OSError:
            # Invalidate stale metadata so next list can rebuild from committed files.
            index_path = path.parent.parent / "index.json"
            try:
                index_path.unlink(missing_ok=True)
            except OSError:
                logger.exception("会话索引失效标记失败: %s", index_path)
            logger.exception("会话已保存，索引写入失败: %s", payload["id"])
            raise
        self._update_history(payload)
        return copy.deepcopy(payload)

    def _update_history(self, payload):
        if self.history is not None:
            try:
                self.history.update_source("conversation", payload["id"], copy.deepcopy(payload), payload["title"])
            except Exception:
                logger.exception("会话已保存，历史索引更新失败: %s", payload["id"])

    def create(self, title="未命名对话", *, pending=False, auto_title=False):
        with self._lock:
            conversation_id = uuid.uuid4().hex
            self.path(conversation_id).mkdir(parents=True, exist_ok=False)
            stamp = now_iso()
            return self._persist({
                "id": conversation_id, "title": title.strip() or "未命名对话", "revision": 0,
                "messages": [], "generationLogs": [], "attachments": [], "jobIds": [], "dismissedJobIds": [],
                "createdAt": stamp, "updatedAt": stamp, "mode": "image", "draft": {}, "pinned": False, "pinnedAt": 0,
                "pending": pending,
                **({"autoTitleState": "pending"} if auto_title else {}),
            })

    def claim_auto_title(self, conversation_id):
        with self._lock:
            current = self.require(conversation_id)
            if current.get("autoTitleState") != "pending":
                return False
            current.update(autoTitleState="attempted", revision=current["revision"] + 1)
            self._persist(current)
            return True

    def finish_auto_title(self, conversation_id, *, title, failure_state):
        with self._lock:
            current = self.require(conversation_id)
            # A manual rename clears the claim, even if the user later changes back.
            if current.get("autoTitleState") != "attempted":
                return current
            current.update(autoTitleState="named" if title else failure_state, revision=current["revision"] + 1)
            if title and title != current["title"]:
                current.update(title=title, updatedAt=now_iso())
            return self._persist(current)

    def save(self, conversation_id, payload):
        with self._lock:
            current = self.require(conversation_id)
            if type(payload.get("revision")) is not int or payload["revision"] != current["revision"]:
                raise HTTPException(status_code=409, detail="会话已更新，请重新加载后保存")
            if "pinned" in payload and type(payload["pinned"]) is not bool:
                raise HTTPException(status_code=422, detail="会话置顶状态必须为布尔值")
            updated = copy.deepcopy(current)
            for field in _MUTABLE_FIELDS:
                if field in payload:
                    updated[field] = copy.deepcopy(payload[field])
            updated["dismissedJobIds"] = list(dict.fromkeys(updated.get("dismissedJobIds", [])))
            updated["title"] = updated["title"].strip() or "未命名对话"
            if updated["title"] != current["title"]:
                updated.pop("autoTitleState", None)
            if updated["pinned"] != current["pinned"]:
                updated["pinnedAt"] = time.time() if updated["pinned"] else 0
            if updated == current:
                self._update_history(current)
                return current
            updated["revision"] += 1
            updated["updatedAt"] = now_iso()
            return self._persist(updated)

    def delete(self, conversation_id, runtime, *, delete_assets=True):
        with self._lock:
            current = self.require(conversation_id)
            terminal = {"success", "error", "cancelled", "interrupted"}
            detail = "会话仍有未结束任务，请先停止任务并等待停止完成后再删除"
            owner = f"conversation:{conversation_id}"
            if any(locks.get(owner) is not None and locks[owner].locked()
                   for locks in runtime.job_store_locks.values()):
                raise HTTPException(status_code=409, detail="会话任务正在保存，请先停止任务并等待保存完成后再删除")
            # Check ownership, not client-editable jobIds; an empty sidebar list proves nothing.
            for jobs, tasks in ((runtime.generation_jobs, runtime.generation_tasks),
                                (runtime.agent_chat_jobs, runtime.agent_chat_tasks)):
                for job_id, job in tuple(jobs.items()):
                    if not isinstance(job, dict) or job.get("conversationId") != conversation_id:
                        continue
                    task = tasks.get(job_id)
                    if job.get("status") not in terminal or (task is not None and not task.done()):
                        raise HTTPException(status_code=409, detail=detail)
            directory = self.path(conversation_id)
            # Read without JobStore's corruption quarantine: uncertainty must refuse deletion.
            for filename in (GENERATION_STORE_NAME, LEGACY_GENERATION_STORE_NAME, AGENT_CHAT_STORE_NAME):
                try:
                    stored = json.loads((directory / filename).read_text(encoding="utf-8"))
                except FileNotFoundError:
                    continue
                except (OSError, ValueError) as error:
                    raise HTTPException(status_code=409, detail="无法确认会话任务状态，请先恢复任务数据后再删除") from error
                if (not isinstance(stored, dict) or any(
                        not isinstance(job, dict) or job.get("status") not in terminal
                        for job in stored.values())):
                    raise HTTPException(status_code=409, detail=detail)
            data_dir = Path(self.config.data_dir)
            # 保留素材时原地址仍可访问。回收素材前检查其他画布、会话和任务的引用。
            if delete_assets:
                candidates = [data_dir / "project.json", data_dir / "prompt-templates.json"]
                try:
                    for collection in ("projects", "conversations", "templates"):
                        candidates.extend((data_dir / collection).rglob("*.json"))
                    prefix = f"/api/conversations/{conversation_id}/assets/"
                    for jobs in (runtime.generation_jobs, runtime.agent_chat_jobs):
                        for job in tuple(jobs.values()):
                            if (isinstance(job, dict) and job.get("conversationId") != conversation_id
                                    and prefix in json.dumps(job, ensure_ascii=False)):
                                raise HTTPException(status_code=409, detail="其他任务仍引用会话图片，请先移除引用后再删除")
                    for candidate in candidates:
                        if directory in candidate.parents:
                            continue
                        try:
                            content = json.loads(candidate.read_text(encoding="utf-8"))
                        except FileNotFoundError:
                            continue
                        if prefix in json.dumps(content, ensure_ascii=False):
                            raise HTTPException(status_code=409, detail="会话图片仍被其他画布、会话或模板引用，请先移除引用后再删除")
                except (OSError, ValueError) as error:
                    raise HTTPException(status_code=409, detail="无法确认会话资产引用，请先修复相关数据后再删除") from error
            index = self._read_index()
            trash = data_dir / "trash" / "conversations" / f"{conversation_id}-{uuid.uuid4().hex}"
            trash.parent.mkdir(parents=True, exist_ok=True)
            directory.rename(trash)
            retained_assets = False
            try:
                if not delete_assets and (trash / "assets").is_dir():
                    directory.mkdir()
                    (trash / "assets").rename(directory / "assets")
                    retained_assets = True
                self._write_index({"items": [item for item in index["items"] if item["id"] != conversation_id]})
                if self.history is not None:
                    self.history.remove_source("conversation", conversation_id)
            except Exception:
                # 索引更新失败时恢复会话和素材原来的位置。
                if retained_assets:
                    (directory / "assets").rename(trash / "assets")
                if directory.exists():
                    directory.rmdir()
                trash.rename(directory)
                try:
                    self._write_index(index)
                except OSError:
                    (directory.parent / "index.json").unlink(missing_ok=True)
                self._update_history(current)
                raise
            for jobs, tasks, job_projects, job_index, cancellations in (
                    (runtime.generation_jobs, runtime.generation_tasks, runtime.generation_job_projects, runtime.generation_job_index, runtime.generation_job_cancels),
                    (runtime.agent_chat_jobs, runtime.agent_chat_tasks, runtime.agent_chat_job_projects, runtime.agent_chat_job_index, runtime.agent_chat_job_cancels)):
                for job_id in [key for key, job in jobs.items() if isinstance(job, dict) and job.get("conversationId") == conversation_id]:
                    task = tasks.get(job_id)
                    if task is not None and not task.done():
                        continue
                    jobs.pop(job_id, None)
                    tasks.pop(job_id, None)
                    job_projects.pop(job_id, None)
                    cancellations.pop(job_id, None)
                    owned = job_index.get(owner)
                    if owned is not None:
                        owned.discard(job_id)
                        if not owned:
                            job_index.pop(owner, None)
            return {"success": True}

    @staticmethod
    def _job_log(job):
        request = job.get("request") or {}
        # Explicit allowlist excludes credentials, history, masks and binary references.
        safe_request = {key: copy.deepcopy(request[key]) for key in (
            "platformId", "model", "prompt", "count", "width", "height", "quality", "background", "size"
        ) if key in request}
        refs = [url for url in request.get("referenceImages", [])
                if isinstance(url, str) and len(url) <= 4096 and not url.lstrip().lower().startswith("data:")][:32]
        if refs:
            safe_request["referenceImages"] = refs
        started = parse_timestamp(job.get("startedAt"))
        completed = parse_timestamp(job.get("completedAt"))
        return {
            "id": "job-" + job["jobId"], "jobId": job["jobId"],
            "createdAt": int(started * 1000), "prompt": request.get("prompt", ""),
            "request": safe_request, "model": request.get("model", ""),
            "platform": request.get("platformId", ""), "refs": refs,
            "outputs": copy.deepcopy(job["images"]), "failed": copy.deepcopy(job.get("failed", [])),
            "count": request.get("count", job.get("count", 1)), "status": job.get("status", ""),
            "error": job.get("error") or "",
            "runMs": int(max(0, completed - started) * 1000) if completed and started else 0,
        }

    @staticmethod
    def _question_records(job):
        events = [event for event in job.get("events", []) if event.get("type") == "user_answer"]
        questions = []
        for entry in job.get("toolContext", []):
            for operation in entry.get("operations", []):
                if operation.get("tool") != "ask_user":
                    continue
                event = next((item for item in events if item.get("step") == entry.get("step")),
                             events[len(questions)] if len(questions) < len(events) else {})
                record = {"questionId": operation.get("operationId", ""), "step": entry.get("step"),
                          "question": copy.deepcopy(operation.get("args", {})), "content": entry.get("reply", ""),
                          "at": event.get("at", job.get("startedAt", 0))}
                if "answer" in entry:
                    record.update(answer=entry["answer"], answerStatus="answered")
                questions.append(record)
        if job.get("status") in ("cancelled", "error", "interrupted"):
            for operation in job.get("result", {}).get("operations", []):
                if operation.get("tool") == "ask_user" and not any(item["questionId"] == operation.get("operationId") for item in questions):
                    questions.append({"questionId": operation.get("operationId", ""), "step": job.get("step"),
                                      "question": copy.deepcopy(operation.get("args", {})),
                                      "content": job.get("result", {}).get("reply", ""), "at": job.get("startedAt", 0)})
        return questions[-240:]

    def record_job(self, job, kind="image"):
        conversation_id = job.get("conversationId")
        if not conversation_id:
            return None
        with self._lock:
            current = self.require(conversation_id)
            job_id = job.get("jobId")
            if not isinstance(job_id, str) or not job_id:
                raise ValueError("会话任务缺少 jobId")
            updated = copy.deepcopy(current)
            if job_id in updated.get("dismissedJobIds", []):
                return current
            # Client drafts/job IDs are not proof of acceptance; only a persisted
            # backend task promotes a staged conversation into the visible list.
            if job.get("status") != "cancelled":
                updated["pending"] = False
            if job_id not in updated["jobIds"]:
                updated["jobIds"].append(job_id)
            if kind == "agent":
                request = job.get("request") or {}
                result = job.get("result") or {}
                records = [{"id": f"job-{job_id}-user", "jobId": job_id, "role": "user", "content": request.get("message", ""),
                            "createdAt": int(parse_timestamp(job.get("startedAt")) * 1000),
                            "attachments": copy.deepcopy(request.get("attachments", []))}]
                if job.get("status") in ("success", "error", "cancelled", "interrupted"):
                    records.append({"id": f"job-{job_id}-assistant", "jobId": job_id, "role": "assistant",
                                    "createdAt": int(parse_timestamp(job.get("completedAt")) * 1000),
                                    "content": result.get("reply", ""), "status": job["status"], "error": job.get("error") or "",
                                    "replyHistory": [entry["reply"] for entry in job.get("toolContext", [])
                                                     if isinstance(entry.get("reply"), str) and entry["reply"]],
                                    "contextMeta": copy.deepcopy(job.get("contextMeta") or result.get("contextMeta")),
                                    "execution": {"status": job["status"],
                                                  "contextMeta": copy.deepcopy(job.get("contextMeta") or result.get("contextMeta")),
                                                  "events": copy.deepcopy(job.get("events", [])[-240:]),
                                                  "toolHistory": copy.deepcopy(job.get("toolHistory", [])[-240:]),
                                                  "questions": self._question_records(job),
                                                  "plan": copy.deepcopy(next((operation.get("args", {}).get("items", [])
                                                      for entry in reversed(job.get("toolContext", []))
                                                      for operation in reversed(entry.get("operations", []))
                                                      if operation.get("tool") == "plan_update"), []))}})
                for record in records:
                    position = next((i for i, item in enumerate(updated["messages"]) if item.get("id") == record["id"]), None)
                    if position is None:
                        updated["messages"].append(record)
                    elif record["role"] == "assistant":
                        updated["messages"][position] = record
            if kind == "image":
                record = self._job_log(job)
                logs = updated["generationLogs"]
                position = next((i for i, item in enumerate(logs) if item.get("id") == record["id"]), None)
                if position is None:
                    logs.append(record)
                else:
                    previous = logs[position]
                    outputs = {image.get("index", i): image for i, image in enumerate(previous.get("outputs", []))}
                    outputs.update({image.get("index", i): image for i, image in enumerate(record["outputs"])})
                    record["outputs"] = [outputs[key] for key in sorted(outputs)]
                    failed = {item.get("index", i): item for i, item in enumerate(previous.get("failed", []))}
                    failed.update({item.get("index", i): item for i, item in enumerate(record["failed"])})
                    # A recovered output supersedes its slot's failure; other failures survive projection updates.
                    record["failed"] = [failed[key] for key in sorted(failed) if key not in outputs]
                    if previous.get("status") in ("success", "error", "cancelled", "interrupted") and record["status"] == "generating":
                        record.update({key: previous.get(key) for key in ("status", "error", "runMs")})
                    logs[position] = record
            if updated == current:
                return current
            updated["revision"] += 1
            updated["updatedAt"] = now_iso()
            return self._persist(updated)

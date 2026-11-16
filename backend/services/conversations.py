"""Independent conversations; never reads or rewrites project snapshots."""
import copy
import json
import logging
import re
import threading
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException
from services.common import now_iso, parse_timestamp
from utils import atomic_write_text

logger = logging.getLogger(__name__)
_CONVERSATION_ID = re.compile(r"[a-f0-9]{32}")
_INDEX_FIELDS = ("id", "title", "revision", "createdAt", "updatedAt", "mode")
_MUTABLE_FIELDS = ("title", "messages", "generationLogs", "attachments", "jobIds", "mode", "draft")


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
                for field in ("messages", "generationLogs", "attachments", "jobIds"):
                    values = payload[field]
                    item_type = str if field == "jobIds" else dict
                    if not isinstance(values, list) or any(not isinstance(item, item_type) for item in values):
                        raise ValueError("会话记录类型无效")
                if payload.get("mode", "image") not in ("image", "agent"):
                    raise ValueError("会话模式无效")
                if not isinstance(payload.get("draft", {}), dict):
                    raise ValueError("会话草稿无效")
            except (KeyError, TypeError, ValueError) as error:
                logger.exception("会话数据损坏，保留原文件: %s", path)
                raise HTTPException(status_code=500, detail="会话数据损坏") from error
            return payload

    @staticmethod
    def _summary(payload):
        return {field: payload.get(field, "image" if field == "mode" else None) for field in _INDEX_FIELDS}

    def _read_index(self):
        root = Path(self.config.data_dir) / "conversations"
        path = root / "index.json"
        try:
            index = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(index, dict) or not isinstance(index.get("items"), list):
                raise ValueError("无效的会话索引")
            for item in index["items"]:
                if (not isinstance(item, dict) or set(item) != set(_INDEX_FIELDS)
                        or not isinstance(item.get("id"), str)
                        or not _CONVERSATION_ID.fullmatch(item["id"])
                        or not isinstance(item.get("title"), str)
                        or type(item.get("revision")) is not int
                        or not isinstance(item.get("createdAt"), str)
                        or not isinstance(item.get("updatedAt"), str)
                        or item.get("mode") not in ("image", "agent")):
                    raise ValueError("无效的会话索引条目")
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
            items = [item for item in items if needle in item["title"].casefold()]
            return {"items": sorted(items, key=lambda item: (item["updatedAt"], item["id"]), reverse=True)}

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

    def create(self, title="未命名对话"):
        with self._lock:
            conversation_id = uuid.uuid4().hex
            self.path(conversation_id).mkdir(parents=True, exist_ok=False)
            stamp = now_iso()
            return self._persist({
                "id": conversation_id, "title": title.strip() or "未命名对话", "revision": 0,
                "messages": [], "generationLogs": [], "attachments": [], "jobIds": [],
                "createdAt": stamp, "updatedAt": stamp, "mode": "image", "draft": {},
            })

    def save(self, conversation_id, payload):
        with self._lock:
            current = self.require(conversation_id)
            if type(payload.get("revision")) is not int or payload["revision"] != current["revision"]:
                raise HTTPException(status_code=409, detail="会话已更新，请重新加载后保存")
            updated = copy.deepcopy(current)
            for field in _MUTABLE_FIELDS:
                if field in payload:
                    updated[field] = copy.deepcopy(payload[field])
            updated["title"] = updated["title"].strip() or "未命名对话"
            if updated == current:
                self._update_history(current)
                return current
            updated["revision"] += 1
            updated["updatedAt"] = now_iso()
            return self._persist(updated)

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
            "outputs": copy.deepcopy(job["images"]), "status": job.get("status", ""),
            "error": job.get("error") or "",
            "runMs": int(max(0, completed - started) * 1000) if completed and started else 0,
        }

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
                                    "content": result.get("reply", ""), "status": job["status"], "error": job.get("error") or ""})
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
                    if previous.get("status") in ("success", "error", "cancelled", "interrupted") and record["status"] == "generating":
                        record.update({key: previous.get(key) for key in ("status", "error", "runMs")})
                    logs[position] = record
            if updated == current:
                return current
            updated["revision"] += 1
            updated["updatedAt"] = now_iso()
            return self._persist(updated)

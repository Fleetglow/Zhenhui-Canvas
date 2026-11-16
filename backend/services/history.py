"""Rebuildable image history; source snapshots remain authoritative."""

import base64
import hashlib
import json
import logging
import math
import re
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException

logger = logging.getLogger(__name__)
_SOURCE_ID = re.compile(r"[a-f0-9]{32}")
_ITEM_ID = re.compile(r"[a-f0-9]{64}")


class HistoryService:
    def __init__(self, config, index):
        self.config = config
        self.index = index
        self._lock = threading.RLock()

    @contextmanager
    def _database(self, data_dir):
        data_dir.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(str(data_dir / "history.sqlite3"), timeout=30)
        db.row_factory = sqlite3.Row
        try:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS sources (
                    source_type TEXT NOT NULL, source_id TEXT NOT NULL,
                    mtime_ns INTEGER, size INTEGER, name TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (source_type, source_id)
                );
                CREATE TABLE IF NOT EXISTS items (
                    id TEXT PRIMARY KEY, source_type TEXT NOT NULL,
                    source_id TEXT NOT NULL, record_id TEXT NOT NULL,
                    image_id TEXT NOT NULL, prompt TEXT NOT NULL,
                    created_at INTEGER NOT NULL, url TEXT NOT NULL,
                    thumbnail_url TEXT NOT NULL, parameters TEXT NOT NULL,
                    source_name TEXT NOT NULL, model TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS history_order ON items(created_at, id);
                CREATE INDEX IF NOT EXISTS history_source ON items(source_type, source_id);
                CREATE TABLE IF NOT EXISTS favorites (item_id TEXT PRIMARY KEY);
            """)
            columns = {row[1] for row in db.execute("PRAGMA table_info(sources)")}
            for column, definition in (("mtime_ns", "INTEGER"), ("size", "INTEGER"), ("name", "TEXT NOT NULL DEFAULT ''")):
                if column not in columns:
                    db.execute(f"ALTER TABLE sources ADD COLUMN {column} {definition}")
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def _source(source_type, source_id):
        if source_type not in ("project", "conversation") or not isinstance(source_id, str) or not _SOURCE_ID.fullmatch(source_id):
            raise HTTPException(status_code=400, detail="无效的历史来源")

    @staticmethod
    def _timestamp(value):
        try:
            if isinstance(value, str):
                try:
                    value = float(value)
                except ValueError:
                    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
                    if stamp.tzinfo is None:
                        stamp = stamp.replace(tzinfo=timezone.utc)
                    value = stamp.timestamp() * 1000
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                return 0
            return max(0, min(int(value), 9223372036854775807))
        except (ValueError, OverflowError, OSError):
            return 0

    @staticmethod
    def _text(value):
        return str(value) if isinstance(value, (str, int, float)) and not isinstance(value, bool) else ""

    @staticmethod
    def _asset_url(value, source_type, source_id):
        if not isinstance(value, str):
            return ""
        if value.startswith("/api/assets/") and source_type == "project":
            return f"/api/projects/{source_id}/assets/{value[len('/api/assets/'):]}"
        return value

    def _items(self, source_type, source_id, payload, name):
        if not isinstance(payload, dict):
            raise ValueError("历史来源快照必须是对象")
        for field in ("generationLogs", "agentSessions", "messages"):
            if field in payload and not isinstance(payload[field], list):
                raise ValueError(f"历史来源 {field} 必须是数组")
        source_name = self._text(name or payload.get("title") or payload.get("name"))
        rows = {}
        log_ids, image_keys = set(), set()

        def add(record, image, record_id, image_index):
            if not isinstance(image, dict):
                return
            url = self._asset_url(image.get("url"), source_type, source_id)
            if not url:
                return
            image_id = self._text(image.get("id")) or self._text(image.get("index")) or str(image_index)
            identity = [source_type, source_id, record_id, image_id]
            item_id = hashlib.sha256(json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
            meta = image.get("meta") if isinstance(image.get("meta"), dict) else {}
            request = record.get("request", meta.get("request", {}))
            parameters = {key: request[key] for key in (
                "platformId", "model", "count", "width", "height", "quality", "background", "size"
            ) if isinstance(request, dict) and key in request}
            for key in ("model", "platform", "platformId"):
                value = record.get(key) or meta.get(key)
                if value is not None:
                    parameters[key] = value
            model = self._text(parameters.get("model"))
            prompt = self._text(record.get("prompt") or meta.get("prompt") or (request.get("prompt") if isinstance(request, dict) else ""))
            created_at = self._timestamp(record.get("createdAt") or image.get("receivedAt") or payload.get("createdAt"))
            thumbnail = self._asset_url(image.get("thumbnailUrl"), source_type, source_id)
            if not thumbnail:
                thumbnail = url + "/thumbnail" if url.startswith(("/api/assets/", "/api/projects/", "/api/conversations/")) and "/assets/" in url else url
            rows[item_id] = (item_id, source_type, source_id, record_id, image_id, prompt,
                             created_at, url, thumbnail, json.dumps(parameters, ensure_ascii=False), source_name, model)
            image_keys.add((record_id, image_id))

        for position, record in enumerate(payload.get("generationLogs", [])):
            if not isinstance(record, dict):
                continue
            record_id = self._text(record.get("id")) or f"log:{position}"
            outputs = record.get("outputs")
            if not isinstance(outputs, list) or not outputs:
                outputs = record.get("images", [])
            if not isinstance(outputs, list):
                continue
            for image_index, image in enumerate(outputs):
                add(record, image, record_id, image_index)
            if any(isinstance(image, dict) and isinstance(image.get("url"), str) and image["url"] for image in outputs):
                log_ids.add(record_id)

        sessions = [("conversation", payload)] if source_type == "conversation" else []
        sessions.extend((f"session:{self._text(session.get('id')) or position}", session)
                        for position, session in enumerate(payload.get("agentSessions", [])) if isinstance(session, dict))
        for session_id, session in sessions:
            messages = session.get("messages", [])
            if not isinstance(messages, list):
                continue
            for position, message in enumerate(messages):
                if not isinstance(message, dict):
                    continue
                images = message.get("images", [])
                if not isinstance(images, list):
                    continue
                record_id = f"{session_id}:message:{self._text(message.get('id')) or position}"
                for image_index, image in enumerate(images):
                    if not isinstance(image, dict):
                        continue
                    image_record_id = self._text(image.get("logId")) or record_id
                    image_id = self._text(image.get("id")) or self._text(image.get("index")) or str(image_index)
                    if image_record_id in log_ids or (image_record_id, image_id) in image_keys:
                        continue
                    add(message, image, image_record_id, image_index)
        return list(rows.values())

    @staticmethod
    def _source_path(data_dir, source_type, source_id):
        collection, filename = ("projects", "project.json") if source_type == "project" else ("conversations", "conversation.json")
        return data_dir / collection / source_id / filename

    @staticmethod
    def _signature(path):
        try:
            stat = path.stat()
            return stat.st_mtime_ns, stat.st_size
        except FileNotFoundError:
            return None, None

    def _replace(self, db, source_type, source_id, rows, signature, name):
        db.execute("DELETE FROM items WHERE source_type = ? AND source_id = ?", (source_type, source_id))
        db.executemany("INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
        db.execute("INSERT OR REPLACE INTO sources (source_type, source_id, mtime_ns, size, name) VALUES (?, ?, ?, ?, ?)",
                   (source_type, source_id, *signature, name))

    def update_source(self, source_type, source_id, payload, name=''):
        self._source(source_type, source_id)
        with self._lock:
            data_dir = Path(self.config.data_dir)
            path = self._source_path(data_dir, source_type, source_id)
            signature = self._signature(path)
            # A later save may have committed before this asynchronous hook ran.
            if signature != (None, None):
                payload = json.loads(path.read_text(encoding="utf-8"))
            rows = self._items(source_type, source_id, payload, name)
            source_name = self._text(name or payload.get("title") or payload.get("name"))
            with self._database(data_dir) as db:
                self._replace(db, source_type, source_id, rows, signature, source_name)

    def remove_source(self, source_type, source_id):
        self._source(source_type, source_id)
        with self._lock:
            data_dir = Path(self.config.data_dir)
            signature = self._signature(self._source_path(data_dir, source_type, source_id))
            with self._database(data_dir) as db:
                # Remember the old snapshot so an overlapping deletion cannot resurrect it.
                self._replace(db, source_type, source_id, [], signature, "")

    def rename_source(self, source_type, source_id, name):
        self._source(source_type, source_id)
        with self._lock, self._database(Path(self.config.data_dir)) as db:
            self._rename(db, source_type, source_id, self._text(name))
        return {"success": True}

    @staticmethod
    def _rename(db, source_type, source_id, name):
        db.execute("UPDATE items SET source_name = ? WHERE source_type = ? AND source_id = ?", (name, source_type, source_id))
        db.execute("UPDATE sources SET name = ? WHERE source_type = ? AND source_id = ?", (name, source_type, source_id))

    def _ensure_index(self, db, data_dir, projects):
        known = {(row["source_type"], row["source_id"]): row for row in db.execute("SELECT * FROM sources")}
        candidates = {}
        for project in projects:
            if not isinstance(project, dict):
                continue
            source_id = project.get("id")
            if isinstance(source_id, str) and _SOURCE_ID.fullmatch(source_id):
                candidates[("project", source_id)] = self._text(project.get("name"))
        conversations = data_dir / "conversations"
        complete_types = {"project"}
        try:
            try:
                directories = list(conversations.iterdir())
            except FileNotFoundError:
                directories = []
            for directory in directories:
                if _SOURCE_ID.fullmatch(directory.name) and directory.is_dir():
                    candidates[("conversation", directory.name)] = None
            complete_types.add("conversation")
        except OSError:
            logger.exception("无法发现历史会话来源: %s", conversations)
        for (source_type, source_id), name in candidates.items():
            path = self._source_path(data_dir, source_type, source_id)
            previous = known.get((source_type, source_id))
            if previous is not None and name is not None and name != previous["name"]:
                self._rename(db, source_type, source_id, name)
            try:
                signature = self._signature(path)
                if signature == (None, None):
                    logger.warning("历史来源快照缺失，保留旧索引: %s", path)
                    continue
                if previous is not None and signature == (previous["mtime_ns"], previous["size"]):
                    continue
                payload = json.loads(path.read_text(encoding="utf-8"))
                rows = self._items(source_type, source_id, payload, name)
                source_name = self._text(name if name is not None else payload.get("title") or payload.get("name"))
            except (OSError, ValueError, TypeError, RecursionError):
                logger.exception("跳过无法读取的历史来源，保留旧索引: %s", path)
                continue
            self._replace(db, source_type, source_id, rows, signature, source_name)
        for source_type, source_id in known.keys() - candidates.keys():
            if source_type in complete_types:
                db.execute("DELETE FROM items WHERE source_type = ? AND source_id = ?", (source_type, source_id))
                db.execute("DELETE FROM sources WHERE source_type = ? AND source_id = ?", (source_type, source_id))

    def _projects(self):
        # Read before taking the history lock: project-save hooks may hold index_lock.
        index = self.index._read_index()
        projects = index.get("projects", []) if isinstance(index, dict) else []
        return projects if isinstance(projects, list) else []

    def ensure_index(self):
        data_dir = Path(self.config.data_dir)
        projects = self._projects()
        with self._lock:
            if data_dir != Path(self.config.data_dir):
                raise HTTPException(status_code=409, detail="数据目录已切换，请重试")
            with self._database(data_dir) as db:
                self._ensure_index(db, data_dir, projects)

    @staticmethod
    def _item(row):
        return {"id": row["id"], "sourceType": row["source_type"], "sourceId": row["source_id"],
                "recordId": row["record_id"], "imageId": row["image_id"], "prompt": row["prompt"],
                "createdAt": row["created_at"], "url": row["url"], "thumbnailUrl": row["thumbnail_url"],
                "favorite": bool(row["favorite"]), "parameters": json.loads(row["parameters"]),
                "sourceName": row["source_name"]}

    @staticmethod
    def _decode_cursor(cursor, binding):
        try:
            if not isinstance(cursor, str) or len(cursor) > 2048 or not re.fullmatch(r"[A-Za-z0-9_-]+", cursor):
                raise ValueError
            value = json.loads(base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True))
            if (not isinstance(value, dict) or set(value) != {"v", "filter", "time", "id"}
                    or type(value["v"]) is not int or value["v"] != 1 or value["filter"] != binding
                    or type(value["time"]) is not int or not 0 <= value["time"] <= 9223372036854775807
                    or not isinstance(value["id"], str) or not _ITEM_ID.fullmatch(value["id"])):
                raise ValueError
            return value["time"], value["id"]
        except (ValueError, TypeError, UnicodeError, RecursionError):
            raise HTTPException(status_code=400, detail="无效的历史游标") from None

    def query(self, cursor='', limit=60, search='', sort='newest', favorites=False):
        if (type(limit) is not int or not 1 <= limit <= 100 or sort not in ("newest", "oldest")
                or not isinstance(search, str) or type(favorites) is not bool):
            raise HTTPException(status_code=400, detail="无效的历史查询参数")
        search = search.strip()
        binding = hashlib.sha256(json.dumps([search, sort, favorites], ensure_ascii=False).encode()).hexdigest()
        position = self._decode_cursor(cursor, binding) if cursor else None
        where, values = [], []
        if search:
            where.append("(instr(lower(i.prompt), lower(?)) > 0 OR instr(lower(i.source_name), lower(?)) > 0 OR instr(lower(i.model), lower(?)) > 0)")
            values.extend([search] * 3)
        if favorites:
            where.append("f.item_id IS NOT NULL")
        if position:
            operator = "<" if sort == "newest" else ">"
            where.append(f"(i.created_at, i.id) {operator} (?, ?)")
            values.extend(position)
        direction = "DESC" if sort == "newest" else "ASC"
        sql = "SELECT i.*, f.item_id IS NOT NULL AS favorite FROM items i LEFT JOIN favorites f ON f.item_id = i.id"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += f" ORDER BY i.created_at {direction}, i.id {direction} LIMIT ?"
        values.append(limit + 1)
        data_dir = Path(self.config.data_dir)
        projects = self._projects()
        with self._lock:
            if data_dir != Path(self.config.data_dir):
                raise HTTPException(status_code=409, detail="数据目录已切换，请重试")
            with self._database(data_dir) as db:
                self._ensure_index(db, data_dir, projects)
                rows = db.execute(sql, values).fetchall()
        has_more = len(rows) > limit
        items = [self._item(row) for row in rows[:limit]]
        next_cursor = ""
        if has_more:
            last = items[-1]
            token = {"v": 1, "filter": binding, "time": last["createdAt"], "id": last["id"]}
            next_cursor = base64.urlsafe_b64encode(json.dumps(token, separators=(",", ":")).encode()).decode().rstrip("=")
        return {"items": items, "nextCursor": next_cursor, "hasMore": has_more}

    def invalidate_index(self):
        """Drop rebuildable caches after a restore, preserving independent favorites."""
        with self._lock, self._database(Path(self.config.data_dir)) as db:
            db.execute("DELETE FROM items")
            db.execute("DELETE FROM sources")

    def export_favorites(self) -> list[str]:
        with self._lock, self._database(Path(self.config.data_dir)) as db:
            return [row[0] for row in db.execute("SELECT item_id FROM favorites ORDER BY item_id")
                    if isinstance(row[0], str) and _ITEM_ID.fullmatch(row[0])]

    def import_favorites(self, ids) -> None:
        if not isinstance(ids, list) or any(not isinstance(item_id, str) or not _ITEM_ID.fullmatch(item_id) for item_id in ids):
            raise HTTPException(status_code=400, detail="无效的历史收藏备份")
        values = sorted(set(ids))
        with self._lock, self._database(Path(self.config.data_dir)) as db:
            db.execute("DELETE FROM favorites")
            db.executemany("INSERT INTO favorites (item_id) VALUES (?)", [(item_id,) for item_id in values])

    def set_favorite(self, item_id, favorite):
        if not isinstance(item_id, str) or not _ITEM_ID.fullmatch(item_id) or type(favorite) is not bool:
            raise HTTPException(status_code=400, detail="无效的历史收藏参数")
        data_dir = Path(self.config.data_dir)
        projects = self._projects()
        with self._lock:
            if data_dir != Path(self.config.data_dir):
                raise HTTPException(status_code=409, detail="数据目录已切换，请重试")
            with self._database(data_dir) as db:
                self._ensure_index(db, data_dir, projects)
                if db.execute("SELECT 1 FROM items WHERE id = ?", (item_id,)).fetchone() is None:
                    raise HTTPException(status_code=404, detail="历史图片不存在")
                if favorite:
                    db.execute("INSERT OR IGNORE INTO favorites VALUES (?)", (item_id,))
                else:
                    db.execute("DELETE FROM favorites WHERE item_id = ?", (item_id,))
                row = db.execute("SELECT i.*, f.item_id IS NOT NULL AS favorite FROM items i LEFT JOIN favorites f ON f.item_id = i.id WHERE i.id = ?", (item_id,)).fetchone()
                return self._item(row)

"""Find local image files whose recorded references allow bulk cleanup."""
import json
import os
import re
import sqlite3
import stat
import time
from contextlib import closing
from urllib.parse import quote, unquote

from constants import AGENT_CHAT_STORE_NAME, GENERATION_STORE_NAME, LEGACY_GENERATION_STORE_NAME
from services.assets import read_retained_assets
from services.common import parse_timestamp
from utils import IMAGE_EXT_MIME

_OWNER = re.compile(r"[a-f0-9]{32}")
_JOB_FILES = (GENERATION_STORE_NAME, LEGACY_GENERATION_STORE_NAME, AGENT_CHAT_STORE_NAME)
_ASSET_URL = re.compile(
    r"/api/(?:(?:projects/[a-f0-9]{32}|conversations/([a-f0-9]{32}))/)?assets/(input|output)/([^/?#\s<>\"'`]+)"
    r"|/api/templates/assets/([^/?#\s<>\"'`]+)"
)
# Uploads may be used by a browser draft before its first save reaches the server.
_ORPHAN_GRACE_SECONDS = 24 * 60 * 60


def _asset_keys(value):
    pending = [value]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)
        elif isinstance(value, str):
            for conversation, kind, filename, template in _ASSET_URL.findall(value):
                raw_name = template or filename
                name = unquote(raw_name)
                if name in ("", ".", "..") or any(char in name for char in "/\\\x00"):
                    continue
                scope, folder = ("templates", "assets") if template else (conversation or "project", kind)
                yield scope, folder, os.path.normcase(name)
                # Saved messages can wrap an asset URL in Markdown link delimiters.
                stripped = raw_name.rstrip(")]},;.!，。；）】")
                if stripped != raw_name:
                    yield scope, folder, os.path.normcase(unquote(stripped))


def _saved_generation(records, historical, generated):
    if not isinstance(records, list):
        raise ValueError("生成记录不是数组")
    for record in records:
        if not isinstance(record, dict):
            raise ValueError("生成记录不是对象")
        historical.update(_asset_keys(record))
        outputs = record.get("outputs") or record.get("images") or []
        if not isinstance(outputs, list):
            raise ValueError("生成结果不是数组")
        stamp = parse_timestamp(record.get("completedAt") or record.get("createdAt") or record.get("startedAt"))
        if stamp > 1e11:
            stamp /= 1000
        for image in outputs:
            url = image.get("url") if isinstance(image, dict) else None
            if isinstance(url, str):
                for key in _asset_keys(url):
                    if key[1] == "output":
                        generated[key] = max(stamp, generated.get(key, 0))


def _job_refs(jobs, is_agent, active, historical, generated):
    for job in jobs:
        if not isinstance(job, dict):
            raise ValueError("任务记录不是对象")
        if job.get("status") in ("success", "error", "cancelled", "interrupted", "failed"):
            if is_agent:
                historical.update(_asset_keys(job))
            else:
                _saved_generation([job], historical, generated)
        else:
            active.update(_asset_keys(job))


def _read_snapshot(path):
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("素材引用文件不是对象")
    return payload


def _check_reference_path(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError("无法核对链接中的素材引用")


def _check_reference_sources(root):
    for name in ("project.json", "prompt-templates.json", "history.sqlite3", "templates", "projects", "conversations"):
        _check_reference_path(root / name)
    _check_reference_path(root / "templates" / "prompt-templates.json")
    for collection, document in (("projects", "project.json"), ("conversations", "conversation.json")):
        directory = root / collection
        if directory.is_dir():
            for owner in directory.iterdir():
                if _OWNER.fullmatch(owner.name):
                    _check_reference_path(owner)
                    for name in (document, *_JOB_FILES):
                        _check_reference_path(owner / name)


def classify_assets(root, files, running_generation, running_agents):
    _check_reference_sources(root)
    protected, active, generated = set(), set(), {}
    historical = {("project", kind, os.path.normcase(name)) for kind, name in read_retained_assets(root / "assets")}
    for path in files:
        parts = path.relative_to(root).parts
        if parts == ("project.json",):
            payload = _read_snapshot(path)
            _saved_generation(payload.pop("generationLogs", []), historical, generated)
            protected.update(_asset_keys(payload))
        elif parts in (("prompt-templates.json",), ("templates", "prompt-templates.json")):
            protected.update(_asset_keys(_read_snapshot(path)))
        elif len(parts) == 3 and parts[0] in ("projects", "conversations") and _OWNER.fullmatch(parts[1]):
            document = "project.json" if parts[0] == "projects" else "conversation.json"
            if path.name == document:
                payload = _read_snapshot(path)
                # Standalone conversations display their generation history as part of the chat.
                references = protected if parts[0] == "conversations" else historical
                _saved_generation(payload.pop("generationLogs", []), references, generated)
                protected.update(_asset_keys(payload))
            elif path.name in _JOB_FILES:
                _job_refs(_read_snapshot(path).values(), path.name == AGENT_CHAT_STORE_NAME, active, historical, generated)
            elif any(path.name.startswith(f"{name}.corrupt-") for name in (document, *_JOB_FILES)):
                raise ValueError("画布、对话或任务存在隔离的损坏记录")
        elif parts[:2] in (("trash", "projects"), ("trash", "conversations")) and path.name in ("project.json", "conversation.json"):
            # Deleted projects/conversations may have been explicitly removed with their assets retained.
            historical.update(_asset_keys(_read_snapshot(path)))
    _job_refs(running_generation, False, active, historical, generated)
    _job_refs(running_agents, True, active, historical, generated)
    history = root / "history.sqlite3"
    if history in files:
        with closing(sqlite3.connect(history.as_uri() + "?mode=ro", uri=True)) as db:
            tables = {name for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if "favorites" in tables:
                for url, favorite in db.execute("SELECT i.url, f.item_id FROM items i LEFT JOIN favorites f ON f.item_id = i.id"):
                    (protected if favorite else historical).update(_asset_keys(url))
            elif "items" in tables:
                for (url,) in db.execute("SELECT url FROM items"):
                    historical.update(_asset_keys(url))

    orphans, unused, in_use, pending = {}, {}, {}, set()
    cutoff = time.time() - _ORPHAN_GRACE_SECONDS
    for path, (info, url, key) in asset_catalog(root, files):
        entry = (info, url, generated.get(key) or info.st_mtime)
        if key in active:
            in_use[path] = entry
            pending.add(path)
        elif key in protected:
            in_use[path] = entry
        elif key in historical or (key[0] not in ("project", "templates")
                                   and root / "conversations" / key[0] / "conversation.json" not in files):
            # Deleting a conversation with "keep assets" leaves its asset directory in place.
            unused[path] = entry
        elif info.st_mtime > cutoff:
            # Unsaved browser drafts can still be writing references to recent uploads.
            unused[path] = entry
            pending.add(path)
        elif key[1] == "output" and key[2].startswith("generated_"):
            unused[path] = entry
        else:
            orphans[path] = info
    return {"orphans": orphans, "unused": unused, "in-use": in_use, "pending": pending}


def trashed_project_asset_refs(root, files):
    refs = set()
    for path in files:
        parts = path.relative_to(root).parts
        if len(parts) == 4 and parts[:2] == ("trash", "projects") and path.name == "project.json":
            refs.update((kind, name) for scope, kind, name in _asset_keys(_read_snapshot(path)) if scope == "project")
    return refs


def legacy_retained_project_assets(root):
    directory = root / "trash" / "projects"
    try:
        for path in (root / "trash", directory):
            info = path.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                return set()
        snapshots = []
        for owner in directory.iterdir():
            info = owner.lstat()
            if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                continue
            snapshot = owner / "project.json"
            if snapshot.is_file() and not snapshot.is_symlink():
                snapshots.append(snapshot)
    except FileNotFoundError:
        return set()
    return trashed_project_asset_refs(root, snapshots)


def asset_catalog(root, files):
    """Enumerate images in the application's live asset directories."""
    for path, info in files.items():
        parts = path.relative_to(root).parts
        if path.suffix[1:].lower() not in IMAGE_EXT_MIME:
            continue
        if len(parts) == 3 and parts[0] == "assets" and parts[1] in ("input", "output"):
            key = ("project", *parts[1:])
            prefix = "/api/assets"
        elif len(parts) == 5 and parts[0] == "conversations" and _OWNER.fullmatch(parts[1]) and parts[2] == "assets" and parts[3] in ("input", "output"):
            key = (parts[1], *parts[3:])
            prefix = f"/api/conversations/{parts[1]}/assets"
        elif len(parts) == 3 and parts[:2] == ("templates", "assets"):
            key = ("templates", "assets", parts[2])
            prefix = "/api/templates"
        else:
            continue
        key = (*key[:2], os.path.normcase(key[2]))
        yield path, (info, f"{prefix}/{key[1]}/{quote(path.name)}", key)

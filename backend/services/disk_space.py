"""Read local disk usage and clean confirmed application-owned files."""
import hashlib
import logging
import math
import re
import sqlite3
import stat
from calendar import monthrange
from datetime import datetime, time, timedelta
from typing import Literal

from fastapi import HTTPException

from services.assets import retain_assets
from services.conversations import ConversationService
from services.disk_assets import asset_catalog, classify_assets, trashed_project_asset_refs

logger = logging.getLogger(__name__)

_THUMBNAIL = re.compile(r"[a-f0-9]{64}\.[a-f0-9]{64}\.(256|512|1024|2048)\.(png|jpg)(\.json)?")
_TRASH_ROOTS = (
    ("trash", "projects"),
    ("trash", "conversations"),
    ("trash", "assets", "input"),
    ("trash", "assets", "output"),
    ("templates", "trash", "assets"),
)


def _regular_entry(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        return None
    return info if stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode) else None


def _walk(path):
    pending = [path]
    while pending:
        path = pending.pop()
        info = _regular_entry(path)
        if info is None:
            continue
        if stat.S_ISREG(info.st_mode):
            yield path, info
        else:
            try:
                pending.extend(path.iterdir())
            except FileNotFoundError:
                continue


def _directory(root, parts):
    entry = _regular_entry(root)
    if entry is None or not stat.S_ISDIR(entry.st_mode):
        return None
    for name in parts:
        root /= name
        entry = _regular_entry(root)
        if entry is None or not stat.S_ISDIR(entry.st_mode):
            return None
    return root


def _signature(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def _revision(root, entries):
    digest = hashlib.sha256()
    for path, info in sorted(entries.items()):
        digest.update(repr((path.relative_to(root).parts, _signature(info))).encode())
    return digest.hexdigest()


def _category(root, name, files, *, cleanable=True, confirm=False):
    result = {"id": name, "bytes": sum(info.st_size for info in files.values()),
              "files": len(files), "cleanable": cleanable}
    if confirm:
        result["revision"] = _revision(root, files)
    return result


DiskSafeCategory = Literal["orphans", "thumbnails", "trash"]
DiskAssetCategory = Literal["unused", "in-use"]
DiskAssetPeriod = Literal["all", "week", "month", "quarter", "half-year", "custom"]
_MONTHS_BY_PERIOD = {"month": 1, "quarter": 3, "half-year": 6}


def _asset_bounds(period, start_date, end_date):
    now = datetime.now()
    if period == "custom":
        if start_date is None or end_date is None or not start_date <= end_date <= now.date():
            raise HTTPException(400, "请选择有效的日期范围")
        try:
            start = datetime.combine(start_date, time.min).timestamp()
            next_day = datetime.combine(end_date + timedelta(days=1), time.min).timestamp()
            # Include the entire end date, up to but excluding the following midnight.
            return start, math.nextafter(next_day, -math.inf)
        except (OSError, OverflowError, ValueError):
            raise HTTPException(400, "请选择有效的日期范围") from None
    if start_date is not None or end_date is not None:
        raise HTTPException(400, "请在自定义时间中选择日期范围")
    if period == "all":
        return 0, float("inf")
    if period == "week":
        return 0, (now - timedelta(days=7)).timestamp()
    year, month = divmod(now.year * 12 + now.month - 1 - _MONTHS_BY_PERIOD[period], 12)
    month += 1
    day = min(now.day, monthrange(year, month)[1])
    return 0, now.replace(year=year, month=month, day=day).timestamp()


class DiskSpaceService:
    def __init__(self, config, thumbnails, runtime, jobs, history):
        self.config = config
        self.thumbnails = thumbnails
        self.runtime = runtime
        self.jobs = jobs
        self.history = history

    @staticmethod
    def _trash_files(root):
        return {
            path: info
            for parts in _TRASH_ROOTS
            if (directory := _directory(root, parts)) is not None
            for path, info in _walk(directory)
        }

    @staticmethod
    def _thumbnail_files(root):
        cache = _directory(root, ("thumbnail-cache",))
        if cache is None:
            return {}
        return {
            path: info for path in cache.iterdir()
            if _THUMBNAIL.fullmatch(path.name)
            and (info := _regular_entry(path)) is not None
            and stat.S_ISREG(info.st_mode)
        }

    def _assets(self, root, files, generation, agents):
        try:
            return classify_assets(root, files, generation, agents)
        except (OSError, ValueError, sqlite3.Error, RecursionError):
            logger.warning("无法核对素材引用", exc_info=True)
            raise HTTPException(503, "暂时无法核对素材引用，请稍后刷新重试") from None

    def usage(self, generation, agents):
        root = self.config.data_dir.resolve()
        try:
            with ConversationService._lock:
                files = dict(_walk(root))
                trash = self._trash_files(root)
                try:
                    assets = self._assets(root, files, generation, agents)
                    available = True
                    asset_paths = assets["orphans"].keys() | assets["unused"].keys() | assets["in-use"].keys()
                except HTTPException:
                    assets = {"orphans": {}, "unused": {}, "in-use": {}, "pending": set()}
                    asset_paths = {path for path, _ in asset_catalog(root, files)}
                    available = False
            with self.thumbnails._lock:
                thumbnails = self._thumbnail_files(root)
        except OSError:
            logger.warning("无法统计应用数据占用", exc_info=True)
            raise HTTPException(503, "无法统计磁盘空间，请检查数据目录后重试") from None
        self._check_root(root)
        known = asset_paths | thumbnails.keys() | trash.keys()
        other = {path: info for path, info in files.items() if path not in known}
        categories = [_category(root, "orphans", assets["orphans"], cleanable=available, confirm=True)]
        for category in ("unused", "in-use"):
            entries = assets[category]
            categories.append(_category(root, category, {path: entry[0] for path, entry in entries.items()},
                                        cleanable=available and bool(entries.keys() - assets["pending"])))
        categories.extend([
            _category(root, "thumbnails", thumbnails, confirm=True),
            _category(root, "trash", trash, confirm=True),
            _category(root, "data", other, cleanable=False),
        ])
        return {"dataDir": str(root), "usedBytes": sum(info.st_size for info in (files | thumbnails | trash).values()),
                "categories": categories, "assetsUnavailable": not available}

    def _selectable_assets(self, root, category, period, start_date, end_date, generation, agents):
        start, end = _asset_bounds(period, start_date, end_date)
        assets = self._assets(root, self._asset_scan(root), generation, agents)
        return {path: entry for path, entry in assets[category].items()
                if path not in assets["pending"] and start <= entry[2] <= end}

    @staticmethod
    def _asset_scan(root):
        try:
            return dict(_walk(root))
        except OSError:
            logger.warning("无法扫描素材文件", exc_info=True)
            raise HTTPException(503, "无法读取待清理文件，请稍后重试") from None

    @staticmethod
    def _asset_revision(root, assets):
        return _revision(root, {path: entry[0] for path, entry in assets.items()})

    def list_assets(self, category, period, start_date, end_date, generation, agents):
        root = self.config.data_dir.resolve()
        with ConversationService._lock:
            assets = self._selectable_assets(root, category, period, start_date, end_date, generation, agents)
        self._check_root(root)
        return {
            "dataDir": str(root), "revision": self._asset_revision(root, assets),
            "items": [{"id": url, "url": url, "bytes": info.st_size}
                      for info, url, _ in sorted(assets.values(), key=lambda entry: (entry[2], entry[1]), reverse=True)],
        }

    def _check_root(self, root):
        if root != self.config.data_dir.resolve():
            raise HTTPException(409, "数据目录已更换，请刷新后重试")

    def cleanup(self, category, data_dir, revision, period, start_date, end_date, asset_ids):
        root = self.config.data_dir.resolve()
        if str(root) != data_dir:
            raise HTTPException(409, "数据目录已更换，请刷新后重试")
        try:
            if category == "thumbnails":
                with self.thumbnails._lock:
                    files = self._thumbnail_files(root)
                    if _revision(root, files) != revision:
                        raise HTTPException(409, "缩略图缓存已变化，请刷新后重新确认")
                    return self._remove(root, files)
            with ConversationService._lock:
                if category == "trash":
                    files = self._trash_files(root)
                    if _revision(root, files) != revision:
                        raise HTTPException(409, "回收站内容已变化，请刷新后重新确认")
                    return self._remove_trash(root, files)
                return self._clean_assets(root, category, revision, period, start_date, end_date, asset_ids)
        except OSError:
            logger.warning("无法读取可清理文件", exc_info=True)
            raise HTTPException(503, "无法读取待清理文件，请稍后重试") from None

    def cleanup_safe(self, data_dir, revisions):
        root = self.config.data_dir.resolve()
        if str(root) != data_dir:
            raise HTTPException(409, "数据目录已更换，请刷新后重试")
        try:
            with ConversationService._lock, self.history._lock:
                groups = {}
                if "orphans" in revisions:
                    self._check_jobs()
                    groups["orphans"] = self._orphan_files(root)
                if "trash" in revisions:
                    groups["trash"] = self._trash_files(root)
                with self.thumbnails._lock:
                    if "thumbnails" in revisions:
                        groups["thumbnails"] = self._thumbnail_files(root)
                    # Reject stale confirmations before removing files from any group.
                    if any(_revision(root, files) != revisions[name] for name, files in groups.items()):
                        raise HTTPException(409, "待清理内容已变化，请刷新后重新确认")
                    self._check_root(root)
                    trash = self._remove_trash(root, groups.get("trash", {}))
                    thumbnails = self._remove(root, groups.get("thumbnails", {}))
                    orphans = self._remove(root, groups.get("orphans", {}), invalidate=True)
                    return {key: count + thumbnails[key] + orphans[key] for key, count in trash.items()}
        except OSError:
            logger.warning("无法读取可清理文件", exc_info=True)
            raise HTTPException(503, "无法读取待清理文件，请稍后重试") from None

    def _remove_trash(self, root, files):
        self._check_root(root)
        try:
            # Older versions recorded retained project assets only in the trashed project.
            retain_assets(root / "assets", trashed_project_asset_refs(root, files))
        except (OSError, ValueError):
            logger.warning("无法确认回收站画布的保留素材", exc_info=True)
            raise HTTPException(503, "无法确认需要保留的画布素材，请稍后重试") from None
        return self._remove(root, files)

    def _check_jobs(self):
        if self.jobs.running_job_count():
            raise HTTPException(409, "还有任务正在运行，请等待任务完成后重试")

    def _orphan_files(self, root):
        return self._assets(root, self._asset_scan(root), self.runtime.generation_jobs.values(),
                            self.runtime.agent_chat_jobs.values())["orphans"]

    def _clean_assets(self, root, category, revision, period, start_date, end_date, asset_ids):
        self._check_jobs()
        generation = self.runtime.generation_jobs.values()
        agents = self.runtime.agent_chat_jobs.values()
        with self.history._lock:
            if category == "orphans":
                files = self._orphan_files(root)
                if _revision(root, files) != revision:
                    raise HTTPException(409, "孤儿资产列表已变化，请刷新后重新确认")
            else:
                assets = self._selectable_assets(root, category, period, start_date, end_date, generation, agents)
                if self._asset_revision(root, assets) != revision:
                    raise HTTPException(409, "资产列表已变化，请重新选择")
                selected = set(asset_ids)
                files = {path: info for path, (info, url, _) in assets.items() if url in selected}
                if len(files) != len(selected):
                    raise HTTPException(409, "部分资产已变化，请重新选择")
            return self._remove(root, files, invalidate=True)

    def _remove(self, root, files, *, invalidate=False):
        deleted_bytes = deleted_files = skipped_files = 0
        for path, before in files.items():
            self._check_root(root)
            try:
                parent = _directory(root, path.parent.relative_to(root).parts)
                current = _regular_entry(path) if parent is not None else None
                if current is None or not stat.S_ISREG(current.st_mode) or _signature(current) != _signature(before):
                    skipped_files += 1
                    continue
                path.unlink()
                deleted_bytes += current.st_size
                deleted_files += 1
                if invalidate:
                    self.thumbnails._invalidate(root, path)
            except OSError:
                skipped_files += 1
                logger.warning("清理文件失败: %s", path, exc_info=True)
        return {"deletedBytes": deleted_bytes, "deletedFiles": deleted_files, "skippedFiles": skipped_files}

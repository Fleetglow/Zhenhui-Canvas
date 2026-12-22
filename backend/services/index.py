import json
import logging
import re
import threading
from datetime import datetime

from fastapi import HTTPException
from migrations import ensure_legacy_index, migrate_project_assets, upgrade_project
from utils import atomic_write_text, quarantine_corrupt_file

from services.common import _project_id

logger = logging.getLogger(__name__)

class ProjectIndex:
    def __init__(self, config, runtime):
        self.config = config
        self.runtime = runtime
        self._preview_cache = {}
        self._preview_lock = threading.Lock()

    def project_preview(self, project_id):
        path = self._require_indexed_project(project_id) / "project.json"
        with self._preview_lock:
            if not path.exists():
                return {"nodeCount": 0, "images": []}
            stat = path.stat()
            version = (stat.st_mtime_ns, stat.st_size)
            cached = self._preview_cache.get(project_id)
            if cached and cached[0] == version:
                return cached[1]
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("项目数据不是 JSON 对象")
            nodes = payload.get("nodes", [])
            if not isinstance(nodes, list):
                raise ValueError("项目 nodes 不是数组")
            candidates = []

            def timestamp(value, fallback):
                try:
                    return float(value) if value else fallback
                except (TypeError, ValueError):
                    return fallback

            for position, node in enumerate(nodes, 1):
                if not isinstance(node, dict):
                    raise ValueError("项目节点不是 JSON 对象")
                data = node.get("data") or {}
                if data.get("image"):
                    candidates.append((timestamp(data.get("imageReceivedAt") or data.get("createdAt"), position), data["image"]))
                for offset, result in enumerate(data.get("results") or [], 1):
                    if result and result.get("url"):
                        candidates.append((timestamp(result.get("receivedAt") or (result.get("meta") or {}).get("createdAt"), position + offset / 100), result["url"]))
            images = list(dict.fromkeys(url for _, url in sorted(candidates, key=lambda item: item[0], reverse=True)))[:4]
            preview = {"nodeCount": len(nodes), "images": images}
            if len(self._preview_cache) >= 256:
                self._preview_cache.pop(next(iter(self._preview_cache)))
            self._preview_cache[project_id] = (version, preview)
            return preview

    def _mutate_index(self, mutator):
        """
        [§6.3] 事务式索引修改接口。
    
        在锁内执行"读→改→写"，避免并发修改导致丢更新。
    
        参数：
            mutator: 回调函数 (index: dict) -> dict，接收当前索引，返回修改后的索引。
                    若返回 None 则不写入（取消修改）。
    
        返回：
            修改后的索引（mutator 的返回值），若取消则返回原索引。
        """
        with self.runtime.index_lock:
            index = self._read_index()
            try:
                modified = mutator(index)
                if modified is not None:
                    self._write_index(modified)
                    return modified
                return index
            except Exception as error:
                logger.exception("索引修改失败: %s", error)
                raise


    def _project_path(self, project_id):
        if not re.fullmatch(r"[a-f0-9]{32}", project_id or ""):
            raise HTTPException(status_code=404, detail="画布不存在")
        return self.config.projects_dir / project_id


    def _project_in_index(self, project_id):
        return any(item.get("id") == project_id for item in self._read_index().get("projects", []))


    def _require_indexed_project(self, project_id):
        path = self._project_path(project_id)
        if not self._project_in_index(project_id):
            raise HTTPException(status_code=404, detail="画布不存在")
        return path


    def _default_index(self):
        workspace_id = _project_id()
        now = datetime.now().isoformat(timespec="seconds")
        workspace = {"id": workspace_id, "name": "默认项目", "projectIds": [], "order": 0, "createdAt": now, "pinned": True}
        index = {"version": 1, "activeProjectId": None, "defaultWorkspaceId": workspace_id,
                 "workspaces": [workspace], "projects": []}
        if not self.config.desktop or self.config.project_file.is_file():
            project_id = _project_id()
            workspace["projectIds"].append(project_id)
            index["activeProjectId"] = project_id
            index["projects"].append({"id": project_id, "workspaceId": workspace_id, "name": "未命名画布", "createdAt": now, "updatedAt": now})
        return index


    def _rebuild_index(self):
        """[P0-1] 隔离损坏的索引文件并重建一份可用的默认索引（尽力而为，失败也要能返回）。"""
        quarantine_corrupt_file(self.config.project_index_file)
        index = self._default_index()
        try:
            self._write_index(index)
        except OSError:
            logger.exception("[P0-1] 重建项目索引失败（数据目录可能只读）")
        return index


    def _read_index(self):
        # [P0-1] 读取链路全程兜底：projects.json 损坏时不再让所有 GET 直接 500
        # （/api/health 仍 200 会掩盖故障，用户只能手工删文件）。
        with self.runtime.index_lock:
            try:
                ensure_legacy_index(self.config.project_file, self.config.project_index_file, self._project_path, self._default_index, self._write_index)
            except OSError as error:
                logger.error("[P0-1] 项目索引初始化失败（数据目录可能不可写）: %s", error)
                return self._default_index()
            try:
                index = json.loads(self.config.project_index_file.read_text(encoding="utf-8"))
            except (OSError, ValueError) as error:
                logger.error("[P0-1] 项目索引无法解析，隔离原文件并重建: %s", error)
                return self._rebuild_index()
            # 结构不合法（非对象 / projects、workspaces 非数组）同样按损坏处理，
            # 否则后续 .append / 迭代会在各业务端点零散炸出 500。
            if (not isinstance(index, dict)
                    or not isinstance(index.get("projects", []), list)
                    or not isinstance(index.get("workspaces", []), list)):
                logger.error("[P0-1] 项目索引结构非法（%s），隔离原文件并重建", type(index).__name__)
                return self._rebuild_index()
            index = upgrade_project(index)  # [R5] 集中迁移入口（本期 MIGRATIONS 为空，恒等）
            migrate_project_assets(index, self.config.projects_dir, self._project_path, self.config.asset_dir, self.config.asset_types)
            changed = False
            workspaces = [item for item in index.get("workspaces", []) if isinstance(item, dict) and item.get("id")]
            if len(workspaces) != len(index.get("workspaces", [])):
                index["workspaces"] = workspaces  # [P0-1] 丢弃缺少 id 的脏工作空间项，避免后续 KeyError
                changed = True
            if not index.get("defaultWorkspaceId") and workspaces:
                index["defaultWorkspaceId"] = next((item["id"] for item in workspaces if item["name"] in ("默认工作空间", "默认项目")), workspaces[0]["id"])
                changed = True
            for order, workspace in enumerate(workspaces):
                if workspace["id"] == index.get("defaultWorkspaceId") and workspace.get("name") == "默认工作空间":
                    workspace["name"] = "默认项目"
                    changed = True
                if "order" not in workspace:
                    workspace["order"] = order
                    changed = True
                if workspace["id"] == index.get("defaultWorkspaceId") and workspace.get("pinned") is not True:
                    workspace["pinned"] = True
                    changed = True
            if changed: self._write_index(index)
            return index


    def _write_index(self, index):
        # [P0-4] 走统一原子写：tmp 名唯一，不再与其他写者共用 .tmp 互相踩踏。
        with self.runtime.index_lock:
            atomic_write_text(self.config.project_index_file, json.dumps(index, ensure_ascii=False, indent=2))

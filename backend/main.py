# FastAPI 后端服务

from fastapi import FastAPI, HTTPException, Request, UploadFile, File, Form
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from typing import Any, Dict, Optional, List, Union
from pathlib import Path
import asyncio
import base64
import binascii
import copy
import httpx
import ipaddress
import json
import logging
import math
import re
import shutil
import socket
import sys
import threading
import time
import uuid
import weakref
import uvicorn
import zipfile
from datetime import datetime
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler
from urllib.parse import unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from models import (
    MAX_REFERENCE_IMAGES,
    ImageGenerateRequest, TextGenerateRequest, TranslateOptimizeRequest,
    ImageToTextRequest, AgentChatRequest, AgentSettingsModel, ApiSettingsModel,
    PlatformValidationDraft, ProjectModel, ProjectLoadModel,
    ProjectCreateRequest, ProjectUpdateRequest, WorkspaceCreateRequest, WorkspaceUpdateRequest,
    GeneralSettingsModel, PromptTemplatesPayloadModel
)
# [R-29] 无状态的文件/媒体工具已从 main.py 迁入 utils（零行为变更，调用点不动）
from utils import (
    AppConfig, encrypt_api_key, decrypt_api_key, is_encrypted,
    upstream_error_message, raise_for_upstream, zip_member_path, mask_secrets, mask_payload,
    atomic_write_bytes, atomic_write_text, quarantine_corrupt_file,
    IMAGE_EXT_MIME, IMAGE_MIME_EXTENSIONS, asset_file_response, sniff_image_mime
)
from middleware.error_handler import (
    http_exception_handler, validation_error_handler, general_exception_handler
)
from api import generation, agent, asset
# [R-30 第一步] 上游适配层的无状态纯函数已迁入 upstream/adapt.py（零行为变更，
# 函数体原样搬迁）。这里按原名 import 回来，main 模块仍以同名暴露、调用点不动 ——
# 与 [R-29] 搬 utils/media.py 是同一手法。
# `MAX_ASSET_BYTES` 随 `normalize_image_url` 一起搬走了（常量跟着函数走）。
from upstream.adapt import (
    MAX_ASSET_BYTES, classify_upstream_model, convert_size_to_apimart,
    extract_chat_content, normalize_image_url,
    # 下划线开头但仍需对外暴露：tests/test_batch2_security_fixes.py 直呼 backend._ensure_key_decryptable
    _ensure_key_decryptable,
)
from migrations import (
    ensure_legacy_index, migrate_project_assets, migrate_prompt_template_assets,
    upgrade_project, upgrade_prompt_templates
)

# 初始化配置（替代全局变量）
# [P0-7] initialize_storage() 保证不抛异常：数据目录不可用时降级到临时目录并置 degraded，
# 应用必须能起来，UI 才有机会提示用户去重选目录。
config = AppConfig.load()
config.initialize_storage()

# 配置日志（写到配置目录，避免安装目录只读时启动失败）
log_file = config.app_config_dir / 'zhenhui-canvas.log'
log_handlers = [logging.StreamHandler(sys.stdout)]
_log_file_error = None
try:
    log_handlers.append(RotatingFileHandler(log_file, encoding='utf-8', maxBytes=2_000_000, backupCount=3))
except OSError as _error:
    # [P0-7] 配置目录不可写时，不能因为日志文件打不开就让应用在 import 期崩溃
    _log_file_error = _error
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    handlers=log_handlers,
)
# [R-2] httpx / httpcore 在 INFO 级别会原样打印请求 URL（`HTTP Request: GET <url> "200 OK"`），
# 而 mask_secrets 只作用于应用主动处理的字符串，覆盖不到第三方库日志 —— 用户若把 baseURL 写成
# https://user:pass@host，凭据会明文落进 zhenhui-canvas.log 与控制台。
# 这里给这两个 logger 挂一个脱敏过滤器，而不是直接压到 WARNING：桌面应用用户排错只能看日志，
# 「实际调用了哪个地址」是必要信息，保留它、只把凭据遮掉（实测日志形如
# `HTTP Request: GET http://***@127.0.0.1:52263/v1/models "200 OK"`）。
class _MaskingFilter(logging.Filter):
    @staticmethod
    def _mask(value):
        if value is None or isinstance(value, (int, float, bool)):
            return value
        if isinstance(value, str):
            return mask_secrets(value)
        # httpx 是把 URL 对象直接当 %s 参数传进来的，凭据藏在 str(value) 里，
        # 只判断 isinstance(str) 会漏掉（实测过：日志里仍是 http://alice:s3cr3tP@host）。
        # [R-15] 结构化载荷（dict/list）走 mask_payload：str() 是单引号形态，
        # 只有键值规则能命中；json.dumps 的双引号形态能同时命中 JSON 规则，嵌套更深。
        # limit 放到 4000：日志侧不该与响应侧的 1000 字符截断混用，否则 httpx 的长
        # 结构化日志会被截掉尾部的诊断信息。
        return mask_payload(value, limit=4000)

    def filter(self, record):
        record.msg = self._mask(record.msg)
        if isinstance(record.args, dict):
            record.args = {key: self._mask(value) for key, value in record.args.items()}
        elif record.args:
            record.args = tuple(self._mask(item) for item in record.args)
        return True


_third_party_masking = _MaskingFilter()
for _logger_name in ("httpx", "httpcore"):
    logging.getLogger(_logger_name).addFilter(_third_party_masking)
# [R-2 加固] logger 级 Filter 只对该 logger **直接 emit** 的记录生效：子 logger
# （如将来 httpx 改用 `httpx._client`）向上传播时会绕过父 logger 的 filter，只在父 handler
# 上执行。把同一个过滤器挂到每个 handler，则无论哪个 logger 产生、无论是否跨层级传播都覆盖。
# 顺带堵掉 `middleware/error_handler.py` 那条未过 mask_secrets 的「未处理异常」日志
# （其 error 里可能带 `url='https://user:pass@host'`）。
for _handler in log_handlers:
    _handler.addFilter(_third_party_masking)


# ==================== [§6.6] Formatter 层脱敏 ====================
# 背景：`_MaskingFilter` 只改 `record.msg` / `record.args`，**拿不到 traceback** ——
# `exc_info=True` 的异常回溯走 `record.exc_text` 独立路径（由 Formatter.formatException
# 在 format() 内部填充），Filter 阶段该字段还是 None。
#
# 为什么"不把异常文本放进 detail"不足以兜底：`traceback.format_exception` 会连
# `__context__` / `__cause__` 链一起打印，上游异常（如 h11 的
# `LocalProtocolError: Illegal header value b'Bearer sk-live-…\n'`）即使没被显式放进
# detail，也会作为 `__context__` 出现在回溯里。密钥含非法头字节（典型是复制粘贴带入的
# 换行）时即可触发，而 `_ensure_key_decryptable` 只拒 `enc:v1/v2` 前缀、**不拒换行**。
#
# 修法：在 Formatter 层包一层，对 `super().format(record)` 的**最终产物**再跑一次
# mask_secrets —— 此时 msg / args / exc_text 都已拼好，一次覆盖全部路径。
# `_MaskingFilter` 保留（它对结构化 args 的 dict/list 走 mask_payload，比字符串层更精确）。
#
# ⚠️ 已知副作用（有意取舍，记录备查）：整行脱敏会**截断 traceback 里的源码行**。实测
# `    headers={"Authorization": f"Bearer {api_key}"}` → `    headers={"Authorization": f"Bearer ***`
# （尾部 `{api_key}"}` 被规则整段吃掉，行结构被破坏）。这是「安全 > 可读」的取舍：
# 改动前 traceback 完全不脱敏（源码行完整但密钥明文），改动后源码行不完整但密钥被遮。
# 排障若需完整源码行，直接读源码文件即可（traceback 已给出 file:line）。
class _MaskingFormatter(logging.Formatter):
    """[§6.6] 在格式化输出层统一脱敏，覆盖 msg / args / exc_text（traceback）。"""

    def format(self, record):
        return mask_secrets(super().format(record))


_MASKING_LOG_FORMAT = '%(asctime)s - %(name)s - %(levelname)s - %(message)s'
_masking_formatter = _MaskingFormatter(_MASKING_LOG_FORMAT)
# 逐个 handler 显式 setFormatter，而不是依赖 basicConfig 的 format 参数。
# 原因（实测三场景）：basicConfig 只对**尚无 formatter** 的 handler 套用 format；
# handler 已有 formatter 时不被覆盖；而 root 已有 handler（如 pytest 环境）时整个
# basicConfig 是 no-op、传入的 handlers 根本不挂载。故显式 setFormatter 才可靠。
for _handler in log_handlers:
    _handler.setFormatter(_masking_formatter)


# ==================== [审查修正] uvicorn 自身 handler 的脱敏 ====================
# 上面的 setFormatter 只覆盖 log_handlers（root 的 StreamHandler / RotatingFileHandler）。
# 但 `uvicorn.run(...)` 默认会 `dictConfig(uvicorn.config.LOGGING_CONFIG)`，给 uvicorn 自己的
# logger 装上**独立的 handler 与 formatter**（实测结构）：
#   - `uvicorn`        → handlers=["default"], propagate=False
#   - `uvicorn.access` → handlers=["access"],  propagate=False
#   - `uvicorn.error`  → 无 handler, propagate=True → 落到 `uvicorn` 的 handler
# 三者都不经过 root 的 log_handlers，因此**不经过 _MaskingFormatter**。
#
# 后果（已端到端复现）：starlette 的 ServerErrorMiddleware 会把未处理异常重新抛出
# （其源码注释："We always continue to raise the exception. This allows servers to log
# the error"），uvicorn 捕获后以 `uvicorn.error` 打印完整 traceback —— 若上游异常文本
# 含密钥（如 httpx 的 `LocalProtocolError: Illegal header value b'Bearer sk-…\n'`），
# 会**明文打进控制台**。run.py:68 用 Popen 启动后端且未重定向 stdout/stderr，即继承用户终端。
#
# 修法：复用 uvicorn 默认 config，只替换两个 formatter 类为脱敏子类。
# dictConfig 的 "()" 键在值**已是 callable** 时直接使用、不做点分路径解析 ——
# 这点关键：main.py 以 `python backend/main.py` 直接运行时 `__name__ == "__main__"`，
# 依赖点分路径（`__main__.X`）并不可靠。
class _MaskingUvicornDefaultFormatter(uvicorn.logging.DefaultFormatter):
    """uvicorn 默认输出（含 uvicorn.error 的 traceback）的脱敏包装。"""

    def format(self, record):
        return mask_secrets(super().format(record))


class _MaskingUvicornAccessFormatter(uvicorn.logging.AccessFormatter):
    """uvicorn access 日志的脱敏包装（当前无密钥经 query string，属纵深防御）。"""

    def format(self, record):
        return mask_secrets(super().format(record))


def _build_uvicorn_log_config():
    """在 uvicorn 默认 LOGGING_CONFIG 基础上，把两个 formatter 换成脱敏版本。

    返回新 dict（deepcopy），不改动 uvicorn 的模块级常量。
    """
    log_config = copy.deepcopy(uvicorn.config.LOGGING_CONFIG)
    log_config["formatters"]["default"]["()"] = _MaskingUvicornDefaultFormatter
    log_config["formatters"]["access"]["()"] = _MaskingUvicornAccessFormatter
    return log_config


UVICORN_LOG_CONFIG = _build_uvicorn_log_config()

logger = logging.getLogger(__name__)
if _log_file_error is not None:
    logger.warning("[P0-7] 日志文件不可写（%s）：%s；日志仅输出到控制台", log_file, _log_file_error)

# 向后兼容：保留旧变量名，映射到配置
ROOT_DIR = config.root_dir
APP_CONFIG_DIR = config.app_config_dir
LOCATION_FILE = config.location_file
DEFAULT_DATA_DIR = config.default_data_dir
DATA_DIR = config.data_dir
PROJECT_FILE = config.project_file
SETTINGS_FILE = config.settings_file
ASSET_DIR = config.asset_dir
BACKUP_DIR = config.backup_dir
PROJECTS_DIR = config.projects_dir
PROJECT_INDEX_FILE = config.project_index_file
TEMPLATES_DIR = config.templates_dir
PROMPT_TEMPLATES_FILE = config.prompt_templates_file
TEMPLATE_ASSET_DIR = config.template_asset_dir
TRASH_DIR = config.trash_dir
ASSET_TYPES = config.asset_types

# [§6.2] tkinter 并发守卫：macOS/Linux 的 Tk 主循环不是线程安全的，
# 同时打开两个对话框会导致段错误或死锁。用异步锁串行化所有 tkinter 调用。
_tkinter_lock = asyncio.Lock()


def _paths_overlap(left: Path, right: Path) -> bool:
    left, right = left.resolve(), right.resolve()
    try:
        right.relative_to(left)
        return True
    except ValueError:
        # [R-38] relative_to 在「right 不在 left 之下」时抛 ValueError —— 这不是故障，
        # 而是判定的否定答案。吞掉它继续检查反向包含即可。
        pass
    try:
        left.relative_to(right)
        return True
    except ValueError:
        return False


def set_data_dir(path: Path, persist=True):
    """设置数据目录（使用配置类）"""
    config.set_data_dir(path, persist)
    # [P0-7] 用户显式指定了新目录，降级状态随之解除
    config.degraded = False
    config.degraded_reason = ""
    # 更新全局变量映射
    global DATA_DIR, PROJECT_FILE, SETTINGS_FILE, ASSET_DIR, BACKUP_DIR, PROJECTS_DIR, PROJECT_INDEX_FILE, TEMPLATES_DIR, PROMPT_TEMPLATES_FILE, TEMPLATE_ASSET_DIR, TRASH_DIR, ASSET_TYPES
    DATA_DIR = config.data_dir
    PROJECT_FILE = config.project_file
    SETTINGS_FILE = config.settings_file
    ASSET_DIR = config.asset_dir
    BACKUP_DIR = config.backup_dir
    PROJECTS_DIR = config.projects_dir
    PROJECT_INDEX_FILE = config.project_index_file
    TEMPLATES_DIR = config.templates_dir
    PROMPT_TEMPLATES_FILE = config.prompt_templates_file
    TEMPLATE_ASSET_DIR = config.template_asset_dir
    TRASH_DIR = config.trash_dir
    ASSET_TYPES = config.asset_types
    reindex_job_stores()


def _project_id():
    return uuid.uuid4().hex


def now_iso():
    return datetime.now().isoformat(timespec="seconds")


def parse_timestamp(value) -> float:
    """把任务时间字段容错解析为 epoch 秒；无法解析时返回 0。

    [R-09] 历史数据里的 completedAt 可能是 ISO 字符串（早期版本写入、跨版本迁移、
    或用户手工编辑过 image-tasks.json）。此前直接用 float() 解析，一条这样的记录就会
    抛 ValueError —— 而 GC 循环是裸 `while True`，一次异常即永久终止且不留日志，
    此后任务文件再也不会被清理、无限增长。
    """
    if isinstance(value, bool):
        return 0.0
    if isinstance(value, (int, float)):
        # inf / nan 必须是 0：`float("inf") < cutoff` 恒为假，该记录会永不过期；
        # `nan` 同样恒假。二者与「脏数据按 0 处理、尽快清掉」的意图相反。
        return float(value) if math.isfinite(value) else 0.0
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return 0.0
        try:
            number = float(text)  # "inf" / "nan" 在这里是合法输入，需显式过滤
            return number if math.isfinite(number) else 0.0
        except ValueError:
            # [R-38] 不是数字字面量，属预期分支：继续尝试下面的 ISO 解析
            pass
        # 只替换末尾的 Z：全局 replace 会改写串中其他 Z（含其他 Z 的串本就不是合法
        # ISO，会走下面的失败分支，因此这是可读性问题而非正确性问题）。
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            return datetime.fromisoformat(text).timestamp()
        except ValueError:
            logger.warning("[R-09] 无法解析的任务时间字段，按 0 处理: %r", text[:40])
            return 0.0
    logger.warning("[R-09] 任务时间字段类型无法识别，按 0 处理: %s", type(value).__name__)
    return 0.0


def job_expired(job: dict, cutoff: float) -> bool:
    """任务是否已过期、可从存储中清理。

    [R-09] 「缺失 completedAt」与「completedAt 无法解析」一律返回 False（**保留**）：
    旧实现在写入路径上用 `float(value.get("completedAt") or 0)`，脏记录会得到 0 并被
    **静默删除**；宁可留下一条脏记录，也不该悄悄丢掉用户的任务历史。
    真正已完成的旧任务（completedAt 可解析且早于 cutoff）仍照常清理。
    """
    if "completedAt" not in job:
        return False
    stamp = parse_timestamp(job.get("completedAt"))
    return 0 < stamp < cutoff


def _job_error_text(error) -> str:
    """任务错误信息统一脱敏后再落库。

    [R-15b] 这些字段会被写进 image-tasks.json 并保留 24h，异常原文可能内嵌
    `url='https://user:pass@host'`（httpx 的 ConnectError 就是这样），一旦落盘
    就是长期泄露面；响应侧也会把它回给前端。
    """
    detail = error.detail if isinstance(error, HTTPException) else error
    if not isinstance(detail, str):
        # dict/list 的 str() 是单引号形态，命中不了 JSON 形态规则（嵌套值会漏脱敏），
        # 走 mask_payload 复用 R-15 的统一入口。
        return mask_payload(detail, limit=1000)
    # 上限与日志侧对齐：该字段会落盘 24h 并原样回给前端，不能是任意长度的上游正文
    return mask_secrets(detail)[:1000]


# ==================== [P0-4] 统一原子写 + 损坏文件隔离 ====================
# 索引的「读→改→写」都在事件循环线程内同步完成（中间没有 await），因此进程内不会
# 交错；真正会互相踩踏的是多进程/多线程共用固定 .tmp 名。这里用 pid+uuid 唯一化
# 临时文件名，写入前不再有共享路径可被覆盖。
#
# 为什么用 threading.RLock 而不是 asyncio.Lock：_read_index/_write_index 是同步函数，
# 且全部调用点的 read→modify→write 之间没有 await，asyncio.Lock 无法在同步代码里
# acquire；要硬套需把 12+ 个端点改成 async，风险大于收益。
# [§6.3] 引入事务式 _mutate_index 接口，调用方传回调，在锁内"读→改→写"一气呵成。
# 即使将来在回调里加入 await，也不会引入丢更新（锁会一直持有到写完成）。
_INDEX_LOCK = threading.RLock()


def _mutate_index(mutator):
    """
    [§6.3] 事务式索引修改接口。
    
    在锁内执行"读→改→写"，避免并发修改导致丢更新。
    
    参数：
        mutator: 回调函数 (index: dict) -> dict，接收当前索引，返回修改后的索引。
                若返回 None 则不写入（取消修改）。
    
    返回：
        修改后的索引（mutator 的返回值），若取消则返回原索引。
    """
    with _INDEX_LOCK:
        index = _read_index()
        try:
            modified = mutator(index)
            if modified is not None:
                _write_index(modified)
                return modified
            return index
        except Exception as error:
            logger.exception("索引修改失败: %s", error)
            raise


def _project_path(project_id):
    if not re.fullmatch(r"[a-f0-9]{32}", project_id or ""):
        raise HTTPException(status_code=404, detail="项目不存在")
    return PROJECTS_DIR / project_id


def _project_in_index(project_id):
    return any(item.get("id") == project_id for item in _read_index().get("projects", []))


def _require_indexed_project(project_id):
    path = _project_path(project_id)
    if not _project_in_index(project_id):
        raise HTTPException(status_code=404, detail="项目不存在")
    return path


def _default_index():
    workspace_id = _project_id()
    project_id = _project_id()
    now = datetime.now().isoformat(timespec="seconds")
    return {"version": 1, "activeProjectId": project_id, "defaultWorkspaceId": workspace_id,
            "workspaces": [{"id": workspace_id, "name": "默认工作空间", "projectIds": [project_id], "order": 0, "createdAt": now, "pinned": True}],
            "projects": [{"id": project_id, "workspaceId": workspace_id, "name": "未命名项目", "createdAt": now, "updatedAt": now}]}


def _rebuild_index():
    """[P0-1] 隔离损坏的索引文件并重建一份可用的默认索引（尽力而为，失败也要能返回）。"""
    quarantine_corrupt_file(PROJECT_INDEX_FILE)
    index = _default_index()
    try:
        _write_index(index)
    except OSError:
        logger.exception("[P0-1] 重建项目索引失败（数据目录可能只读）")
    return index


def _read_index():
    # [P0-1] 读取链路全程兜底：projects.json 损坏时不再让所有 GET 直接 500
    # （/api/health 仍 200 会掩盖故障，用户只能手工删文件）。
    with _INDEX_LOCK:
        try:
            ensure_legacy_index(PROJECT_FILE, PROJECT_INDEX_FILE, _project_path, _default_index, _write_index)
        except OSError as error:
            logger.error("[P0-1] 项目索引初始化失败（数据目录可能不可写）: %s", error)
            return _default_index()
        try:
            index = json.loads(PROJECT_INDEX_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            logger.error("[P0-1] 项目索引无法解析，隔离原文件并重建: %s", error)
            return _rebuild_index()
        # 结构不合法（非对象 / projects、workspaces 非数组）同样按损坏处理，
        # 否则后续 .append / 迭代会在各业务端点零散炸出 500。
        if (not isinstance(index, dict)
                or not isinstance(index.get("projects", []), list)
                or not isinstance(index.get("workspaces", []), list)):
            logger.error("[P0-1] 项目索引结构非法（%s），隔离原文件并重建", type(index).__name__)
            return _rebuild_index()
        index = upgrade_project(index)  # [R5] 集中迁移入口（本期 MIGRATIONS 为空，恒等）
        migrate_project_assets(index, PROJECTS_DIR, _project_path, ASSET_DIR, ASSET_TYPES)
        changed = False
        workspaces = [item for item in index.get("workspaces", []) if isinstance(item, dict) and item.get("id")]
        if len(workspaces) != len(index.get("workspaces", [])):
            index["workspaces"] = workspaces  # [P0-1] 丢弃缺少 id 的脏工作空间项，避免后续 KeyError
            changed = True
        if not index.get("defaultWorkspaceId") and workspaces:
            index["defaultWorkspaceId"] = next((item["id"] for item in workspaces if item["name"] == "默认工作空间"), workspaces[0]["id"])
            changed = True
        for order, workspace in enumerate(workspaces):
            if "order" not in workspace:
                workspace["order"] = order
                changed = True
            if workspace["id"] == index.get("defaultWorkspaceId") and workspace.get("pinned") is not True:
                workspace["pinned"] = True
                changed = True
        if changed: _write_index(index)
        return index


def _write_index(index):
    # [P0-4] 走统一原子写：tmp 名唯一，不再与其他写者共用 .tmp 互相踩踏。
    with _INDEX_LOCK:
        atomic_write_text(PROJECT_INDEX_FILE, json.dumps(index, ensure_ascii=False, indent=2))


# 跨浏览器实时同步：保存项目时向所有已连接客户端推送快照
PROJECT_SUBSCRIBERS: set = set()
GENERAL_SETTINGS_SUBSCRIBERS: set = set()

# [R-27] project_id -> set(queue) 索引。
#
# 原 broadcast_project 在每次保存时遍历**全部**订阅者再按 project_id 过滤，
# 成本随「所有项目的订阅者总数」线性增长；多项目/多标签页同时打开时，每保存一次
# 都要扫一遍与自己无关的队列。索引让广播只触达目标项目的订阅者。
PROJECT_SUBSCRIBER_INDEX: Dict[str, set] = {}


def _index_project_subscriber(queue) -> None:
    PROJECT_SUBSCRIBER_INDEX.setdefault(getattr(queue, "project_id", "") or "", set()).add(queue)


def _unindex_project_subscriber(queue) -> None:
    owned = PROJECT_SUBSCRIBER_INDEX.get(getattr(queue, "project_id", "") or "")
    if owned is None:
        return
    owned.discard(queue)
    if not owned:
        PROJECT_SUBSCRIBER_INDEX.pop(getattr(queue, "project_id", "") or "", None)

# [R33] SSE 队列上限：防止慢消费者导致内存只增不减
SSE_QUEUE_MAXSIZE = 32
# [P0-5] SSE 空闲超时：定期唤醒生成器以检测断连并执行 finally 清理，避免任务/队列泄漏
SSE_IDLE_TIMEOUT = 15

# [F-08] SSE 订阅数上限。
#
# 此前订阅集合没有上限：每打开一个页面就是一条长连接 + 一个队列，客户端反复重连
# （刷新、脚本并发连）能把集合撑到任意大 —— 广播要遍历所有订阅者，内存也随连接数增长。
# 本机单用户场景下正常只会是个位数，32 / 8 留了充足余量，不会误伤多标签页。
SSE_MAX_SUBSCRIBERS = 32
# 每个 clientId 的上限。留 12 条余量而不是 8：连接断开后要等 SSE_IDLE_TIMEOUT（15s）
# 心跳超时才会从集合里 discard，浏览器刷新/多标签页切换时旧连接会短时间占位，
# 余量太小会让用户「刷新一下就连不上」。本机单用户场景下多几条队列的资源开销可忽略。
SSE_MAX_SUBSCRIBERS_PER_CLIENT = 12


def _enforce_sse_limit(subscribers, client_id: str) -> None:
    """[F-08] 订阅超限直接 429，而不是让集合无限增长。

    只统计**当前集合**：连接断开时 finally 会 discard，所以这里看到的都是活跃连接。
    未带 clientId 的订阅无法归属到具体页面，只受全局上限约束。

    **这是资源护栏，不是安全边界 / 访问控制。** clientId 来自查询参数、由客户端自报，
    可以随意伪造，也可以置空（置空后就只受全局上限约束）。因此「伪造/更换 clientId
    绕过每客户端上限」在设计上是**已知且可接受**的 —— 本函数要防的是失控重连把连接
    数与队列撑到无限大（内存泄漏、广播变慢），不是防恶意访问者。若将来把服务暴露到
    局域网或多用户环境，必须改按不可伪造的标识（来源 IP、鉴权后的用户 ID）计数。

    **原子性前提（改动前必读）**：调用方在本函数返回与 `SUBSCRIBERS.add(queue)` 之间
    **不得插入任何 await 或会让出事件循环的代码**。当前是 asyncio 单线程协作式调度，
    两者之间没有挂起点，所以「检查—添加」是原子的；一旦中间出现 await，两个协程就会
    同时通过检查从而突破上限。
    该前提**仅成立于单进程单 worker 部署**：多 worker 时每个进程各持一套订阅集合，
    上限形同虚设（N 个 worker 实际可到 N×上限），要真正生效必须把计数挪到进程外
    （Redis 等共享存储）并用原子自增。

    429 带 `Retry-After`：超限是「稍后重试就能成功」的临时状态（旧连接超时后会让出
    名额），给客户端一个明确退避窗口，避免它自己乱猜间隔、把重试打得更密。
    """
    if len(subscribers) >= SSE_MAX_SUBSCRIBERS:
        logger.warning("[F-08] SSE 订阅数达到全局上限 %d，拒绝新连接（clientId=%s）", SSE_MAX_SUBSCRIBERS, client_id or "-")
        raise HTTPException(status_code=429, detail="实时连接数已达上限，请关闭一些页面后重试", headers={"Retry-After": "5"})
    if not client_id:
        return
    same_client = sum(1 for queue in subscribers if getattr(queue, "client_id", None) == client_id)
    if same_client >= SSE_MAX_SUBSCRIBERS_PER_CLIENT:
        # 这条 warning 是「用户反馈同步断了」时唯一的现场线索：旧连接要等心跳超时才
        # 释放名额，没有日志就只能靠猜。
        logger.warning(
            "[F-08] 同一 clientId 的 SSE 连接达到上限 %d，拒绝新连接（clientId=%s，当前订阅总数=%d）",
            SSE_MAX_SUBSCRIBERS_PER_CLIENT, client_id, len(subscribers),
        )
        raise HTTPException(status_code=429, detail="当前页面的实时连接数已达上限，请刷新页面", headers={"Retry-After": "5"})


# [R33] 背压统计：队列满时丢弃「中间态」是设计内语义，但必须可观测 ——
# 否则「某个客户端一直停在旧状态」这种问题无从排查。计数的是**真实发生的丢弃**，
# 即每次为了腾位置而取走的旧快照数（而不是一条不可达的「放不进去」分支）。
# 语义：进程级、单调递增、永不重置。多进程部署时 /api/health 只反映应答那次请求的
# 进程，所以它只能用来判断「有没有在丢」以及量级趋势，不能当全局速率使用。
SSE_DROPPED_SNAPSHOTS = 0


def push_latest(queue, serialized: str):
    """[R33] 有界 SSE 队列背压：满时丢最旧、保最新。

    两条流同步的都是「最新状态快照」（设置 / 项目），慢消费者堆积的中间态无重放
    价值，丢中间态保最新态是正确语义；用 put_nowait 不阻塞生产端，避免单个慢
    客户端拖住整个广播循环。

    不变量（对调用方，不只是对本函数）：queue 必须是 asyncio.Queue，且只被**同一个
    事件循环**访问，除本函数外没有人对它调用 await put()/join()。在这条前提下本函数
    （同步、内部无 await）取走一个旧值后队列长度必然 -1，紧随其后的 put_nowait 不可能
    再失败，所以「最新态必达」由这三行保证，无需循环重试 —— 那个分支永不可达。
    若将来引入多线程生产者或 await 版 put()，这条不变量即被打破，需连带改这里。
    """
    global SSE_DROPPED_SNAPSHOTS
    try:
        queue.put_nowait(serialized)
        return
    except asyncio.QueueFull:
        # [R-38] 队列满是有界队列的预期状态，落到下面的「丢最旧、保最新」逻辑
        pass
    try:
        queue.get_nowait()
        SSE_DROPPED_SNAPSHOTS += 1
    except asyncio.QueueEmpty:
        # [R-38] 正要丢弃就被消费者取走了，正好腾出位置，直接重试写入即可
        pass
    try:
        queue.put_nowait(serialized)
    except asyncio.QueueFull:  # pragma: no cover - 单事件循环下不可达，保留为防御性兜底
        logger.warning("[SSE] 丢弃旧值后仍无法写入，本次快照被丢弃")


async def broadcast_general_settings(settings, exclude: str | None = None):
    serialized = json.dumps(settings, ensure_ascii=False, separators=(",", ":"))
    dead = []
    for queue in list(GENERAL_SETTINGS_SUBSCRIBERS):
        if getattr(queue, "client_id", None) == exclude:
            continue
        try:
            push_latest(queue, serialized)
        except Exception:
            dead.append(queue)
    for queue in dead:
        GENERAL_SETTINGS_SUBSCRIBERS.discard(queue)


async def broadcast_project(serialized: str, exclude: str | None = None, project_id: str | None = None):
    """[R-27] 指定 project_id 时只遍历该项目的订阅者（O(目标订阅者) 而非 O(全部)）。

    未指定 project_id 时退化为全量广播（语义与原来一致），保证既有调用方行为不变。

    索引命中为空时回退到全量扫描：索引化把「漏登记订阅者」从旧实现的天然容错
    （遍历全集再过滤）变成了静默收不到消息。回退只在异常/未登记路径产生成本
    （目标项目确实无人订阅时也只是扫一遍很小的全局集合），换来的是不会静默丢广播。
    """
    if project_id:
        targets = list(PROJECT_SUBSCRIBER_INDEX.get(project_id) or PROJECT_SUBSCRIBERS)
    else:
        targets = list(PROJECT_SUBSCRIBERS)
    dead = []
    for queue in targets:
        # 走索引快路径时 project_id 必然相等，该判断只对上面的回退路径生效。
        if getattr(queue, "client_id", None) == exclude or (project_id and getattr(queue, "project_id", project_id) != project_id):
            continue
        try:
            push_latest(queue, serialized)
        except Exception:
            dead.append(queue)
    for queue in dead:
        PROJECT_SUBSCRIBERS.discard(queue)
        _unindex_project_subscriber(queue)


MAX_ASSET_MB = MAX_ASSET_BYTES // (1024 * 1024)
PROBE_TIMEOUT = 15.0
MAX_IMPORT_BYTES = 2 * 1024 * 1024 * 1024
MAX_IMPORT_RATIO = 100
# [R-11] 0 字节成员不消耗字节预算，海量成员能在磁盘上刷出无数空文件（inode / 目录遍历）
MAX_IMPORT_MEMBERS = 2000
# [R-11] manifest / settings / projects.json 这类元数据本不该有 MB 级体积，单独设更紧的上限
MAX_IMPORT_META_BYTES = 16 * 1024 * 1024
MAX_RUNNING_JOBS = 8
MULTI_IMAGE_OUTPUT_INSTRUCTION = "多图默认输出格式（仅在用户没有指定冲突格式时生效）：按图片顺序分别描述，每张图片单独输出一段，段落之间空一行；不要合并成一段，不要输出共同总结，不加标题、编号或解释。如果用户提示词明确要求其他输出格式，优先遵循用户提示词。"
GENERATION_TIMEOUT = 1800
# [R-37] 两类任务原先共用 GENERATION_JOB_TTL，但图片生成与 Agent 对话的生命周期
# 约束并不相同（前者要等异步任务回执，后者只是对话记录）。先拆成两个常量（值暂同），
# 让后续可以各自调整，而不用先去分辨哪些调用点属于哪一类。
GENERATION_JOB_TTL = 24 * 60 * 60
AGENT_CHAT_JOB_TTL = 24 * 60 * 60
POLL_INTERVAL = 5
INITIAL_POLL_DELAY = 10
# [R-15b] 轮询期间允许的**连续**网络错误次数：一次抖动不该让整个生成任务立刻 502
POLL_MAX_ERRORS = 3


async def read_upload_limited(file: UploadFile, limit: int = MAX_ASSET_BYTES) -> bytes:
    chunks = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise HTTPException(status_code=400, detail=f"图片为空或超过 {MAX_ASSET_MB}MB")
        chunks.append(chunk)
    content = b"".join(chunks)
    if not content:
        raise HTTPException(status_code=400, detail=f"图片为空或超过 {MAX_ASSET_MB}MB")
    return content


# ==================== [P0-9 / F-03] 出站目标校验 ====================
# 拦截指向云元数据 / 私网 / 链路本地的出站请求（SSRF）。
#
# 【显式放行回环：127.0.0.0/8、::1 —— 这是刻意的已知取舍，不是漏拦】
# 1) 产品能力：用户把 baseURL 指向本机模型服务（Ollama / LM Studio / 本地网关）是
#    正当且常见的用法，拦回环等于砍掉该能力；
# 2) 残余风险极低：跨站入口已由 P0-2 的 Origin/Sec-Fetch-Site 拦截封死，上游响应正文
#    回带已删除（见 raise_for_upstream），且本机进程本就无需借 SSRF 访问回环；
# 3) 真正敏感的目标是云元数据 169.254.169.254 与 RFC1918 内网段，这些仍然全部拦截。
# 若将来要收紧，请连同「本地模型服务」这一使用场景一起评估，不要只改这个列表。
_BLOCKED_OUTBOUND_NETWORKS = (
    ipaddress.ip_network("169.254.0.0/16"),   # 链路本地，含云元数据 169.254.169.254
    ipaddress.ip_network("10.0.0.0/8"),       # RFC1918
    ipaddress.ip_network("172.16.0.0/12"),    # RFC1918
    ipaddress.ip_network("192.168.0.0/16"),   # RFC1918
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),    # CGNAT
    ipaddress.ip_network("fe80::/10"),        # IPv6 链路本地
    ipaddress.ip_network("fc00::/7"),         # IPv6 唯一本地
)
_BLOCKED_OUTBOUND_SUFFIXES = (".local", ".internal", ".localhost")


def _blocked_outbound_ip(value: str) -> bool:
    """
    [§6.4] 判断 IP 地址是否在出站黑名单中。
    
    处理 IPv4-mapped IPv6（::ffff:192.168.1.1）：归一化为 IPv4 后再判断，
    避免伪装绕过（例如用 ::ffff:169.254.169.254 访问云元数据）。
    """
    try:
        address = ipaddress.ip_address(value)
        # [§6.4] IPv4-mapped IPv6 归一化：::ffff:192.168.1.1 -> 192.168.1.1
        # [审查修正] ipv4_mapped 属性只存在于 IPv6Address，IPv4Address 没有此属性
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
    except ValueError:
        return False
    return any(address in network for network in _BLOCKED_OUTBOUND_NETWORKS)


async def validate_outbound_url(url: str) -> None:
    """
    [P0-9] 出站前校验目标地址；对域名做一次 DNS 解析并复检解析出的 IP。
    
    [§6.4] 注意：这只能防止**钩子调用时**解析到内网 IP 的情况，无法完全防御 DNS rebinding
    （攻击者可在钩子解析后、httpx 实际建连前修改 DNS 记录指向内网）。完全闭合需要在 socket
    层拦截实际连接的 IP（需自定义 httpx transport）。当前实现已覆盖常见误用场景。
    
    用 loop.getaddrinfo 而非 socket.getaddrinfo：httpx 的请求钩子在事件循环里被 await，
    同步解析会阻塞整个事件循环。
    """
    parsed = urlparse(url)
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return
    if host.endswith(_BLOCKED_OUTBOUND_SUFFIXES):
        raise HTTPException(status_code=400, detail="不允许访问内网或本地域名地址")
    if _blocked_outbound_ip(host):
        raise HTTPException(status_code=400, detail="不允许访问内网或元数据地址")
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except (OSError, ValueError):
        return  # 解析失败交给 httpx 自己报连接错误，避免把 DNS 故障伪装成策略拦截
    for info in infos:
        if _blocked_outbound_ip(info[4][0]):
            logger.warning("[P0-9] 出站目标解析到内网地址，已拦截: %s -> %s", host, info[4][0])
            raise HTTPException(status_code=400, detail="不允许访问内网或元数据地址")


async def _outbound_request_hook(request: httpx.Request) -> None:
    """挂在 AsyncClient 的 request 事件上，覆盖所有出站请求（含 api/* 模块）。

    注意：httpx 的 AsyncClient 会 `await hook(request)`，钩子必须是协程。
    """
    await validate_outbound_url(str(request.url))


@asynccontextmanager
async def lifespan(_app):
    logger.info("甄绘画布后端启动")
    logger.info(f"数据目录: {DATA_DIR}")
    gc_task = None
    _app.state.http_client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0),
        limits=httpx.Limits(max_connections=100, max_keepalive_connections=20),
        # [P0-9] 不跟随重定向（默认即 False，这里显式声明，防止未来被误改）；
        # 并对每个出站请求复检目标地址。
        follow_redirects=False,
        event_hooks={"request": [_outbound_request_hook]},
    )
    _app.state.generation_jobs = generation_jobs
    _app.state.generation_tasks = generation_tasks
    _app.state.generation_job_cancels = generation_job_cancels
    _app.state.load_generation_job = generation_store.load
    _app.state.ensure_job_slot = ensure_job_slot
    _app.state.running_job_count = running_job_count
    _app.state.persist_generation_job = persist_generation_job
    _app.state.run_generation_job = run_generation_job
    _app.state.public_generation_job = generation_store.public
    _app.state.generate_image_result = generate_image_result
    _app.state.agent_chat_jobs = agent_chat_jobs
    _app.state.agent_chat_job_cancels = agent_chat_job_cancels
    _app.state.agent_chat_tasks = agent_chat_tasks
    _app.state.load_agent_chat_job = agent_chat_store.load
    _app.state.persist_agent_chat_job = persist_agent_chat_job
    _app.state.run_agent_chat_job = run_agent_chat_job
    _app.state.public_agent_chat_job = agent_chat_store.public
    _app.state.asset_path = asset_path
    _app.state.atomic_write_bytes = atomic_write_bytes  # [P0-4] 供 api/asset.py 复用统一原子写
    _app.state.read_upload_limited = read_upload_limited
    _app.state.sniff_image_mime = sniff_image_mime
    # 注：image_media_type 不再经 app.state 暴露 —— api/asset.py 已统一改走 asset_file_response，
    # 留着它只会是一个没人用的死接口。
    _app.state.asset_file_response = asset_file_response
    _app.state.ASSET_TYPES = ASSET_TYPES
    _app.state.IMAGE_MIME_EXTENSIONS = IMAGE_MIME_EXTENSIONS
    _app.state._read_index = _read_index
    _app.state._write_index = _write_index
    _app.state._require_indexed_project = _require_indexed_project
    _app.state.request_agent_with_fallback = request_agent_with_fallback
    try:
        await restore_generation_jobs()
        await restore_agent_chat_jobs()
        reindex_job_stores()
        gc_task = asyncio.create_task(_job_gc_loop())
        yield
    finally:
        if gc_task:
            gc_task.cancel()
        running = [task for task in generation_tasks.values() if task and not task.done()]
        running += [task for task in agent_chat_tasks.values() if task and not task.done()]
        for task in running:
            task.cancel()
        await asyncio.gather(*(item for item in (gc_task, *running) if item), return_exceptions=True)
        client = getattr(_app.state, "http_client", None)
        if client:
            await client.aclose()
        logger.info("甄绘画布后端关闭")


app = FastAPI(title="ZhenHui Canvas API", version="0.1.0", lifespan=lifespan)

app.include_router(generation.router)
app.include_router(agent.router)
app.include_router(asset.router)

generation_jobs: Dict[str, Dict[str, Any]] = {}
generation_tasks: Dict[str, asyncio.Task] = {}
# [independent-review-High] 取消预约表：用户在前端任务「受理前」（POST 还在途中）就点了停止，
# 此时 DELETE 会拿到 404；把这次取消意图按 jobId 记到这里，等 `create_job` 建任务时若发现
# 已有预约就立即标记取消、不启动执行器，从而闭合「停止语义不完整」的竞态窗口。
# 键是 jobId，值是预约时间戳。jobId 由前端 `uid()` 生成、全局唯一，所以一条孤立预约只会影响
# 那个精确 jobId（若它后来真的被创建），不会误伤其他任务；被 create_job 消费后即从这里弹出。
generation_job_cancels: Dict[str, float] = {}
agent_chat_jobs: Dict[str, Dict[str, Any]] = {}
agent_chat_tasks: Dict[str, asyncio.Task] = {}
# 见 `generation_job_cancels` 说明（Agent 对话侧同构）。
agent_chat_job_cancels: Dict[str, float] = {}

# job_id -> project_id 反向索引：按 job_id 查询时直接定位项目，避免遍历所有项目的任务文件
agent_chat_job_projects: Dict[str, str] = {}
generation_job_projects: Dict[str, str] = {}

# [R-17] project_id -> set(job_id) 正向索引。
#
# 原实现在每次写入后为了「剔除本项目已消失的 job」，会遍历**全局** job_id -> project_id
# 索引（含所有项目的历史 job），使单 job 持久化成本随历史总量线性增长 —— 批量 4 图
# 顺序完成时即 O(N²)。有了正向索引，差集只在本项目的 job 子集上做，成本与历史总量解耦。
GENERATION_JOB_INDEX: Dict[str, set] = {}
AGENT_CHAT_JOB_INDEX: Dict[str, set] = {}


def _sync_job_index(job_to_project: Dict[str, str], project_to_jobs: Dict[str, set], project_id: str, jobs) -> None:
    """把 job 归属同步进反向（job -> project）与正向（project -> jobs）索引，只处理本项目子集。

    形参按实际语义命名：`job_to_project` 是反向索引（`load_persisted_job` 靠它按 job_id 定位
    项目文件），`project_to_jobs` 是正向索引（差集只在本项目子集上做）。此前两者名字与语义相反，
    极易读反。
    """
    wanted = set(jobs)
    for job_id in wanted:
        owner = job_to_project.get(job_id)
        if owner is not None and owner != project_id:
            # 归属冲突（导入/迁移造成同名 job_id）时以本次写入为准，但必须留痕，
            # 否则另一个项目的索引会被静默改掉、之后查不到。
            logger.warning("[R-17] job 归属冲突 job=%s %s -> %s", job_id, owner, project_id)
        job_to_project[job_id] = project_id
    owned = project_to_jobs.setdefault(project_id, set())
    owned |= wanted
    for stale in owned - wanted:
        # 只删「确实属于本项目」的条目：若该 job 已被迁到别的项目，
        # 无脑 pop 会把另一个项目的索引一并抹掉。
        if job_to_project.get(stale) == project_id:
            job_to_project.pop(stale, None)
    owned &= wanted
    if not owned:
        project_to_jobs.pop(project_id, None)


# [R-16] 任务存储的项目级写锁。
#
# 写盘改成 `await asyncio.to_thread(...)` 后，「读盘 -> 合并内存 -> 写盘 -> 同步索引」中间多了
# 一个 await 点，原本靠同步执行隐式获得的原子性消失：同项目并发 persist 会各自基于陈旧快照
# 写出，后落地的那次把先落地的 job 整体覆盖（批量出图时同项目必然并发）。
# 这里按 project_id 串行化整段临界区；锁本身不阻塞事件循环（临界区里只有 to_thread 的 await）。
#
# 为什么按事件循环分组：`asyncio.Lock` 首次使用即绑定当时的事件循环，跨循环复用会抛
# `RuntimeError: ... is bound to a different event loop`。测试用 `asyncio.run()` 每次新建循环，
# 单例字典会直接炸；WeakKeyDictionary 让锁随循环回收，同时避免按 project_id 无界增长。
_JOB_STORE_LOCKS: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, Dict[str, asyncio.Lock]]" = weakref.WeakKeyDictionary()


def _job_store_lock(project_id: str) -> asyncio.Lock:
    loop = asyncio.get_running_loop()
    per_loop = _JOB_STORE_LOCKS.get(loop)
    if per_loop is None:
        per_loop = {}
        _JOB_STORE_LOCKS[loop] = per_loop
    return per_loop.setdefault(project_id, asyncio.Lock())


def _snapshot_job(job: dict) -> dict:
    """提交线程池前做一层隔离：复制顶层与可变容器。

    写盘线程消费的是内存里的 job 对象，若不复制，`json.dumps` 期间事件循环仍可 append
    `images` / 改写 `upstreamTasks`，落盘内容就变成「不确定的混合快照」。
    """
    copy_of_job = dict(job)
    if isinstance(copy_of_job.get("images"), list):
        copy_of_job["images"] = [dict(item) if isinstance(item, dict) else item for item in copy_of_job["images"]]
    if isinstance(copy_of_job.get("upstreamTasks"), dict):
        copy_of_job["upstreamTasks"] = dict(copy_of_job["upstreamTasks"])
    return copy_of_job


class BodyTooLargeError(Exception):
    pass


def _error_body(message: str) -> dict:
    """统一错误响应体：error 与 detail 同值，兼容新旧前端（见 middleware/error_handler.py）。

    本模块的 RequestSizeLimitMiddleware 位于 CORS 中间件**外层**，无法复用
    exception_handler 注册表，故直接构造响应体，但必须遵守同一双键契约。
    """
    return {"error": message, "detail": message}


class RequestSizeLimitMiddleware:
    MAX_BODY = 100 * 1024 * 1024
    # 按路径覆盖上限：存储导入需接收完整备份包，与 MAX_IMPORT_BYTES 保持一致，不受默认上限约束
    PATH_LIMITS = {"/api/storage/import": MAX_IMPORT_BYTES}

    def __init__(self, app):
        self.app = app

    @staticmethod
    def _size_label(limit: int) -> str:
        if limit >= 1024 ** 3:
            return f"{limit // (1024 ** 3)}GB"
        return f"{limit // (1024 ** 2)}MB"

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        limit = self.PATH_LIMITS.get(scope.get("path", ""), self.MAX_BODY)
        too_large = f"请求体过大，最大允许 {self._size_label(limit)}"
        headers = dict(scope["headers"])
        raw = headers.get(b"content-length")
        if raw is not None:
            try:
                size = int(raw)
            except ValueError:
                await JSONResponse(status_code=400, content=_error_body("无效的 Content-Length"))(scope, receive, send)
                return
            if size > limit:
                await JSONResponse(status_code=413, content=_error_body(too_large))(scope, receive, send)
                return
        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body") or b"")
                if received > limit:
                    raise BodyTooLargeError()
            return message

        started = False

        async def tracked_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracked_send)
        except BodyTooLargeError:
            if not started:
                await JSONResponse(status_code=413, content=_error_body(too_large))(scope, receive, send)
            else:
                # [§6.1] 响应已开始，无法再发 413；记录日志并抛异常让 ASGI 服务器关闭连接
                # [审查修正] 确认 uvicorn/hypercorn 在捕获 RuntimeError 后会自动关闭连接（已验证行为一致）
                logger.warning("Request body exceeded limit after response started, connection will be closed")
                raise RuntimeError("Request body exceeded limit after response started") from None

# ==================== [R-14] 统一安全响应头 ====================
# 背景：此前所有响应都缺少 X-Content-Type-Options / X-Frame-Options / Referrer-Policy /
# Content-Security-Policy，浏览器默认行为可能带来 MIME 嗅探执行、点击劫持、来源泄露等风险。
#
# 设计要点：
#   - 注册在**所有 add_middleware 之后**（Starlette 后注册者位于更外层），这样连跨站拦截（403）、
#     请求体超限（413）、Host 校验失败（400）等错误响应也带安全头，而不是只给正常 2xx 打补丁；
#     CORS 仍在其外侧（它是最先注册的），该层级不影响本中间件的目标。
#   - X-Content-Type-Options: nosniff —— 配合资源端点统一 octet-stream + attachment，防被动执行；
#   - Referrer-Policy: no-referrer —— 不在向上游/外部图片发起的请求里泄露来源页 URL；
#   - X-Frame-Options: DENY + CSP frame-ancestors 'none' —— 禁止被 iframe 嵌套（点击劫持）；
#     frame-ancestors 在支持 CSP 的浏览器里优先于 X-Frame-Options，两者互补兜底；
#   - Content-Security-Policy 先以 **report-only** 灰度：本应用由 Vite 注入内联样式、内联 SVG
#     与 PixiJS 画布，严格 CSP 会破坏渲染。report-only 只收集违例、不阻断，待确认无误再切 enforce。
#     灰度期间若控制台出现 CSP 违例，应据此收窄白名单，而非直接回退到 unsafe-* 大开。
#     违例同时上报到 /api/csp-report（见该端点），否则「据违例收窄白名单再切 enforce」
#     这条流程没有服务端数据来源，容易演变成不敢切的永久 report-only。
#   - **收尾计划（不要停在 report-only）**：累计一段时间的 /api/csp-report 日志 → 对仍然违规的
#     内联脚本改写成外部文件或补 sha256 hash → 把 script-src 的 'report-sample' 换成实际白名单 →
#     改用 content-security-policy（去掉 -report-only）并保留 report-uri 继续收尾。
class SecurityHeadersMiddleware:
    _HEADERS = [
        (b"x-content-type-options", b"nosniff"),
        (b"referrer-policy", b"no-referrer"),
        (b"x-frame-options", b"DENY"),
        # report-only：先观察，不阻断渲染
        #
        # script-src **故意不带** 'unsafe-inline'：report-only 不会阻断，去掉它才能让
        # 「内联脚本」这一类违例真正上报出来（index.html 的换肤引导脚本就是内联的）。
        # 保留 'unsafe-inline' 的话，最需要观察的违例永远收不到，灰度就失去意义。
        # 'report-sample' 让上报体带上违规代码片段，便于据此决定「加 hash 后切 enforce」。
        # dev 模式下 Vite HMR 注入内联脚本会产生噪音上报 —— 这是预期行为，不是故障。
        #
        # 只给 report-uri、不给 report-to：report-to 需要配套的 Report-To 响应头才生效，
        # 只写指令等于死配置；report-uri 虽被标记为弃用，但仍是当前浏览器唯一可直接工作的通道。
        (b"content-security-policy-report-only", (
            b"default-src 'self'; "
            b"img-src 'self' data: blob:; "
            b"style-src 'self' 'unsafe-inline'; "
            b"script-src 'self' 'report-sample'; "
            b"connect-src 'self'; "
            b"frame-ancestors 'none'; "
            b"base-uri 'self'; "
            b"form-action 'self'; "
            b"report-uri /api/csp-report"
        )),
    ]

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                existing = {key.lower() for key, _ in message.get("headers", [])}
                for key, value in self._HEADERS:
                    if key not in existing:
                        message["headers"].append((key, value))
            await send(message)

        await self.app(scope, receive, send_wrapper)


# 仅允许本机开发前端访问
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:3004", "http://localhost:3004"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(RequestSizeLimitMiddleware)

# ==================== [P0-2] 跨站请求拦截 ====================
# 背景：/api/storage/import 读原始 stream 而非 JSON body，攻击者只要把 Content-Type
# 改成 text/plain 就能构造 CORS「简单请求」绕过预检，从恶意网页盲写覆盖 settings.json
# 与项目资产。CORS 只约束「响应能否被跨站页面读取」，并不阻止请求**生效**，因此必须
# 在服务端直接拒绝跨站来源。
#
# 白名单：dev server（Vite，见 frontend/vite.config.js:8 port=3004）与 Vite 默认 5173，
# 以及后端自身的 8000（直连后端时浏览器对 POST 会带 Origin）。
_ALLOWED_ORIGINS = {
    "http://127.0.0.1:3004",
    "http://localhost:3004",
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
}


class CrossSiteGuardMiddleware:
    """[P0-2] 拒绝来自非白名单 Origin / 明确跨站的请求。

    规则：
      1. 带 Origin 且不在白名单 → 403；
      2. Sec-Fetch-Site: cross-site → 403；
      3. 既无 Origin 也无 Sec-Fetch-Site（curl、本地脚本、健康检查）→ 放行，避免误伤。
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = {key.lower(): value for key, value in (scope.get("headers") or [])}
        origin = headers.get(b"origin", b"").decode("latin-1").strip()
        fetch_site = headers.get(b"sec-fetch-site", b"").decode("latin-1").strip().lower()
        if (origin and origin not in _ALLOWED_ORIGINS) or fetch_site == "cross-site":
            logger.warning("拦截跨站请求: path=%s origin=%r sec-fetch-site=%r", scope.get("path"), origin, fetch_site)
            await JSONResponse(status_code=403, content=_error_body("拒绝跨站请求"))(scope, receive, send)
            return
        await self.app(scope, receive, send)


app.add_middleware(CrossSiteGuardMiddleware)
# [P0-2] 限定 Host，缓解 DNS rebinding：只有本机回环主机名可访问。
# [F-11] allowed_hosts 不能写端口：Starlette 会先剥离 Host 的端口再比对，因此
# "127.0.0.1:3004" / "localhost:3004" 这类带端口条目**永远匹配不上**，只是噪音
# （且会让人误以为端口被限制了）。真的要按端口限制，应在中间件内显式比对原始 Host。
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["127.0.0.1", "localhost"],
)
# [R-14] 必须放在**最后一个** add_middleware：Starlette 的 add_middleware 是 insert(0, ...)，
# 后注册者位于更外层。写在类定义旁边会落到最内层，与「连 403/413 也带头」的意图相反。
app.add_middleware(SecurityHeadersMiddleware)


@app.post("/api/csp-report")
async def csp_report(request: Request):
    """[R-14] CSP report-only 的服务端上报落点。

    没有它，report-only 只能靠人工开控制台看违例，「据违例收窄白名单、再切 enforce」这条
    灰度流程就没有数据来源。只记日志（脱敏 + 截断），不回显任何内容、不落盘。
    """
    try:
        payload = await request.json()
    except Exception:
        payload = None
    logger.warning("[R-14] CSP 违例上报: %s", mask_payload(payload, limit=1000))
    return Response(status_code=204)

# 注意：RequestSizeLimitMiddleware 由 add_middleware 注册在 CORS **外层**，其 400/413 响应
# 不带 CORS 头。这是**已知且可接受**的现象，不要当 bug 修：
#   - 本应用定位单机单用户；前端经 Vite dev server 反代 /api（同源），浏览器请求不跨域，
#     因而该响应无需 CORS 头即可被前端正常读取；
#   - 若将来改为前端跨域直连后端，则需把 RequestSizeLimitMiddleware 移到 CORS 内层，
#     该调整涉及中间件顺序，需另行评估。

# ==================== 全局错误处理（统一响应体：error + detail 同值） ====================
# 注册 StarletteHTTPException 与 HTTPException 两个键：FastAPI 默认已为自己的 HTTPException 注册了
# 只返回 detail 的 handler，异常查找按 MRO 精确匹配优先，仅注册父类会被默认实现抢先命中。
app.add_exception_handler(RequestValidationError, validation_error_handler)
app.add_exception_handler(HTTPException, http_exception_handler)
app.add_exception_handler(StarletteHTTPException, http_exception_handler)
app.add_exception_handler(Exception, general_exception_handler)
# ==================== 全局错误处理结束 ====================


def project_dict(project: ProjectModel):
    return project.model_dump() if hasattr(project, "model_dump") else project.dict()

GENERAL_SETTINGS = {
    "loadRecent": True,
    "preserveConnections": True,
    "showGenerationTime": True,
    "wheelZoom": True,
    "nodeHoverMotion": False,
    "nodeCardRadius": True,
    "connectionFlow": True,
    "xDelete": False,
    "outputToPreview": False,
}


def default_settings():
    platforms = [
        {"id": "63355", "name": "63355", "baseURL": "https://", "apiKey": "", "protocol": "openai", "imageModels": [], "textModels": []},
        {"id": "plato-ai", "name": "柏拉图AI", "baseURL": "https://", "apiKey": "", "protocol": "openai", "imageModels": ["gpt-image-2", "gpt-image-gemini-3-flash"], "textModels": ["gpt-5.5", "deepseek-v3.2"]},
        {"id": "apikui", "name": "APIkui", "baseURL": "https://", "apiKey": "", "protocol": "openai", "imageModels": [], "textModels": []},
    ]
    return {"activePlatformId": "plato-ai", "platforms": platforms, "translationPlatform": None, "generalSettings": dict(GENERAL_SETTINGS), "agentSettings": {"mode": "ask", "textPlatformId": "", "textModel": "", "imagePlatformId": "", "imageModel": "", "autoModel": True}}

def normalize_settings(payload):
    platforms = []
    for item in payload.get("platforms", []):
        platform_id = str(item.get("id") or uuid.uuid4().hex[:12])
        protocol = str(item.get("protocol") or "openai").strip().lower()
        if protocol not in {"apimart", "openai"}:
            protocol = "openai"
        platforms.append({
            "id": platform_id,
            "name": str(item.get("name") or "新API"),
            "baseURL": str(item.get("baseURL") or "https://"),
            "apiKey": str(item.get("apiKey") or ""),
            "protocol": protocol,
            "imageModels": [str(model) for model in item.get("imageModels", []) if str(model).strip()],
            "textModels": [str(model) for model in item.get("textModels", []) if str(model).strip()],
        })
    active = str(payload.get("activePlatformId") or "")
    if platforms and active not in {platform["id"] for platform in platforms}:
        active = platforms[0]["id"]
    translation = payload.get("translationPlatform")
    if isinstance(translation, dict):
        protocol = str(translation.get("protocol") or "openai").strip().lower()
        translation = {
            "name": str(translation.get("name") or "翻译优化"),
            "baseURL": str(translation.get("baseURL") or "https://"),
            "apiKey": str(translation.get("apiKey") or ""),
            "protocol": protocol if protocol in {"apimart", "openai"} else "openai",
            "textModels": [str(model) for model in translation.get("textModels", []) if str(model).strip()],
        }
    else:
        translation = None
    general = payload.get("generalSettings")
    general = {key: bool(general.get(key, default)) for key, default in GENERAL_SETTINGS.items()} if isinstance(general, dict) else dict(GENERAL_SETTINGS)
    agent = payload.get("agentSettings") if isinstance(payload.get("agentSettings"), dict) else {}
    agent = {
        "mode": "auto" if agent.get("mode") == "auto" else "ask",
        "textPlatformId": str(agent.get("textPlatformId") or ""),
        "textModel": str(agent.get("textModel") or ""),
        "imagePlatformId": str(agent.get("imagePlatformId") or ""),
        "imageModel": str(agent.get("imageModel") or ""),
        "autoModel": bool(agent.get("autoModel", True)),
    }
    return {"activePlatformId": active, "platforms": platforms, "translationPlatform": translation, "generalSettings": general, "agentSettings": agent}

def load_settings(path: Optional[Path] = None, decrypt: bool = True) -> Dict[str, Any]:
    """读取设置。decrypt=False 时保留 enc:v2 密文（用于导出/备份，避免明文落盘；不写盘、无副作用）。"""
    if path is None:
        path = SETTINGS_FILE
    if not path.exists():
        return default_settings()
    try:
        settings = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        # [P0-1] 设置损坏时隔离现场并回退默认值，保证应用能起来（原实现直接 500，且
        # detail 里会带出本机绝对路径）。
        logger.error("[P0-1] 设置文件无法解析，隔离原文件并回退默认设置: %s", error)
        quarantine_corrupt_file(path)
        return default_settings()
    if not isinstance(settings, dict):
        logger.error("[P0-1] 设置文件结构非法（%s），隔离原文件并回退默认设置", type(settings).__name__)
        quarantine_corrupt_file(path)
        return default_settings()
    if decrypt:
        try:
            _decrypt_api_keys(settings)
        except Exception:
            # 解密失败只影响密钥可用性，不应让整个设置读取失败（前端会显示为未配置密钥）。
            logger.exception("[P0-1] API Key 解密失败，保留密文待用户重新填写")
    try:
        return normalize_settings(settings)
    except Exception:
        logger.exception("[P0-1] 设置归一化失败，隔离原文件并回退默认设置")
        quarantine_corrupt_file(path)
        return default_settings()

def _api_key_holders(settings):
    yield from settings.get("platforms") or []
    translation = settings.get("translationPlatform")
    if isinstance(translation, dict):
        yield translation


def _decrypt_api_keys(settings):
    for item in _api_key_holders(settings):
        api_key = item.get("apiKey", "")
        if api_key and is_encrypted(api_key):
            item["apiKey"] = decrypt_api_key(api_key, APP_CONFIG_DIR)


def _encrypt_in_place(settings):
    """就地加密 settings 中的明文 API Key（带前缀的跳过，不重复加密）"""
    for item in _api_key_holders(settings):
        api_key = item.get("apiKey", "")
        if api_key and not is_encrypted(api_key):
            item["apiKey"] = encrypt_api_key(api_key, APP_CONFIG_DIR)


def _write_settings(settings, path=None):
    """加密 API Key 后原子写入设置文件——所有 settings 写盘必须走这里，防止明文落盘"""
    if path is None:
        path = SETTINGS_FILE
    # 深拷贝避免改调用方的 dict
    settings = copy.deepcopy(settings)
    _encrypt_in_place(settings)
    # [P0-4] 统一原子写（唯一 tmp 名），避免与其他写者共用 .tmp 互相踩踏
    atomic_write_text(path, json.dumps(settings, ensure_ascii=False, indent=2))


def _is_blank_secret(value: str) -> bool:
    """[SEC-P0-8] 「未提供密钥」的判据必须比 `.strip()` 更严。

    `.strip()` 只去**空白类**字符（`\\t` `\\n` `\\r` `\\f` `\\v`、NBSP `\\u00a0`、
    全角空格 `\\u3000` 都会被去掉），但**不去**零宽/格式类不可见字符 ——
    `\\u200b` ZWSP / `\\u200c` ZWNJ / `\\u200d` ZWJ / `\\u2060` WORD JOINER /
    `\\ufeff` BOM / `\\u180e` / `\\x00` NUL 全都是 truthy 且 `.strip()` 后仍非空。

    它们能继续绕过护栏，后果与 [SEC-P0-8] 的原始缺陷同类：已保存的真实密钥会被这些
    不可见字符**静默覆盖**（密钥丢失；安全卫士 2026-09-21 用两轮探针实测确认）。
    真实密钥必然含可打印字符，因此「剔除全部不可打印字符后为空」即等价于「未提供」。

    注意 `" ".isprintable()` 为 True，所以普通空格仍需末尾的 `.strip()` 兜住。
    """
    return not "".join(ch for ch in value if ch.isprintable()).strip()


def _reusable_saved_api_key(saved_key: str, saved_base: str, draft_base: str, label: str) -> str:
    """[H-02] 回填「已保存密钥」前，必须确认请求地址指向的仍是同一台主机。

    前端保存设置时**不回传明文密钥**（`public_settings` 只给 `apiKeyMask`），所以
    「apiKey 为空」既可能是「用户没改密钥」，也可能是「用户把 baseURL 改到了别家」。
    旧实现一律回填 → 真实密钥被静默发给新主机。同一风险在
    `resolve_platform_validation_draft`（[R-4]）与导入路径（[R-07]）都已显式防住，
    唯独这条**主写入路径**没有护栏 —— 典型的「防护存在但某条路径绕过」。

    判定刻意保守：只有**已保存侧能解析出 hostname 且与草稿不同**才拒绝。
    已保存侧没有 hostname（历史数据里的 `https://` 空壳）时沿用旧行为回填 ——
    那种平台本来就没有可用地址，回填不会把密钥交给「另一个曾经绑定的接收方」；
    但这条路径确实**不产生新的接收方约束**，所以留一条 warning 让它在日志里可见
    （见下方 [SEC-P0-4]）。若将来要把「地址未填 → 后补地址」也纳入强制重填，
    改动点就是这一个 `if not saved_host:` 分支，且必须先想清楚它对
    「用户先粘密钥、后补地址」这一正常配置流程的误伤。

    不可复用时**抛 400 而不是静默清空**：清空会让用户以为保存成功、实际密钥丢了；
    抛错能明确告诉他「地址变了，请重填该地址的密钥」。
    """
    if not saved_key:
        return ""
    saved_host = (urlparse(saved_base).hostname or "").lower()
    if not saved_host:
        # [SEC-P0-4] 已保存侧没有主机名（默认占位就是 `https://`）而密钥非空：这是
        # 「填了密钥却没填地址」的半配置状态。此处回填意味着密钥会被交给**之后配置的
        # 任意主机**——由于该密钥从未绑定过任何接收方，不构成「向非预期接收方外发」，
        # 但它是本函数唯一不校验目标的出口，必须留痕，便于排障与将来收紧。
        draft_host = (urlparse(draft_base).hostname or "").lower()
        if draft_host:
            logger.warning(
                "[SEC-P0-4] %s 已保存地址无主机名（%s）但存有密钥，本次将把该密钥回填到 %s —— "
                "若这不是预期目标，请清空该平台的密钥后重新填写",
                label, saved_base, draft_base,
            )
        return saved_key
    if _same_hostname(draft_base, saved_base) and not _is_https_downgrade(draft_base, saved_base):
        return saved_key
    logger.warning(
        "[H-02] %s 的请求地址已变更（%s -> %s）且未提供密钥，拒绝回填已保存的密钥",
        label, saved_base, draft_base,
    )
    raise HTTPException(
        status_code=400,
        detail=f"{label}的请求地址已变更，请重新填写该地址对应的 API Key 后再保存",
    )


def save_settings(payload: Union[ApiSettingsModel, Dict], path: Optional[Path] = None) -> None:
    existing = load_settings(path) if (path or SETTINGS_FILE).exists() else {"platforms": []}
    existing_platforms = existing.get("platforms", [])
    existing_keys = {platform["id"]: platform.get("apiKey", "") for platform in existing_platforms}
    existing_bases = {platform["id"]: str(platform.get("baseURL") or "").strip() for platform in existing_platforms}
    incoming = payload.model_dump() if hasattr(payload, "model_dump") else payload.dict() if hasattr(payload, "dict") else payload
    incoming = dict(incoming)
    incoming["generalSettings"] = existing.get("generalSettings", dict(GENERAL_SETTINGS))
    incoming["agentSettings"] = existing.get("agentSettings", {})
    # [SEC-P0-7] 前端修改 agentSettings 时只发 `{agentSettings: {...}}`，不含 platforms —— 若
    # 不保留 existing platforms 就会被 normalize_settings 初始化成空数组，清空全部平台配置。
    if "platforms" not in incoming:
        incoming["platforms"] = existing.get("platforms", [])
    normalized = normalize_settings(incoming)
    # [H-02] 回填已保存密钥时必须确认目标主机没变（见 `_reusable_saved_api_key`）
    # [SEC-P0-8] 判空必须比 `.strip()` 更严（用 `_is_blank_secret`）：纯空白（`"   "`）是
    # truthy，会**跳过整条护栏**并把已保存的真实密钥覆盖成空白 —— 既是护栏绕过也是密钥
    # 丢失。零宽/格式类不可见字符（`\u200b` / `\ufeff` / `\x00` 等）`strip()` 去不掉，
    # 是同一缺陷的残留面，一并封住。前端始终发 `""`，需构造请求才可达，
    # 但按「不可见 = 未提供」处理是严格更正确的语义。
    for platform in normalized["platforms"]:
        if _is_blank_secret(platform["apiKey"]):
            platform["apiKey"] = _reusable_saved_api_key(
                existing_keys.get(platform["id"], ""),
                existing_bases.get(platform["id"], ""),
                str(platform.get("baseURL") or "").strip(),
                f"平台「{platform.get('name') or platform['id']}」",
            )
    if normalized["translationPlatform"] and _is_blank_secret(normalized["translationPlatform"]["apiKey"]):
        saved_translation = existing.get("translationPlatform") or {}
        normalized["translationPlatform"]["apiKey"] = _reusable_saved_api_key(
            saved_translation.get("apiKey", ""),
            str(saved_translation.get("baseURL") or "").strip(),
            str(normalized["translationPlatform"].get("baseURL") or "").strip(),
            "翻译优化平台",
        )

    # _write_settings 内部 deepcopy：返回值保持明文，apiKeyMask 才能取到真实 key 尾 4 位
    _write_settings(normalized, path)
    return normalized

def public_settings(settings):
    result = {"activePlatformId": settings.get("activePlatformId", ""), "platforms": [], "translationPlatform": None, "generalSettings": settings.get("generalSettings", dict(GENERAL_SETTINGS)), "agentSettings": settings.get("agentSettings", {})}
    for item in settings.get("platforms", []):
        platform = {key: value for key, value in item.items() if key != "apiKey"}
        api_key = item.get("apiKey", "")
        usable = bool(api_key) and not is_encrypted(api_key)
        platform["hasApiKey"] = usable
        platform["apiKeyMask"] = f"••••••••••••{api_key[-4:]}" if usable else ""
        result["platforms"].append(platform)
    translation = settings.get("translationPlatform")
    if translation:
        platform = {key: value for key, value in translation.items() if key != "apiKey"}
        api_key = translation.get("apiKey", "")
        usable = bool(api_key) and not is_encrypted(api_key)
        platform["hasApiKey"] = usable
        platform["apiKeyMask"] = f"••••••••••••{api_key[-4:]}" if usable else ""
        result["translationPlatform"] = platform
    return result

def project_assets(project_id):
    _project_path(project_id)
    return ASSET_DIR


def project_asset_refs(project_id):
    path = _project_path(project_id) / "project.json"
    if not path.is_file():
        return set()
    try:
        project = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    refs = set()

    def collect(value):
        if isinstance(value, dict):
            for item in value.values(): collect(item)
        elif isinstance(value, list):
            for item in value: collect(item)
        elif isinstance(value, str):
            match = re.match(r"^/api/(?:projects/[a-f0-9]{32}/)?assets/(input|output)/([^/?#]+)", value)
            if match:
                filename = unquote(match.group(2))
                if filename == Path(filename).name: refs.add((match.group(1), filename))

    collect(project)
    return refs


def prompt_template_asset_refs():
    payload = _read_prompt_templates() or {}
    refs = set()
    for template in payload.get("templates", []):
        image = template.get("image") if isinstance(template, dict) else ""
        match = re.match(r"^/api/(?:projects/[a-f0-9]{32}/)?assets/(input|output)/([^/?#]+)", str(image))
        if match:
            filename = unquote(match.group(2))
            if filename == Path(filename).name:
                refs.add((match.group(1), filename))
    return refs


def retained_asset_refs(index):
    refs = prompt_template_asset_refs()
    for project in index.get("projects", []):
        refs.update(project_asset_refs(project["id"]))
    return refs


def trash_project(project_id, retained_assets):
    stamp = f"{now_iso().replace(':', '-')}-{project_id}"
    for kind, filename in project_asset_refs(project_id) - retained_assets:
        source = ASSET_DIR / kind / filename
        if source.is_file():
            target = DATA_DIR / "trash" / "assets" / kind / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(target))
    source = _project_path(project_id)
    if source.exists():
        TRASH_DIR.mkdir(parents=True, exist_ok=True)
        shutil.move(str(source), str(TRASH_DIR / stamp))


def asset_path(kind: str, filename: str, project_id: Optional[str] = None):
    if kind not in ASSET_TYPES or filename != Path(filename).name:
        raise HTTPException(status_code=400, detail="无效的图片资源路径")
    return (project_assets(project_id) if project_id else ASSET_DIR) / kind / filename

# 健康检查
@app.get("/api/health")
async def health_check():
    """[P0-1] 真实探活：数据目录可写 / 索引可读 / 设置可读。

    此前恒返回 200，即使数据文件损坏导致所有 GET 全 500 也报「健康」，故障被掩盖。
    现在任一探针失败即返回 503 并指明是哪一项不可用。
    """
    unavailable = []
    reasons = []

    def mark(item, reason=""):
        if item not in unavailable:
            unavailable.append(item)
        if reason:
            reasons.append(reason)

    # [P0-7] 启动期已降级（配置/数据目录不可用，数据落在临时目录）也必须报非 200，
    # 否则「应用起来了但数据没落在用户目录」这件事前端与运维都发现不了。
    if config.degraded:
        mark("dataDir", config.degraded_reason)
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        probe = DATA_DIR / f".health-{uuid.uuid4().hex}"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
    except OSError:
        logger.exception("[P0-1] 健康检查：数据目录不可写")
        mark("dataDir", f"数据目录不可写（{DATA_DIR}）")
    try:
        index = _read_index()
        if not index.get("projects"):
            mark("index", "项目索引为空")
    except Exception:
        logger.exception("[P0-1] 健康检查：项目索引不可读")
        mark("index", "项目索引不可读")
    try:
        load_settings()
    except Exception:
        logger.exception("[P0-1] 健康检查：设置不可读")
        mark("settings", "设置不可读")
    if unavailable:
        content = {"status": "degraded", "version": "0.1.0", "unavailable": unavailable, "sse": _sse_stats()}
        if reasons:
            content["reason"] = "；".join(reasons)
        return JSONResponse(status_code=503, content=content)
    return {"status": "ok", "version": "0.1.0", "sse": _sse_stats()}


def _sse_stats():
    """SSE 实时推送的可观测指标。

    丢弃中间态是设计内的背压语义，但此前完全不可见：客户端「一直停在旧状态」只能靠猜。
    订阅者数量同时是 [F-08]（订阅数无上限）的观察窗口。
    """
    return {
        "projectSubscribers": len(PROJECT_SUBSCRIBERS),
        "generalSettingsSubscribers": len(GENERAL_SETTINGS_SUBSCRIBERS),
        "droppedSnapshots": SSE_DROPPED_SNAPSHOTS,
        # [F-08] 把上限一并下发：前端只拿它做「是否触顶」的粗判，但常量若只在前端
        # 镜像一份，后端调阈值时前端必然漂移（判错只是沿用原提示，不会更差，但会
        # 长期给出错误指引）。下发后前端以这里为准，镜像值降级为「读不到时」的兜底。
        "limits": {
            "maxSubscribers": SSE_MAX_SUBSCRIBERS,
            "maxPerClient": SSE_MAX_SUBSCRIBERS_PER_CLIENT,
        },
    }


# [R-30] `_ensure_key_decryptable` 已迁至 upstream/adapt.py（见文件顶部 import)


def resolve_image_platform(request: ImageGenerateRequest, settings):
    platform = next((item for item in settings.get("platforms", []) if item.get("id") == request.platformId), None)
    if not platform:
        raise HTTPException(status_code=400, detail="图片生成平台不可用")
    if request.model not in platform.get("imageModels", []):
        raise HTTPException(status_code=400, detail="图片生成模型不可用")
    base_url = str(platform.get("baseURL") or "").strip()
    parsed_url = urlparse(base_url)
    if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
        raise HTTPException(status_code=400, detail="图片生成平台请求配置不完整")
    _ensure_key_decryptable(str(platform.get("apiKey") or "").strip(), "图片生成平台")
    return platform

def resolve_text_platform(request: TextGenerateRequest, settings):
    platform = next((item for item in settings.get("platforms", []) if item.get("id") == request.platformId), None)
    if not platform:
        raise HTTPException(status_code=400, detail="文本生成平台不可用")
    if request.model not in platform.get("textModels", []):
        raise HTTPException(status_code=400, detail="文本生成模型不可用")
    parsed_url = urlparse(str(platform.get("baseURL") or "").strip())
    if parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
        raise HTTPException(status_code=400, detail="文本生成平台请求配置不完整")
    _ensure_key_decryptable(str(platform.get("apiKey") or "").strip(), "文本生成平台")
    return platform

def resolve_translation_platform(settings):
    platform = settings.get("translationPlatform")
    if not platform:
        raise HTTPException(status_code=400, detail="请先在 API 配置的翻译优化中配置可用的默认模型")
    model = next((str(item).strip() for item in platform.get("textModels", []) if str(item).strip()), "")
    parsed_url = urlparse(str(platform.get("baseURL") or "").strip())
    if not model or parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
        raise HTTPException(status_code=400, detail="请先在 API 配置的翻译优化中配置可用的默认模型")
    _ensure_key_decryptable(str(platform.get("apiKey") or "").strip(), "翻译优化平台")
    return platform, model

# [R-30] `extract_chat_content` 已迁至 upstream/adapt.py（见文件顶部 import)


class ModelUnavailableError(HTTPException):
    """上游明确拒绝该模型（403/404），可换同平台其他候选模型重试"""

    def __init__(self, model, status):
        super().__init__(status_code=502, detail=f"模型 {model} 在上游不可用（HTTP {status}），请在 API 配置中更换模型")


def text_model_candidates(platform, requested):
    """首选调用方指定（或平台默认）的模型，其余按平台已配置顺序跟随"""
    configured = [str(item).strip() for item in platform.get("textModels", []) if str(item).strip()]
    requested = str(requested or "").strip()
    return [requested, *(model for model in configured if model != requested)] if requested else configured


async def request_openai_text(platform, model: str, prompt: str, system_prompt: str = ""):
    base_url = platform["baseURL"].rstrip("/")
    url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
    messages = ([{"role": "system", "content": system_prompt}] if system_prompt else []) + [{"role": "user", "content": prompt}]
    try:
        response = await app.state.http_client.post(
            url,
            headers={"Authorization": f"Bearer {platform['apiKey']}", "Content-Type": "application/json"},
            json={"model": model, "messages": messages},
        )
        if response.status_code in {403, 404}:
            raise ModelUnavailableError(model, response.status_code)
        if response.status_code >= 400:
            raise HTTPException(status_code=502, detail=f"文本生成上游返回 HTTP {response.status_code}")
        raw = response.json()
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="文本生成超时")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到文本生成服务")
    result = extract_chat_content(raw)
    return result["content"] if isinstance(result, dict) else result


async def request_openai_vision(platform, model: str, image_urls: List[str], prompt: str):
    base_url = platform["baseURL"].rstrip("/")
    url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
    content = [{"type": "text", "text": f"{prompt.strip()}\n\n{MULTI_IMAGE_OUTPUT_INSTRUCTION}" if len(image_urls) > 1 else prompt}]
    content.extend({"type": "image_url", "image_url": {"url": image_url}} for image_url in image_urls)
    try:
        response = await app.state.http_client.post(
            url,
            headers={
                "Authorization": f"Bearer {platform['apiKey']}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            json={"model": model, "messages": [{"role": "user", "content": content}], "stream": False},
            )
        if response.status_code >= 400:
            try:
                error_body = response.json()
            except ValueError:
                error_body = {}
            error_text = json.dumps(error_body, ensure_ascii=False).lower()
            if response.status_code in {400, 404} and any(
                keyword in error_text for keyword in ("image", "vision", "multimodal", "modality", "图片", "视觉")
            ):
                raise HTTPException(status_code=400, detail="当前文本模型不支持图片输入，请选择视觉模型")
            if response.status_code in {403, 404}:
                raise ModelUnavailableError(model, response.status_code)
            raise HTTPException(status_code=502, detail=f"图像理解上游返回 HTTP {response.status_code}")
        raw = response.json()
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="图像理解超时")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到图像理解服务")
    except ValueError:
        content_type = response.headers.get("Content-Type", "未知")
        raise HTTPException(status_code=502, detail=f"图像理解上游未返回有效 JSON（Content-Type: {content_type}）")
    except (httpx.DecodingError, httpx.RemoteProtocolError) as error:
        # [R-1] 异常字符串可能带完整请求 URL（含 userinfo 凭据），回带前先过脱敏
        message = mask_secrets(" ".join(str(error).split()))[:200]
        detail = f"图像理解响应传输异常（{type(error).__name__}）：{message}" if message else f"图像理解响应传输异常（{type(error).__name__}）"
        raise HTTPException(status_code=502, detail=detail)
    except httpx.HTTPError as error:
        raise HTTPException(status_code=502, detail=f"图像理解请求通信异常（{type(error).__name__}）")
    result = extract_chat_content(raw)
    return result["content"] if isinstance(result, dict) else result


async def request_text_with_fallback(platform, prompt, system_prompt="", requested=None):
    """仅用于翻译/优化：平台未由用户逐节点指定模型，首选失效时按配置顺序换下一个候选。

    文本节点(含图片理解)不走这里——用户显式选了模型就必须用它，失效时直接报错，
    否则会出现「选了 claude 实际调 gpt」这类静默换模型。
    """
    last_error = None
    for model in text_model_candidates(platform, requested):
        try:
            return await request_openai_text(platform, model, prompt, system_prompt)
        except ModelUnavailableError as error:
            logger.warning(f"翻译优化模型不可用，自动改用下一个候选: {model}")
            last_error = error
    raise last_error


AGENT_TOOLS = {
    "create_node": "创建文本、图片生成或预览节点。args: ref,type,text,prompt,params",
    "update_node": "修改已附加或本轮创建的节点。args: nodeId,patch",
    "duplicate_nodes": "复制节点。args: nodeIds",
    "delete_nodes": "删除节点。args: nodeIds",
    "move_nodes": "移动节点。args: nodeIds,x,y 或 dx,dy",
    "resize_node": "调整节点尺寸。args: nodeId,width,height",
    "connect_nodes": "创建连线。args: fromNodeId,toNodeId",
    "disconnect_nodes": "删除连线。args: fromNodeId,toNodeId",
    "layout_nodes": "布局节点。args: nodeIds,action(left/right/top/bottom/center-x/center-y/distribute-x/distribute-y/arrange)",
    "focus_nodes": "聚焦节点。args: nodeIds",
    "run_text_generation": "运行文本节点。args: nodeId",
    "generate_images": "后台生成图片，不创建画布节点，结果只出现在对话里。args: prompt,count,quality,resolution,ratio,customWidth,customHeight,referenceImages",
    "run_image_generation": "在已有图片节点上运行生成。args: nodeId",
    "stop_generation": "停止节点生成。args: nodeId",
    "retry_generation": "重试节点生成。args: nodeId",
}

AGENT_SYSTEM_PROMPT = """你是甄绘画布 Agent，帮助用户创作并代替用户操作当前画布。
你只能看到用户消息和用户主动附加到对话的节点，绝不能假装看到了其他画布内容。
只返回一个合法 JSON 对象，不要 Markdown、代码围栏或额外文字：
{"reply":"给用户的中文回复","operations":[{"tool":"工具名","args":{}}]}
operations 可为空。只使用下面列出的工具。现有节点只能引用附件中的 nodeId；本轮新节点用 create_node 的 ref（例如 n1），后续 nodeId 可写 "$n1"。
模型选择由界面控制，不要根据用户文字切换模型。用户明确说“生成/画出来”才运行图片生成；只说准备提示词时不要运行。
默认使用 generate_images 在后台生成，不要创建画布节点，不要连线，也不要发送到画布。用户把节点发到对话里，只表示把它当作参考或上下文，并不等于要求在画布上生成。只有用户明确说放到画布、创建节点、或在这个节点上生成时，才使用 create_node / connect_nodes / run_image_generation。触发图片生成时，reply 必须展示最终使用的提示词。
未给图片参数时根据创作需求推断比例、分辨率、质量和数量。generate_images 与节点 params 可设置 count(1-4)、quality(自动/低/中/高)、resolution(1K/2K/4K)、ratio(自动或常见比例)、customWidth、customHeight、fitImage、alignTo16、referenceImages。一次 generate_images 的 count 为 1-4；多个不同方案可多次调用。
普通文本创作默认在回复中给出；用户要求放到画布、拆分或创建节点时才创建文本节点。
不明确的低风险细节可合理补全；删除、覆盖或目标不明确时先在 reply 中追问并返回空 operations。
工具：\n""" + "\n".join(f"- {name}: {description}" for name, description in AGENT_TOOLS.items())


def parse_agent_payload(content: str):
    text = content.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    try:
        payload = json.loads(text)
    except ValueError:
        start = text.find("{")
        if start < 0:
            raise HTTPException(status_code=502, detail="Agent 未返回有效 JSON")
        try:
            payload, _ = json.JSONDecoder().raw_decode(text[start:])
        except ValueError as error:
            raise HTTPException(status_code=502, detail="Agent 未返回有效 JSON") from error
    if not isinstance(payload, dict):
        raise HTTPException(status_code=502, detail="Agent 响应格式无效")
    reply = str(payload.get("reply") or "").strip()
    operations = payload.get("operations") if isinstance(payload.get("operations"), list) else []
    clean = []
    for item in operations[:60]:
        if not isinstance(item, dict) or item.get("tool") not in AGENT_TOOLS or not isinstance(item.get("args", {}), dict):
            continue
        clean.append({"tool": item["tool"], "args": item.get("args", {})})
    return {"reply": reply or ("已准备好画布操作。" if clean else "请补充你的创作需求。"), "operations": clean}


async def request_openai_agent(platform, request: AgentChatRequest):
    base_url = platform["baseURL"].rstrip("/")
    url = f"{base_url}/chat/completions" if base_url.endswith("/v1") else f"{base_url}/v1/chat/completions"
    system = f"{AGENT_SYSTEM_PROMPT}\n当前界面图片模型：{request.imagePlatformId or '未选择'} / {request.imageModel or '未选择'}。"
    messages = [{"role": "system", "content": system}]
    for item in request.history[-24:]:
        role = item.get("role")
        content = str(item.get("content") or "").strip()
        if role in {"user", "assistant"} and content:
            messages.append({"role": role, "content": content[:12000]})

    summaries = []
    image_urls = []
    for attachment in request.attachments:
        summaries.append({
            "nodeId": attachment.get("nodeId"),
            "type": attachment.get("type"),
            "text": str(attachment.get("text") or "")[:12000],
            "prompt": str(attachment.get("prompt") or "")[:12000],
            "params": attachment.get("params") if isinstance(attachment.get("params"), dict) else {},
            "connections": attachment.get("connections") if isinstance(attachment.get("connections"), list) else [],
        })
        for image_url in attachment.get("imageUrls", []) if isinstance(attachment.get("imageUrls"), list) else []:
            if len(image_urls) >= MAX_REFERENCE_IMAGES:
                break
            original = str(image_url or "").strip()
            if original.startswith(("/api/assets/", "/api/projects/")):
                original = await convert_reference_to_data_url(original, project_id=request.projectId)
            elif original.startswith("data:"):
                # [R-08] 与其余路径同一份校验：此前 data: 无校验直接进上游
                original = normalize_image_url(original)
            if original.startswith("data:image/"):
                image_urls.append(original)
            else:
                # 画布节点的图片一律是本地资源，走到这里说明数据异常（远程地址 / 非法内联图）。
                # 这条路径只是「给模型的上下文」，不把远程地址交出去即可；为一张附件让整轮
                # 对话失败不划算，故只记日志、不抛错（用户主动指定的参考图见 generate_image_result）。
                logger.warning("Agent 附件图片已忽略（非本地资源或内联图非法）: %s", original[:200])

    user_text = request.message.strip()
    if summaries:
        user_text += "\n\n用户主动附加的节点（这是你唯一可引用的画布上下文）：\n" + json.dumps(summaries, ensure_ascii=False)
    if image_urls:
        content = [{"type": "text", "text": user_text}]
        content.extend({"type": "image_url", "image_url": {"url": image_url}} for image_url in image_urls)
    else:
        content = user_text
    messages.append({"role": "user", "content": content})
    try:
        response = await app.state.http_client.post(url, headers={"Authorization": f"Bearer {platform['apiKey']}", "Content-Type": "application/json"}, json={"model": request.model, "messages": messages})
        if image_urls and response.status_code in {400, 404}:
            try:
                error_text = json.dumps(response.json(), ensure_ascii=False).lower()
            except ValueError:
                error_text = response.text.lower()
            if any(keyword in error_text for keyword in ("image", "vision", "multimodal", "modality", "图片", "视觉")):
                raise HTTPException(status_code=400, detail="当前 Agent 文本模型不支持图片输入，请在右下角更换视觉模型")
        raise_for_upstream(response, "Agent 请求失败")
        extracted = extract_chat_content(response.json())
        parsed = parse_agent_payload(extracted["content"] if isinstance(extracted, dict) else extracted)
        if isinstance(extracted, dict) and extracted.get("thinking"):
            parsed["thinking"] = extracted["thinking"]
        return parsed
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="Agent 请求超时")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到 Agent 文本模型")
    except (httpx.HTTPError, ValueError):
        raise HTTPException(status_code=502, detail="Agent 服务响应无效")


# [R-30] `convert_size_to_apimart` 已迁至 upstream/adapt.py（见文件顶部 import)

async def submit_apimart_task(platform, model: str, prompt: str, width: int, height: int, resolution: str, reference_images: List[str], size: Optional[str] = None):
    """提交 APIMart 异步生成任务"""
    base_url = platform["baseURL"].rstrip("/")
    api_key = platform["apiKey"]
    
    # 构造正确的提交URL
    if base_url.endswith("/v1"):
        submit_url = f"{base_url}/images/generations"
    else:
        submit_url = f"{base_url}/v1/images/generations"
    
    body = {
        "model": model,
        "prompt": prompt,
        "n": 1,
        "size": size or f"{width}x{height}",
        "resolution": resolution,
        "official_fallback": False,
    }
    
    if reference_images:
        body["image_urls"] = reference_images
    
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    
    try:
        response = await app.state.http_client.post(submit_url, headers=headers, json=body)
    except httpx.HTTPError as error:
        # [R-15b] 不能把异常原文直接抛出去：httpx 的错误串带完整 URL，而 baseURL 允许
        # 内嵌凭据（https://user:pass@host），异常会经 job["error"] 回给前端并落盘。
        logger.warning("[R-15b] 提交上游任务失败: %s", mask_payload({"url": submit_url, "error": str(error)}))
        raise HTTPException(status_code=502, detail=f"图片生成任务提交失败（{type(error).__name__}）") from error
    raise_for_upstream(response, "图片生成任务提交失败")
    raw = response.json()
    
    # 提取 task_id
    data = raw.get("data", [])
    if not data or not isinstance(data, list):
        # [P0-9] 不再回带上游响应正文（可能含内网信息），原文只写日志
        logger.error("[P0-9] 上游未返回任务ID: %s", mask_secrets(str(raw))[:500])
        raise HTTPException(status_code=502, detail="上游未返回任务ID")
    
    task_id = data[0].get("task_id")
    if not task_id:
        logger.error("[P0-9] 上游未返回 task_id: %s", mask_secrets(str(raw))[:500])
        raise HTTPException(status_code=502, detail="上游未返回 task_id")
    
    return str(task_id)

async def poll_apimart_task(platform, task_id: str):
    """轮询 APIMart 任务直到完成"""
    base_url = platform["baseURL"].rstrip("/")
    api_key = platform["apiKey"]
    
    # 构造正确的任务URL
    if base_url.endswith("/v1"):
        task_url = f"{base_url}/tasks/{task_id}"
    else:
        task_url = f"{base_url}/v1/tasks/{task_id}"
    
    headers = {"Authorization": f"Bearer {api_key}"}
    deadline = time.monotonic() + GENERATION_TIMEOUT
    consecutive_errors = 0
    await asyncio.sleep(INITIAL_POLL_DELAY)
    while time.monotonic() < deadline:
        try:
            response = await app.state.http_client.get(task_url, headers=headers)
        except httpx.HTTPError as error:
            # [R-15b] 同 submit：异常原文带 URL，可能内嵌凭据，脱敏后再记录/抛出。
            # 瞬时网络抖动不再立刻判死：连续失败达到 POLL_MAX_ERRORS 才抛，
            # 否则一次抖动就让整个生成任务 502（上游其实还在正常跑）。
            consecutive_errors += 1
            logger.warning("[R-15b] 轮询上游任务失败（连续第 %s 次）: %s",
                           consecutive_errors, mask_payload({"url": task_url, "error": str(error)}))
            if consecutive_errors >= POLL_MAX_ERRORS:
                raise HTTPException(status_code=502, detail=f"图片生成任务轮询失败（{type(error).__name__}）") from error
            await asyncio.sleep(POLL_INTERVAL)
            continue
        consecutive_errors = 0
        raise_for_upstream(response, "图片生成任务轮询失败")
        raw = response.json()
        data = raw.get("data", {})
        status = str(data.get("status", "")).upper()
        if status == "COMPLETED":
            result = data.get("result", {})
            images = result.get("images", [])
            if not images:
                raise HTTPException(status_code=502, detail="生成完成但未返回图片")
            first_image = images[0]
            url = first_image.get("url")
            if isinstance(url, list) and url:
                return url[0]
            if isinstance(url, str) and url:
                return url
            raise HTTPException(status_code=502, detail="无法识别图片URL格式")
        if status in {"FAILED", "CANCELED", "TIMEOUT", "REJECTED", "EXPIRED"}:
            error_msg = data.get("error", {}).get("message") if isinstance(data.get("error"), dict) else "生成失败"
            raise HTTPException(status_code=502, detail=f"上游任务失败：{error_msg}")
        await asyncio.sleep(POLL_INTERVAL)
    
    raise HTTPException(status_code=504, detail=f"生成超时（已等待 {GENERATION_TIMEOUT} 秒），task_id={task_id}")

async def request_openai_image(platform, model: str, prompt: str, width: int, height: int, quality: str, reference_images: List[str], size: Optional[str] = None):
    base_url = platform["baseURL"].rstrip("/")
    generation_url = f"{base_url}/images/generations" if base_url.endswith("/v1") else f"{base_url}/v1/images/generations"
    edit_url = f"{base_url}/images/edits" if base_url.endswith("/v1") else f"{base_url}/v1/images/edits"
    body = {
        "model": model,
        "prompt": prompt,
        "n": 1,
        "size": size or f"{width}x{height}",
    }
    if "gpt-image-2" not in model.lower():
        body["response_format"] = "url"
    quality_value = {"低": "low", "中": "medium", "高": "high"}.get(quality)
    if quality_value:
        body["quality"] = quality_value
    headers = {"Authorization": f"Bearer {platform['apiKey']}", "Content-Type": "application/json"}
    if reference_images:
        files = []
        for index, reference in enumerate(reference_images):
            if reference.startswith("data:"):
                # [M-05] 与 `normalize_image_url` 对齐：只认 image/*。此前这里是
                # `([^;,]+)`，会放行 `data:text/html;base64,...` 这类非图片内容。
                #
                # 可达性已追到底：**当前不可达** —— 所有调用路径（含任务恢复）都会先经
                # `generate_image_result` 里的 `convert_reference_to_data_url`，而它已经用
                # 严格版 `normalize_image_url` 校验过，非 image/* 在 400 处就被拒了。
                # 收紧这里是纵深防御：万一将来有人绕过前置过滤，这里不该成为第二个口子。
                match = re.fullmatch(r"data:(image/[^;,]+);base64,(.+)", reference, re.DOTALL | re.IGNORECASE)
                if not match:
                    continue
                try:
                    content = base64.b64decode(match.group(2), validate=True)
                except (ValueError, binascii.Error):
                    continue
                mime = match.group(1).lower()
            else:
                downloaded = await app.state.http_client.get(reference)
                raise_for_upstream(downloaded, "参考图下载失败")
                content = downloaded.content
                mime = downloaded.headers.get("Content-Type", "image/png").split(";", 1)[0].lower()
            if not content or len(content) > MAX_ASSET_BYTES:
                continue
            extension = IMAGE_MIME_EXTENSIONS.get(mime, "png")
            files.append(("image", (f"reference-{index}.{extension}", content, mime)))
        if not files:
            raise HTTPException(status_code=400, detail="没有可用于 OpenAI 编辑接口的参考图")
        data = {"model": model, "prompt": prompt, "n": "1", "size": size or f"{width}x{height}"}
        if quality_value:
            data["quality"] = quality_value
        response = await app.state.http_client.post(edit_url, headers={"Authorization": f"Bearer {platform['apiKey']}"}, data=data, files=files)
    else:
        response = await app.state.http_client.post(generation_url, headers=headers, json=body)
    raise_for_upstream(response, "OpenAI 图片生成失败")
    try:
        raw = response.json()
    except ValueError as error:
        raise HTTPException(status_code=502, detail="OpenAI 图片生成返回了无效 JSON") from error
    if isinstance(raw, dict) and any(key in raw for key in ("error", "detail", "message")):
        raise HTTPException(status_code=502, detail=f"OpenAI 图片生成失败：{upstream_error_message(raw)}")
    images = raw.get("data") if isinstance(raw, dict) else None
    if not isinstance(images, list) or not images or not isinstance(images[0], dict):
        raise HTTPException(status_code=502, detail="OpenAI 生图接口没有返回图片数据")
    if images[0].get("url"):
        return {"type": "url", "value": images[0]["url"]}
    if images[0].get("b64_json"):
        return {"type": "b64", "value": images[0]["b64_json"]}
    raise HTTPException(status_code=502, detail="无法识别 OpenAI 生图返回格式")

def save_base64_image_to_output(value: str, project_id: Optional[str] = None):
    try:
        content = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as error:
        raise HTTPException(status_code=502, detail="OpenAI 返回的图片数据无效") from error
    if not content or len(content) > MAX_ASSET_BYTES:
        raise HTTPException(status_code=502, detail=f"OpenAI 返回的图片为空或超过 {MAX_ASSET_MB}MB")
    extension = IMAGE_MIME_EXTENSIONS.get(sniff_image_mime(content), "png")  # [R14] 扩展名统一由魔数嗅探
    filename = f"generated_{uuid.uuid4().hex[:10]}.{extension}"
    output_dir = project_assets(project_id) / "output" if project_id else ASSET_DIR / "output"
    output_dir.mkdir(parents=True, exist_ok=True)
    atomic_write_bytes(output_dir / filename, content)  # [R14] tmp+replace 原子写
    return f"/api/projects/{project_id}/assets/output/{filename}" if project_id else f"/api/assets/output/{filename}"

async def download_image_to_output(url: str, width: int, height: int, project_id: Optional[str] = None):
    """下载图片到本地 output 目录。

    流式读取 + 累计超限即断：上限检查发生在下载过程中而非完成后，
    防止异常大的上游响应（或恶意 Content-Length）先把整个响应体装进内存。
    """
    too_large = HTTPException(status_code=502, detail=f"生成图片下载为空或超过 {MAX_ASSET_MB}MB")

    async def _download_limited():
        chunks = []
        received = 0
        async with app.state.http_client.stream("GET", url) as response:
            if not response.is_success:
                await response.aread()  # 错误体体积小，读出后才能提取上游错误信息
                raise_for_upstream(response, "生成图片下载失败")
            declared = response.headers.get("Content-Length") or ""
            if declared.isdigit() and int(declared) > MAX_ASSET_BYTES:
                raise too_large
            async for chunk in response.aiter_bytes():
                received += len(chunk)
                if received > MAX_ASSET_BYTES:
                    raise too_large
                chunks.append(chunk)
        return b"".join(chunks), (response.headers.get("Content-Type") or "")

    content, content_type = await _download_limited()
    if not content:
        raise too_large
    mime = sniff_image_mime(content) or sniff_image_mime(content, content_type)
    extension = IMAGE_MIME_EXTENSIONS.get(mime, "png")  # [R14] 魔数优先、声明兜底
    filename = f"generated_{uuid.uuid4().hex[:10]}.{extension}"
    output_dir = project_assets(project_id) / "output" if project_id else ASSET_DIR / "output"
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / filename
    atomic_write_bytes(output_path, content)  # [R14] tmp+replace 原子写
    return f"/api/projects/{project_id}/assets/output/{filename}" if project_id else f"/api/assets/output/{filename}"

# [R-30] `normalize_image_url` 已迁至 upstream/adapt.py（见文件顶部 import)


def _encode_reference_image(path: Path, max_size: int) -> str:
    """同步的「解码 → 重采样 → 编码 base64」——**必须**经 `asyncio.to_thread` 调用。

    [C-01] 这段原本直接写在 `convert_reference_to_data_url`（async）里，一次请求最多
    16 张参考图，每张数百毫秒的纯 CPU 工作把整个事件循环按住：所有并发请求、SSE 心跳、
    任务轮询一起停摆。本项目「后端即整个应用」，等于界面冻结。项目已有 `to_thread`
    惯例（persist / prune / tkinter 选择器共 5 处），这里属**漏用**。

    拆成同步函数是为了让 `to_thread` 有干净的边界：它只碰文件与内存，不读全局状态。
    """
    from PIL import Image
    from io import BytesIO
    with Image.open(path) as img:
        img.load()
        if max(img.size) > max_size:
            img.thumbnail((max_size, max_size), Image.LANCZOS)
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGB")
        buffer = BytesIO()
        format_name = "PNG" if img.mode == "RGBA" else "JPEG"
        img.save(buffer, format=format_name, quality=88 if format_name == "JPEG" else None)
        mime = "image/png" if format_name == "PNG" else "image/jpeg"
        return f"data:{mime};base64,{base64.b64encode(buffer.getvalue()).decode('ascii')}"


async def convert_reference_to_data_url(ref_url: str, max_size: int = 1536, project_id: Optional[str] = None):
    """将本地参考图转换为 data URL。

    R-08 安全约束：只接受本机资源（/api/... 路径）与已内联的 ``data:`` URL。
    远程 http(s) URL 拒绝——参考图 URL 会被原样转发给上游图片服务，
    透传任意远程地址等于把「让上游去抓取哪个 URL」的控制权交出去，
    既构成对内网的探测信道，也可能被用来把本地元数据带出带外。

    拒绝一律**抛 400 而不是返回空串**：调用方都用 ``if data_url:`` 静默过滤，
    返回空串会让用户看到「参考图莫名不生效」，安全限制不该以静默降级为代价。
    唯一保留返回空串的情形是「本地文件已不存在」——那属于历史数据漂移，
    让任务继续跑比让它失败更合理。
    """
    if not ref_url:
        return ""
    if ref_url.startswith("data:"):
        if not normalize_image_url(ref_url):
            raise HTTPException(status_code=400, detail=f"参考图不是有效的内联图片（需为 image/* 的 base64 data URL，且不超过 {MAX_ASSET_MB}MB）")
        return ref_url
    if ref_url.startswith(("http://", "https://")):
        logger.warning("拒绝将远程参考图 URL 转发给上游图片服务（潜在带外外传/探测信道）: %s", ref_url[:200])
        raise HTTPException(status_code=400, detail="参考图不支持远程地址，请先保存为本地资源后再使用")
    if ref_url.startswith("/api/projects/"):
        parts = ref_url.split("/")
        if len(parts) < 7:
            raise HTTPException(status_code=400, detail="参考图地址无效")
        path = asset_path(parts[5], parts[6], parts[3])
    elif ref_url.startswith("/api/assets/"):
        parts = ref_url.split("/")
        if len(parts) < 5:
            raise HTTPException(status_code=400, detail="参考图地址无效")
        path = asset_path(parts[3], parts[4])
    else:
        raise HTTPException(status_code=400, detail="参考图地址无效")

    if not path.is_file():
        logger.warning(f"参考图文件不存在: {path}")
        return ""

    try:
        # [C-01] 解码/重采样/编码是纯 CPU 阻塞操作，必须离开事件循环
        return await asyncio.to_thread(_encode_reference_image, path, max_size)
    except ImportError as error:
        raise HTTPException(status_code=500, detail="当前环境缺少 Pillow，无法处理参考图") from error
    except (OSError, ValueError) as error:
        logger.error(f"图片转换失败: {path}, 错误: {error}")
        return ""

# [R-30] `classify_upstream_model` 已迁至 upstream/adapt.py（见文件顶部 import)


@app.post("/api/settings/platforms/{platform_id}/fetch-models")
async def fetch_platform_models(platform_id: str, draft: Optional[PlatformValidationDraft] = None):
    """从上游 OpenAI 兼容接口拉取 /v1/models 列表"""
    base_url, api_key = resolve_platform_validation_draft(platform_id, draft)
    
    # 构建 /v1/models 端点
    models_url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"
    
    try:
        response = await app.state.http_client.get(
            models_url,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            timeout=PROBE_TIMEOUT,
        )
        if response.status_code == 401:
            raise HTTPException(status_code=401, detail="API Key 无效或已过期")
        if response.status_code == 403:
            raise HTTPException(status_code=403, detail="API Key 无权限访问模型列表")
        if response.status_code >= 400:
            # [P0-9] 上游响应正文只写日志（可能含内网信息），不回带调用方
            logger.error("[P0-9] 拉取模型列表失败 status=%s body=%s", response.status_code, mask_secrets(response.text)[:500])
            raise HTTPException(
                status_code=response.status_code,
                detail=f"上游服务返回错误（HTTP {response.status_code}）"
            )
        data = response.json()
        items = data.get("data") if isinstance(data, dict) else None
        if not items and isinstance(data, dict):
            items = data.get("models") or data.get("list") or []
        if not isinstance(items, list):
            items = []
        models = []
        for item in items:
            if isinstance(item, str):
                model_id = item
            elif isinstance(item, dict):
                model_id = item.get("id") or item.get("name") or item.get("model")
            else:
                model_id = None
            if model_id:
                models.append(str(model_id))
        models = sorted(set(models))
        grouped = {"image": [], "text": [], "video": []}
        for model_id in models:
            grouped[classify_upstream_model(model_id)].append(model_id)
        return {
            "ok": True,
            "allModels": models,
            "imageModels": grouped["image"],
            "textModels": grouped["text"],
            "videoModels": grouped["video"],
            "total": len(models),
            "message": f"成功拉取 {len(models)} 个模型"
        }
            
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="连接超时，请检查网络或请求地址")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到上游服务，请检查请求地址")
    except Exception as e:
        # [R-1] httpx 异常字符串常带完整 URL（如 ConnectError: ... url='https://user:pass@host'），
        # 直接回带会绕过脱敏把 baseURL 里的凭据交给调用方 → 先过 mask_secrets。
        raise HTTPException(status_code=500, detail=f"拉取失败：{mask_secrets(str(e))[:200]}")


def _same_hostname(left: str, right: str) -> bool:
    """判断两个 URL 是否指向同一主机名（不看协议）。草稿不带协议时 hostname 为空 → 恒 False。"""
    left_host = (urlparse(left).hostname or "").lower()
    right_host = (urlparse(right).hostname or "").lower()
    return bool(left_host) and left_host == right_host


def _is_https_downgrade(draft: str, saved: str) -> bool:
    """[R-4] 已保存 https、草稿改成 http —— 真实密钥会经明文 HTTP 发出，必须拦。

    只拦「降级」不拦「升级」：http→https 是同一主机、更安全的协议，复用密钥不产生新的接收方，
    放行可以少一次「请重新填写 API Key」的误伤。端口不比较，保持既有「同主机可复用」的行为。
    """
    saved_scheme = (urlparse(saved).scheme or "").lower()
    draft_scheme = (urlparse(draft).scheme or "").lower()
    return saved_scheme == "https" and draft_scheme == "http"


def resolve_platform_validation_draft(platform_id: str, draft: Optional[PlatformValidationDraft]):
    settings = load_settings(SETTINGS_FILE)
    platform = next((item for item in settings.get("platforms", []) if item.get("id") == platform_id), None)
    if platform_id == "translation":
        platform = settings.get("translationPlatform")
    saved_base = str((platform or {}).get("baseURL") or "").strip().rstrip("/")
    draft_base = draft.baseURL if draft and draft.baseURL is not None else None
    base_url = str(draft_base if draft_base is not None else saved_base).strip().rstrip("/")
    draft_key = (draft.apiKey or "").strip() if draft and draft.apiKey else ""
    # [P0-9/F-03][R-4] 草稿指定了地址且没带密钥时，只有「同域名」才允许回退已保存的真实密钥：
    #   ① 不同域名 → 拒绝（否则「只改 baseURL」就能把密钥发到任意主机）
    #   ② 同域名但 https→http 降级 → 拒绝（密钥会以明文发出）
    #   ③ 同域名同协议 / http→https 升级 → 放行（正常「验证地址」流程，前端只回传 baseURL 不带密钥）
    # 三条文案各自指向真正的原因，用户照着改就能过。
    if draft_base is not None and not draft_key:
        if not str(draft_base).strip().startswith(("http://", "https://")):
            # 草稿没写协议（用户直接输 api.x.com，前端不做补全）：真正的问题是地址无效，
            # 别用「目标地址不同」把用户引去查没改过的域名。
            raise HTTPException(status_code=400, detail="请输入有效的请求地址（需以 http:// 或 https:// 开头）和 API Key")
        if not _same_hostname(draft_base, saved_base):
            raise HTTPException(status_code=400, detail="目标地址与已保存平台不同，请填写该地址对应的 API Key 后再验证")
        if _is_https_downgrade(draft_base, saved_base):
            # 域名没变、只把 https 改成 http：文案必须点明协议，否则用户会去查拼写。
            raise HTTPException(status_code=400, detail="协议从 https 降为 http，密钥会以明文发出，请改用 https 或重新填写该平台的 API Key 后再验证")
    api_key = str(draft_key or (platform or {}).get("apiKey") or "").strip()
    if not base_url.startswith(("http://", "https://")) or not api_key:
        raise HTTPException(status_code=400, detail="请输入有效的请求地址和 API Key")
    # [R-13] 与 resolve_* 同一道收口：本机解不开的密文（换机恢复 / DPAPI 失效 / .key 不匹配）
    # 不能当 Bearer 发出去，否则用户在「检测协议 / 验证连接」里看到的是上游 401 而不是
    # 「请重新填写密钥」——这正是 R-13 想消除的体验。
    _ensure_key_decryptable(api_key, str((platform or {}).get("name") or "该平台"))
    return base_url, api_key


@app.post("/api/settings/platforms/{platform_id}/detect-protocol")
async def detect_platform_protocol(platform_id: str, draft: Optional[PlatformValidationDraft] = None):
    base_url, api_key = resolve_platform_validation_draft(platform_id, draft)

    api_root = base_url if base_url.endswith("/v1") else f"{base_url}/v1"
    headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
    try:
        task_response = await app.state.http_client.get(
            f"{api_root}/tasks/healthcheck_probe_do_not_submit",
            headers=headers,
            timeout=PROBE_TIMEOUT,
        )
        try:
            task_body = task_response.json()
        except Exception:
            task_body = {}
        error = task_body.get("error") if isinstance(task_body, dict) else None
        error_message = str(error.get("message") if isinstance(error, dict) else error or "").lower()
        if task_response.status_code == 400 and "invalid task id" in error_message:
            return {"ok": True, "protocol": "apimart", "message": "已识别为 APIMart 异步协议"}
        if task_response.status_code in {401, 403}:
            raise HTTPException(status_code=task_response.status_code, detail="API Key 无效或无权访问任务接口")
        models_response = await app.state.http_client.get(
            f"{api_root}/models",
            headers=headers,
            timeout=PROBE_TIMEOUT,
        )
        if models_response.status_code in {401, 403}:
            raise HTTPException(status_code=models_response.status_code, detail="API Key 无效或无权访问模型接口")
        if models_response.status_code < 400:
            return {"ok": True, "protocol": "openai", "message": "已识别为 OpenAI 直连协议"}
        raise HTTPException(status_code=400, detail="未识别到可用的 APIMart 或 OpenAI 协议")
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="协议验证超时")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到上游服务")


@app.post("/api/settings/platforms/{platform_id}/test-connection")
async def test_platform_connection(platform_id: str, draft: Optional[PlatformValidationDraft] = None):
    base_url, api_key = resolve_platform_validation_draft(platform_id, draft)
    models_url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url}/v1/models"
    try:
        response = await app.state.http_client.get(
            models_url,
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
            timeout=PROBE_TIMEOUT,
        )
        if response.status_code in {401, 403}:
            raise HTTPException(status_code=response.status_code, detail="API Key 无效或无权访问模型接口")
        if response.status_code >= 400:
            raise HTTPException(status_code=400, detail=f"模型接口不可用（HTTP {response.status_code}）")
        data = response.json()
        items = data.get("data") if isinstance(data, dict) else []
        if not isinstance(items, list) and isinstance(data, dict):
            items = data.get("models") or data.get("list") or []
        return {"ok": True, "modelCount": len(items) if isinstance(items, list) else 0, "message": "地址和 API Key 验证通过"}
    except HTTPException:
        raise
    except httpx.TimeoutException:
        raise HTTPException(status_code=504, detail="地址验证超时")
    except httpx.ConnectError:
        raise HTTPException(status_code=503, detail="无法连接到上游服务")


# 统一文本生成协议
@app.post("/api/generate/text")
async def generate_text(request: TextGenerateRequest):
    platform = resolve_text_platform(request, load_settings(SETTINGS_FILE))
    if request.imageUrls:
        # 转换本地图片 URL 为 data URL
        image_urls = []
        for index, image_url in enumerate(request.imageUrls, start=1):
            original_url = image_url.strip()
            if original_url.startswith(("/api/assets/", "/api/projects/")):
                image_url = await convert_reference_to_data_url(original_url, project_id=request.projectId)
            elif original_url.startswith("data:"):
                image_url = normalize_image_url(original_url)
            else:
                # [R-08] 远程地址不再透传给上游（此前走 else 直通，等于把「让上游抓取哪个
                # 地址」的控制权交出去：内网探测 / 带外外传信道）。
                image_url = ""
            if not image_url:
                raise HTTPException(status_code=400, detail=f"第 {index} 张图片地址无效、不支持远程地址或图片超过 {MAX_ASSET_MB}MB")
            image_urls.append(image_url)
        return {"success": True, "text": await request_openai_vision(platform, request.model, image_urls, request.prompt)}
    else:
        return {"success": True, "text": await request_openai_text(platform, request.model, request.prompt)}


# ==================== [R-31] 两类任务共用的 JobStore ====================
# 图片生成与 Agent 对话的任务存储原先各写一遍 read / write / persist / prune / public /
# reindex，逻辑同构、只差几处参数。合并后实现只剩一份，不会再出现「改了生成侧、忘了
# Agent 侧」这类分叉。收进构造参数的差异：文件名（含旧名回退）、TTL、公开字段排除集、
# 正反向索引、内存表。
#
# 刻意**没有**塞进类里的差异 —— 硬塞只会让每个方法长出 if，反而更绕：
# - persist 的合并范围：生成侧写「本项目全部在内存里的 job」，Agent 侧只写当前这一个
#   job。两边都通过 `merge_and_write` 的 overlay 回调表达，类本身不知道这个差别。
# - 过期清理的触发方式：两侧都挂在 GC 周期任务上（[H-05] 补齐 Agent 侧；此前只有生成侧
#   有周期清理，Agent 侧仅靠「写入时顺带剔除」，导致不再被写入的旧 job 永久驻留）。
#   `_job_gc_loop` 对两个 store 对称调用 `prune_all`。
# - 重启恢复：生成侧续接 apimart 在途任务，Agent 侧一律标 interrupted —— 语义毫不相干，
#   留在 main 里各自实现（`restore_generation_jobs` / `restore_agent_chat_jobs`）。

# [R-37] 旧名 `agent-tasks.json` 与 Agent 对话的 `agent-chat-tasks.json` 只差一个词，
# 排障时极易误判；改名为 `image-tasks.json`，读取并入旧名、写入后清旧名完成迁移
#（并集而非单纯回退的理由见 `JobStore.read`）。
GENERATION_STORE_NAME = "image-tasks.json"
LEGACY_GENERATION_STORE_NAME = "agent-tasks.json"
AGENT_CHAT_STORE_NAME = "agent-chat-tasks.json"


class JobStore:
    """一类任务的持久化存储：一个 JSON 文件 + 反向/正向两张索引 + 一份内存表。

    `generation_store` / `agent_chat_store` 两个实例共享这里的全部实现，差异只在构造参数。
    """

    def __init__(
        self,
        *,
        filename: str,
        ttl: float,
        public_exclude: frozenset,
        cache: Dict[str, Any],
        job_to_project: Dict[str, str],
        project_to_jobs: Dict[str, set],
        legacy_filenames: tuple = (),
    ):
        self.filename = filename
        self.ttl = ttl
        self.public_exclude = public_exclude
        self.cache = cache
        self.job_to_project = job_to_project  # 反向索引 job_id -> project_id
        self.project_to_jobs = project_to_jobs  # [R-17] 正向索引 project_id -> set(job_id)
        # [R-37] 旧文件名。Agent 侧从未改过名，传空元组即可 —— 读写路径上不必为
        # 「有没有旧名」分叉。
        self.legacy_filenames = legacy_filenames

    # -- 路径 -------------------------------------------------------------
    def path(self, project_id: str) -> Path:
        return _project_path(project_id) / self.filename

    def _legacy_paths(self, project_id: str):
        base = _project_path(project_id)
        return [base / name for name in self.legacy_filenames]

    # -- 读 ---------------------------------------------------------------
    def read(self, project_id: str) -> Dict[str, Any]:
        """读取本项目任务存储；旧名文件是**补充**而非单纯回退。

        [R-37] 新旧文件并存时（迁移中途崩溃、手工拷过目录）取**并集**，同 id 以新名为准：
        写入成功后旧名会被清掉，只在新名缺失时才回退旧名会让旧名独有的 job 永久消失。
        """
        store = _read_job_store_file(self.path(project_id))
        for legacy in self._legacy_paths(project_id):
            if not legacy.is_file():
                continue
            for job_id, job in _read_job_store_file(legacy).items():
                store.setdefault(job_id, job)
        return store

    # -- 写 ---------------------------------------------------------------
    async def write(self, project_id: str, jobs: Dict[str, Any]) -> None:
        """[R-16] 序列化与写盘移出事件循环；[R-17] 索引维护走正向索引。

        前置条件：`jobs` 必须已合并过磁盘旧数据，否则旧名文件里独有的 job 会随着下面
        对旧名的清理永久消失。两个调用方都先走 `read` 读盘合并，满足该前提。

        [M-02] 这条前置条件此前**只写在 docstring 里**，没有任何代码约束 —— 任何新调用点
        传一个没读过盘的 dict，旧名独有的 job 就静默没了（正是 R-37 做"取并集"要防的事）。
        现在清旧名前先比对一次：发现没合并全就**跳过清理**并告警 —— 宁可留着一个旧文件，
        也不能让 job 悄无声息地消失。
        """
        await asyncio.to_thread(_write_jobs_file, self.path(project_id), jobs)
        _sync_job_index(self.job_to_project, self.project_to_jobs, project_id, jobs)
        for legacy in self._legacy_paths(project_id):
            if not self._legacy_fully_merged(legacy, jobs):
                logger.warning(
                    "[M-02] 旧名文件 %s 里仍有 job 未并入本次写入，跳过清理以避免数据丢失",
                    legacy.name,
                )
                continue
            self._clear_legacy(legacy)

    @staticmethod
    def _legacy_fully_merged(legacy: Path, jobs: Dict[str, Any]) -> bool:
        """[M-02] 旧名文件里的每个 job 是否都在 `jobs` 里。

        这里**刻意不用** `_read_job_store_file`：那个函数遇到损坏文件会隔离（副作用），
        而本函数只是写盘路径上的一道护栏，不该顺手改动磁盘。读不出来一律按"未合并"处理，
        保守地跳过清理。
        """
        if not legacy.is_file():
            return True  # 没有旧文件，不存在丢数据的可能
        try:
            legacy_store = json.loads(legacy.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False
        if not isinstance(legacy_store, dict):
            return False
        return all(job_id in jobs for job_id in legacy_store)

    @staticmethod
    def _clear_legacy(legacy: Path) -> None:
        if not legacy.is_file():
            return
        try:
            legacy.unlink()
        except FileNotFoundError:
            pass  # 并发写者已经清掉了，不算失败
        except OSError:
            # 清不掉不影响正确性（读取优先新名），下个周期再试
            logger.warning("[R-37] 旧任务文件 %s 清理失败，将在下次写入时重试", legacy.name)
        else:
            # [R-37] 成功路径也要留痕：此前只在失败时 warning，排障时无法知道迁移是否发生过
            logger.info("[R-37] 已迁移旧任务文件 %s", legacy.name)

    # -- 过期 -------------------------------------------------------------
    def drop_expired(self, store: Dict[str, Any]) -> Dict[str, Any]:
        """剔除已过期的 job；在途（generating）与 completedAt 无法解析的脏记录一律保留
        （理由见 `job_expired`：宁可留一条脏记录，也不该悄悄丢掉用户的任务历史）。"""
        cutoff = time.time() - self.ttl
        return {
            key: value for key, value in store.items()
            if isinstance(value, dict) and (value.get("status") == "generating" or not job_expired(value, cutoff))
        }

    # -- 读-改-写 ---------------------------------------------------------
    async def merge_and_write(self, project_id: str, overlay) -> None:
        """把 `overlay(store)` 的改动并入磁盘快照后整体写回。

        [R-16] 「读盘 -> 合并 -> 写盘 -> 同步索引」必须整段持锁，否则同项目并发 persist
        会各自基于陈旧快照写出、互相覆盖（详见 `_job_store_lock` 注释）。
        """
        async with _job_store_lock(project_id):
            store = self.drop_expired(await asyncio.to_thread(self.read, project_id))
            overlay(store)
            await self.write(project_id, store)

    async def prune_all(self) -> None:
        """遍历项目目录清理过期任务（生成侧的 GC 周期任务调用）。

        [R-09] 逐项目隔离异常：此前一条脏记录会让整个 GC 抛出并永久终止，此后**所有**
        项目的任务文件都不再被清理、无限增长。
        """
        for project_id in _iter_project_ids():
            try:
                # [R-16] 与 persist 共用同一把项目锁：否则 GC 可能基于「读到陈旧 store」
                # 的快照把并发写入的新 job 覆盖掉。
                async with _job_store_lock(project_id):
                    store = await asyncio.to_thread(self.read, project_id)
                    pruned = self.drop_expired(store)
                    # 无变化就不写盘，避免每个 GC 周期都重写一遍文件
                    if pruned != store:
                        await self.write(project_id, pruned)
            except (OSError, ValueError, TypeError):
                # 只吞「数据坏了 / 磁盘写不了」这类预期内失败；收窄捕获面，避免把实现 bug
                # （AttributeError / NameError 等）也一起吞进日志里难以发现。
                logger.exception("[R-09] 清理项目任务存储失败，跳过该项目: %s", project_id)

    # -- 读回 / 脱敏 -------------------------------------------------------
    def load(self, job_id: str):
        job = self.cache.get(job_id)
        return job if job else load_persisted_job(job_id, self.job_to_project, self.cache, self.read)

    # [M-03] job 的已知字段全集。**只用于 fail-open 提醒，不参与过滤** —— 见 public()。
    # 新增字段时请同步更新这里，否则 public() 会持续告警（这是刻意的：提醒你去想清楚
    # 这个新字段该不该出现在对前端的响应里）。
    KNOWN_FIELDS = frozenset({
        # 两类任务共有
        "jobId", "projectId", "status", "request", "startedAt", "completedAt", "error",
        # 图片生成任务
        "success", "images", "upstreamTasks", "result", "count",
        # Agent 对话任务
        "reply", "operations", "model", "interruptedAt",
    })

    def public(self, job: Dict[str, Any]) -> Dict[str, Any]:
        # [M-03] 黑名单式排除是 **fail-open**：，将来往 job 里加任何字段都会默认出现在
        # 对前端的响应里，而排除集不会提醒任何人（上游请求头、apiKey 快照、内部重试计数
        # 都可能这样漏出去）。
        # 这里刻意**不改语义**（改白名单会改变 Agent 侧行为），只在出现未知字段时告警，
        # 让"忘了加进排除集"这件事可观测，而不是等它在某个响应里被发现。
        unknown = set(job) - self.KNOWN_FIELDS
        if unknown:
            logger.warning("[M-03] job 出现了未知字段，将默认对外公开: %s", sorted(unknown))
        return {key: value for key, value in job.items() if key not in self.public_exclude}


def _iter_project_ids():
    """遍历项目目录下的合法 project_id。

    [R-37] 按**目录**遍历而不是按文件名 glob：新旧文件名由各自 store 的 `legacy_filenames`
    统一回退处理，两个名字各自 glob 会让同一个项目被处理两次。

    ⚠️ 前提（[M1] 相对旧实现是**收紧**）：这里只认目录名为 32 位十六进制的目录，
    而 Agent 侧旧实现是按 `*/agent-chat-tasks.json` glob —— 只要有任务文件的目录都会
    被遍历。差别在于：**目录名不规范但确实存了任务文件的项目，现在会被跳过**。
    项目目录一律由 `_project_id()` 生成（32 位 hex），所以正常数据不受影响；若将来
    出现手工拷入的非规范目录且里面有任务文件，需要在这里放宽过滤，而不是改调用方。
    """
    if not PROJECTS_DIR.is_dir():
        return
    # [M-04] `iterdir()` 是惰性迭代器：目录在迭代过程中被删除/替换、或权限变化，
    # 都会在 for 中途抛 OSError（`is_dir()` 同理）。本函数是 4 个入口的唯一来源
    # （prune_all / reindex_job_stores / 两个 restore_*），而它们的 for 都在各自
    # try 之外 —— 异常会一路冒泡到 lifespan（启动失败）或 set_data_dir 路由（500）。
    # 这里一次求值并兜住：读不到的项目本次跳过，好过整个应用起不来。
    try:
        entries = list(PROJECTS_DIR.iterdir())
    except OSError as error:
        logger.warning("[M-04] 项目目录不可读，本次跳过遍历: %s (%s)", PROJECTS_DIR, error)
        return
    for project_dir in entries:
        try:
            if project_dir.is_dir() and re.fullmatch(r"[a-f0-9]{32}", project_dir.name):
                yield project_dir.name
        except OSError:
            # 单个目录不可读不该拖垮其余项目
            continue


# [R-37] 两类任务的 TTL 已经是两个独立常量（值暂同），各自传给自己的 store；
# 调整某一类任务的生命周期时不必再去分辨哪些调用点属于哪一类。
generation_store = JobStore(
    filename=GENERATION_STORE_NAME,
    ttl=GENERATION_JOB_TTL,
    # 比 Agent 侧多排 `upstreamTasks`：那是上游任务号，不该出现在对外的任务视图里
    public_exclude=frozenset({"request", "upstreamTasks", "projectId"}),
    cache=generation_jobs,
    job_to_project=generation_job_projects,
    project_to_jobs=GENERATION_JOB_INDEX,
    legacy_filenames=(LEGACY_GENERATION_STORE_NAME,),
)

agent_chat_store = JobStore(
    filename=AGENT_CHAT_STORE_NAME,
    ttl=AGENT_CHAT_JOB_TTL,
    public_exclude=frozenset({"request", "projectId"}),
    cache=agent_chat_jobs,
    job_to_project=agent_chat_job_projects,
    project_to_jobs=AGENT_CHAT_JOB_INDEX,
)


def _read_job_store_file(path: Path):
    """读一个任务文件；不存在返回空 store，**损坏则隔离保留现场**。

    [R-31] 两类 store 共用（原先只有生成侧有这个函数，Agent 侧是内联重复的一遍）。

    [M-01] 此前「不是合法 JSON / 不是对象」一律静默当成空 store，而调用方随后会用这份
    空 store 覆盖原文件 —— 损坏的任务数据**不可恢复且不留任何痕迹**。现在与 project.json
    的处理保持一致：先隔离保留现场（改名为 .corrupt-<时间戳>），再返回空 store，
    让应用能照常启动，同时数据仍可从隔离文件里捞回来。
    """
    if not path.is_file():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        # 读不动或解析不了都当损坏处理；只打日志不隔离的话，下一次写入就会把它覆盖掉
        logger.error("[M-01] 任务文件损坏，已隔离保留现场: %s (%s)", path.name, error)
        quarantine_corrupt_file(path)
        return {}
    if not isinstance(payload, dict):
        logger.error("[M-01] 任务文件不是对象，已隔离保留现场: %s", path.name)
        quarantine_corrupt_file(path)
        return {}
    return payload


def _write_jobs_file(path: Path, jobs: Dict[str, Any]) -> None:
    """序列化 + 原子写，整体作为**一个**任务交给线程池。

    拆成两次 to_thread 会多一次线程切换，而 CPU（json.dumps）与 IO（写盘）本来就串行，
    合并即可。注意收益主要来自 IO（write_text 会释放 GIL）：纯 CPU 的 json.dumps 仍要
    在线程里持 GIL 跑完，所以这里换来的是「事件循环不被阻塞」，不是「序列化不再占 CPU」。

    不写 indent：image-tasks.json / agent-chat-tasks.json 是机器读写的运行态文件，
    缩进只增加体积与序列化耗时（人看的项目文件 project.json 保留缩进）。
    """
    atomic_write_text(path, json.dumps(jobs, ensure_ascii=False, separators=(",", ":")))  # [P0-4] 唯一 tmp 原子写


async def persist_agent_chat_job(job_id: str):
    """[R-31] 与生成侧 persist 的唯一差别：只把**这一个** job 并入 store。

    生成侧写的是「本项目全部在内存里的 job」（见 `persist_generation_job`）。差别通过
    `merge_and_write` 的 overlay 回调表达，其余步骤共用 `JobStore` 的同一份实现。
    """
    job = agent_chat_jobs.get(job_id)
    project_id = str(job.get("projectId") or "") if job else ""
    if not job or not project_id:
        return

    def overlay(store):
        store[job_id] = _snapshot_job(job)

    await agent_chat_store.merge_and_write(project_id, overlay)


def load_persisted_job(job_id: str, index: Dict[str, str], cache: Dict[str, Any], read_store):
    """借助 job_id -> project_id 索引读取单个任务的持久化记录，只读一个文件"""
    project_id = index.get(job_id)
    if not project_id:
        return None
    job = read_store(project_id).get(job_id)
    if not isinstance(job, dict):
        index.pop(job_id, None)
        return None
    cache[job_id] = job
    return job


async def request_agent_with_fallback(request: AgentChatRequest):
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
        try:
            text_request = TextGenerateRequest(projectId=request.projectId, platformId=platform_id, model=model, prompt=request.message)
            platform = resolve_text_platform(text_request, load_settings(SETTINGS_FILE))
            attempt = request.model_copy(update={"platformId": platform_id, "model": model}) if hasattr(request, "model_copy") else request.copy(update={"platformId": platform_id, "model": model})
            result = await request_openai_agent(platform, attempt)
            return {**result, "model": {"platformId": platform_id, "model": model}}
        except HTTPException as error:
            last_error = error
    if last_error:
        raise last_error
    raise HTTPException(status_code=400, detail="没有可用的 Agent 文本模型")


async def run_agent_chat_job(job_id: str, request: AgentChatRequest):
    try:
        agent_chat_jobs[job_id]["result"] = await request_agent_with_fallback(request)
        agent_chat_jobs[job_id]["status"] = "success"
    except asyncio.CancelledError:
        if agent_chat_jobs[job_id].get("status") == "cancelled":
            agent_chat_jobs[job_id].update({"error": "任务已取消", "completedAt": time.time()})
        else:
            agent_chat_jobs[job_id]["interruptedAt"] = time.time()
        raise
    except Exception as error:
        agent_chat_jobs[job_id].update({
            "status": "error",
            "error": _job_error_text(error),
        })
    finally:
        if agent_chat_jobs[job_id].get("status") != "generating":
            agent_chat_jobs[job_id]["completedAt"] = time.time()
        # [R-16] 与 generation 侧对齐：写盘失败只记日志。否则 persist 抛出的异常会替换掉
        # 在途异常（CancelledError / 正常结果），并让下面的 pop 永不执行 —— 任务句柄常驻，
        # active_job_count() 虚高，取消路径还会对着已结束的任务对象操作。
        try:
            await persist_agent_chat_job(job_id)
        except Exception as write_error:
            logger.error(f"finally块写盘失败 job={job_id}: {write_error}")
        agent_chat_tasks.pop(job_id, None)


async def restore_agent_chat_jobs():
    for project_id in _iter_project_ids():
        for job_id, job in agent_chat_store.read(project_id).items():
            if not isinstance(job, dict) or job.get("status") != "generating":
                continue
            agent_chat_jobs[job_id] = job
            job.update({
                "status": "interrupted",
                "error": "后端已重启，未完成的 Agent 任务不会自动重新执行，请手动重试",
                "completedAt": time.time(),
            })
            # [R-16] 单条隔离：写盘失败（磁盘满/只读）不应中断整个恢复循环，
            # 否则其余项目/任务的 interrupted 标记全部落不了盘，重启后又显示「进行中」。
            try:
                await persist_agent_chat_job(job_id)
            except Exception as write_error:
                logger.error(f"恢复 Agent 任务写盘失败 job={job_id}: {write_error}")


# [R-38] Agent 对话路由已迁移至 api/agent.py（被注释的旧签名已删除，迁移记录由 git 承载）


def strip_prompt_layout_directives(text: str) -> str:
    return re.sub(r"[^，。；;]*(?:比例|横版|竖版|横向|纵向|构图)[^，。；;]*[，。；;]?", "", text).strip()


@app.post("/api/translate-optimize")
async def translate_optimize(request: TranslateOptimizeRequest):
    platform, model = resolve_translation_platform(load_settings(SETTINGS_FILE))
    if request.action == "translate":
        system_prompt = """你是翻译助手。根据输入内容的主要语言和语义判断合适的目标语言：中文通常译为英文，英文和其他语言通常译为中文；中英文混合内容由你自行判断最自然、最有用的目标语言。保留原意、格式、专有名词和必要的换行。只输出翻译结果，不要解释。"""
    else:
        system_prompt = """你是文本与 AI 生图提示词专家。根据输入内容判断最佳优化方式：普通文本应润色得更清晰、自然、精炼并保留原意；涉及画面、风格、主体或创作意图的内容应扩写为具体、连贯、可直接用于 AI 生图的提示词。不得输出画幅比例、横竖版方向或构图说明。只输出优化结果，不要解释。"""
    text = await request_text_with_fallback(platform, request.text, system_prompt, model)
    return {"success": True, "text": text if request.action == "translate" else strip_prompt_layout_directives(text)}


def _read_image_size(path: Path):
    """同步读取图片像素尺寸——**必须**经 `asyncio.to_thread` 调用（理由同 `_encode_reference_image`）。"""
    from PIL import Image
    with Image.open(path) as image:
        return image.size


async def generated_image_dimensions(url: str, project_id: Optional[str], width: int, height: int):
    """[C-01] 从产物文件读回真实像素尺寸。

    `Image.open` 虽是惰性打开（只读文件头、不解码），但仍是一次**同步文件 I/O**，
    在 async 路径上直接调用会短暂阻塞事件循环；`count` 张图并发生成时会重复发生。
    与参考图处理一并收口到 `to_thread`。
    """
    try:
        output_dir = project_assets(project_id) if project_id else ASSET_DIR
        path = output_dir / "output" / Path(unquote(url.rsplit("/", 1)[-1])).name
        return await asyncio.to_thread(_read_image_size, path)
    except (OSError, ValueError):
        return width, height


# 统一图片生成协议
async def generate_image_result(request: ImageGenerateRequest, on_image=None, on_task=None, resume_tasks=None, completed_images=None):
    platform = resolve_image_platform(request, load_settings(SETTINGS_FILE))
    protocol = platform.get("protocol", "openai")

    reference_images = []
    for ref_url in request.referenceImages:
        # [R-08] 安全拒绝（远程地址 / 非法内联图 / 地址无效）会抛 400，不再静默丢弃；
        # 只有「本地文件已不存在」仍返回空串并跳过（历史数据漂移，不该让任务直接失败）。
        data_url = await convert_reference_to_data_url(ref_url, project_id=request.projectId)
        if data_url:
            reference_images.append(data_url)

    async def generate_one(index):
        existing = (completed_images or {}).get(index)
        if existing:
            return existing
        started_at = time.monotonic()
        if protocol == "openai":
            openai_image = await request_openai_image(
                platform, request.model, request.prompt, request.width, request.height, request.quality, reference_images, request.size
            )
            local_url = save_base64_image_to_output(openai_image["value"], request.projectId) if openai_image["type"] == "b64" else await download_image_to_output(openai_image["value"], request.width, request.height, request.projectId)
        else:
            apimart_size, apimart_resolution = convert_size_to_apimart(request.width, request.height)
            task_id = (resume_tasks or {}).get(str(index)) or (resume_tasks or {}).get(index)
            if not task_id:
                task_id = await submit_apimart_task(
                    platform,
                    request.model,
                    request.prompt,
                    request.width,
                    request.height,
                    apimart_resolution,
                    reference_images,
                    request.size or apimart_size,
                )
                if on_task: await on_task(index, task_id)
            remote_url = await poll_apimart_task(platform, task_id)
            local_url = await download_image_to_output(remote_url, request.width, request.height, request.projectId)

        output_width, output_height = await generated_image_dimensions(local_url, request.projectId, request.width, request.height)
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
        first_error = next((item for item in completed if isinstance(item, Exception)), None)
        raise first_error if first_error is not None else HTTPException(status_code=502, detail="图片生成失败")
    return {"success": True, "images": sorted(results, key=lambda image: image["index"]), "failed": failed}


async def persist_generation_job(job_id: str):
    """[R-31] 与 Agent 侧 persist 的差别：写的是「本项目**全部**在内存里的 job」。

    沿用重构前 `write_project_generation_jobs` 的行为，让同项目的兄弟任务一起落盘；
    读盘/过期清理/持锁/写盘/索引同步则与 Agent 侧共用 `JobStore` 的同一份实现。
    """
    job = generation_jobs.get(job_id)
    project_id = str(job.get("projectId") or "") if job else ""
    if not job or not project_id:
        return

    def overlay(store):
        # 这里必须扫内存 `generation_jobs`，不能改走 GENERATION_JOB_INDEX：
        # 正向索引只在**写盘成功后**由 _sync_job_index 登记，而任务刚创建时的第一次
        # persist 还没进索引 —— 只按索引取 job 会让新建任务永远写不进去
        #（索引为空 -> 写出空 store）。
        for other_id, other in generation_jobs.items():
            if isinstance(other, dict) and str(other.get("projectId") or "") == project_id:
                store[other_id] = _snapshot_job(other)

    try:
        await generation_store.merge_and_write(project_id, overlay)
    except Exception as error:
        logger.error(f"写盘失败 job={job_id} project={project_id}: {error}")
        raise


def reindex_job_stores():
    """重建两类任务的正反向索引（启动、切换数据目录、导入/还原项目数据后调用）。

    [R-31] 两类 store 的重建逻辑完全一致，这里一次性遍历项目目录、对两个 store 各做
    一遍；此前是两套各写一段（Agent 侧按文件名 glob、生成侧按目录遍历）。
    """
    for store in (generation_store, agent_chat_store):
        store.job_to_project.clear()
        # [R-17] 正向索引必须同步重建，否则会残留已不存在的 job_id，
        # 让后续差集越算越大，反而退化成原来的 O(N) 行为。
        store.project_to_jobs.clear()
    # 数据目录已切换，此前按 project_id 建的写锁不再对应同一份存储；清掉避免复用到旧锁。
    # 本函数只在启动/切换目录/导入等无在途写入的时机调用。
    _JOB_STORE_LOCKS.clear()
    for project_id in _iter_project_ids():
        for store in (generation_store, agent_chat_store):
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


async def cleanup_generation_jobs():
    cutoff = time.time() - generation_store.ttl
    expired = [
        job_id for job_id, job in generation_jobs.items()
        if isinstance(job, dict) and job_expired(job, cutoff)
    ]
    for job_id in expired:
        generation_jobs.pop(job_id, None)
    await generation_store.prune_all()


async def cleanup_agent_chat_jobs():
    """[H-05] Agent 对话侧的内存表 + 磁盘快照周期清理。

    此前**只有生成侧**挂在 GC 周期任务上：Agent 侧的过期清理仅发生在「该 job 被再次
    写入」时顺带剔除（`persist_agent_chat_job` → `merge_and_write` → `drop_expired`）。
    问题是**已完成且不再被写入**的 job 永远不会触发那次剔除 —— 它同时留在
    `agent_chat_jobs`（内存）与 `agent-chat-tasks.json`（磁盘）里无限增长，
    而且每次重启 `restore_agent_chat_jobs` 会把它们重新读回内存。

    与生成侧完全对称：`job_expired` 对「无 completedAt / 时间戳解析不了」的记录一律
    返回 False（[R-09] 宁可留一条脏记录也不悄悄丢用户历史），所以在途任务不受影响。
    """
    cutoff = time.time() - agent_chat_store.ttl
    expired = [
        job_id for job_id, job in agent_chat_jobs.items()
        if isinstance(job, dict) and job_expired(job, cutoff)
    ]
    for job_id in expired:
        agent_chat_jobs.pop(job_id, None)
    await agent_chat_store.prune_all()


async def _job_gc_loop():
    while True:
        await asyncio.sleep(3600)
        # [H-05] 两侧 store 必须对称清理：只清生成侧会让 Agent 侧的内存表与任务文件
        # 无限增长。两类清理各自 try，一侧失败不影响另一侧（否则生成侧一个脏项目
        # 会让 Agent 侧也永远得不到清理）。
        for label, cleanup in (("生成", cleanup_generation_jobs), ("Agent 对话", cleanup_agent_chat_jobs)):
            try:
                await cleanup()
            except Exception:
                # [R-09] 循环必须活下来：此前一次异常即永久终止，且异常只在 asyncio 任务
                # 结束时打印，等于「静默死亡」—— 之后任务文件无限增长、再无清理。
                logger.exception("[R-09] %s任务 GC 执行失败，将在下个周期重试", label)


def running_job_count():
    return sum(1 for task in (*generation_tasks.values(), *agent_chat_tasks.values()) if task and not task.done())


def ensure_job_slot():
    if running_job_count() >= MAX_RUNNING_JOBS:
        raise HTTPException(status_code=429, detail="同时运行的任务过多，请稍后再试")


async def run_generation_job(job_id: str, request: ImageGenerateRequest, resume_tasks=None):
    try:
        async def add_task(index, task_id):
            generation_jobs[job_id].setdefault("upstreamTasks", {})[str(index)] = task_id
            try:
                await persist_generation_job(job_id)
            except Exception as write_error:
                logger.error(f"写盘失败阻止任务启动 job={job_id} index={index}: {write_error}")
                raise

        async def add_image(image):
            images = generation_jobs[job_id].setdefault("images", [])
            images[:] = [item for item in images if number_or_none(item.get("index")) != number_or_none(image.get("index"))]
            images.append(image)
            try:
                await persist_generation_job(job_id)
            except Exception as write_error:
                logger.error(f"图片写盘失败 job={job_id} image_index={image.get('index')}: {write_error}")

        existing = {int(image["index"]): image for image in generation_jobs[job_id].get("images", []) if isinstance(image, dict) and str(image.get("index", "")).isdigit()}
        result = await generate_image_result(request, add_image, add_task, resume_tasks, existing)
        generation_jobs[job_id].update(result)
        generation_jobs[job_id]["status"] = "success"
    except asyncio.CancelledError:
        if generation_jobs[job_id].get("status") == "cancelled":
            generation_jobs[job_id].update({"success": False, "error": "任务已取消", "completedAt": time.time()})
        else:
            generation_jobs[job_id]["interruptedAt"] = time.time()
        try:
            await persist_generation_job(job_id)
        except Exception as write_error:
            logger.error(f"CancelledError写盘失败 job={job_id}: {write_error}")
        raise
    except Exception as error:
        generation_jobs[job_id].update({
            "success": False,
            "status": "error",
            "error": _job_error_text(error),
        })
    finally:
        if generation_jobs[job_id].get("status") != "generating":
            generation_jobs[job_id]["completedAt"] = time.time()
        try:
            await persist_generation_job(job_id)
        except Exception as write_error:
            logger.error(f"finally块写盘失败 job={job_id}: {write_error}")
        generation_tasks.pop(job_id, None)


def number_or_none(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


async def restore_generation_jobs():
    # [R-37] 遍历项目目录（新旧文件名由 generation_store 的 legacy_filenames 回退处理）
    for project_id in _iter_project_ids():
        # [R-09] 与 prune 一致：单个项目读不出来不能中断整轮恢复（其余项目仍需续接）
        try:
            store = generation_store.read(project_id)
        except (OSError, ValueError, TypeError):
            logger.exception("[R-09] 恢复生成任务读取存储失败，跳过该项目: %s", project_id)
            continue
        for job_id, job in store.items():
            if not isinstance(job, dict) or job.get("status") != "generating" or not isinstance(job.get("request"), dict):
                continue
            generation_jobs[job_id] = job
            try:
                request = ImageGenerateRequest(**job["request"])
                platform = resolve_image_platform(request, load_settings(SETTINGS_FILE))
                if platform.get("protocol", "openai") != "apimart":
                    raise ValueError("当前同步生图协议无法在后端重启后续接")
                generation_tasks[job_id] = asyncio.create_task(run_generation_job(job_id, request, job.get("upstreamTasks", {})))
            except Exception as error:
                # [R-1] 任务错误会回显给前端，同样先过脱敏（异常里可能带请求 URL 凭据）
                job.update({"success": False, "status": "error", "error": _job_error_text(error), "completedAt": time.time()})
                # [R-16] 单条隔离：写盘失败不应中断整轮恢复，否则其余项目/任务不再被处理。
                try:
                    await persist_generation_job(job_id)
                except Exception as write_error:
                    logger.error(f"恢复生成任务写盘失败 job={job_id}: {write_error}")


# [R-38] 图片生成路由已迁移至 api/generation.py（被注释的旧签名已删除，迁移记录由 git 承载）

# 图片理解：使用配置平台的 OpenAI 兼容视觉模型
@app.post("/api/image-to-text")
async def image_to_text(request: ImageToTextRequest):
    platform = resolve_text_platform(request, load_settings(SETTINGS_FILE))
    image_urls = []
    for index, image_url in enumerate(request.imageUrls, start=1):
        original_url = image_url.strip()
        if original_url.startswith(("/api/assets/", "/api/projects/")):
            image_url = await convert_reference_to_data_url(original_url, project_id=request.projectId)
        elif original_url.startswith("data:"):
            image_url = normalize_image_url(original_url)
        else:
            # [R-08] 远程地址不再透传给上游（同 /api/generate/text，两处策略保持一致）
            image_url = ""
        if not image_url:
            raise HTTPException(status_code=400, detail=f"第 {index} 张图片地址无效、不支持远程地址或图片超过 {MAX_ASSET_MB}MB")
        image_urls.append(image_url)
    return {"success": True, "text": await request_openai_vision(platform, request.model, image_urls, request.prompt)}

def _read_prompt_templates():
    for path in (PROMPT_TEMPLATES_FILE, DATA_DIR / "prompt-templates.json"):
        if not path.is_file():
            continue
        try:
            candidate = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(candidate, dict):
            return upgrade_prompt_templates(candidate)  # [R5] 模板走独立迁移入口，防项目迁移误伤
    try:
        index = _read_index()
    except (OSError, ValueError):
        return None
    source_id = index.get("activeProjectId")
    projects = sorted(index.get("projects", []), key=lambda item: item["id"] != source_id)
    for project in projects:
        path = _project_path(project["id"]) / "project.json"
        if not path.is_file():
            continue
        try:
            project_payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        templates = project_payload.get("promptTemplates")
        if isinstance(templates, dict):
            return upgrade_prompt_templates(templates)  # [R5] 模板走独立迁移入口
    return None


def _write_prompt_templates(payload):
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="模板库数据无效")
    migrate_prompt_template_assets(payload, ASSET_DIR, TEMPLATE_ASSET_DIR)  # [R5]
    TEMPLATES_DIR.mkdir(parents=True, exist_ok=True)
    atomic_write_text(PROMPT_TEMPLATES_FILE, json.dumps(payload, ensure_ascii=False, indent=2))  # [P0-4] 唯一 tmp 原子写
    refs = {
        match.group(1) for template in payload.get("templates", []) if isinstance(template, dict)
        if (match := re.match(r"^/api/templates/assets/([^/?#]+)", str(template.get("image") or "")))
        and match.group(1) == Path(match.group(1)).name
    }
    for asset_file in TEMPLATE_ASSET_DIR.glob("*"):
        if asset_file.is_file() and asset_file.name not in refs:
            target = TEMPLATES_DIR / "trash" / "assets" / asset_file.name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(asset_file), str(target))


def storage_layout():
    # [P0-7] 暴露数据目录降级标志，供前端提示用户（配置目录不可达时已回退默认目录）
    return {
        "dataDir": str(DATA_DIR),
        "defaultDataDir": str(DEFAULT_DATA_DIR),
        "degraded": config.degraded,
        "degradedReason": config.degraded_reason,
    }


def archive_paths(include_config: bool, include_project: bool, destination):
    root = "zhenhui-canvas-backup"
    manifest = {"version": 2, "createdAt": datetime.now().isoformat(timespec="seconds"), "includeConfig": include_config, "includeProject": include_project}
    destination.writestr(f"{root}/manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    if include_config:
        # 导出保留密文（decrypt=False 保留既有 enc:v2；_encrypt_in_place 补加密旧版
        # settings.json 遗留的明文键），避免明文 API Key 落盘到备份包；
        # 密文绑定本机 .key，跨机恢复时解不开，需在设置中重新填写 API Key。
        settings = load_settings(decrypt=False) if SETTINGS_FILE.exists() else default_settings()
        _encrypt_in_place(settings)
        destination.writestr(f"{root}/settings.json", json.dumps(settings, ensure_ascii=False, indent=2))
    if include_project:
        templates = _read_prompt_templates()
        if PROMPT_TEMPLATES_FILE.is_file():
            destination.write(PROMPT_TEMPLATES_FILE, f"{root}/templates/prompt-templates.json")
        else:
            destination.writestr(f"{root}/templates/prompt-templates.json", json.dumps(templates or {}, ensure_ascii=False, indent=2))
        if TEMPLATE_ASSET_DIR.is_dir():
            for file in TEMPLATE_ASSET_DIR.iterdir():
                if file.is_file():
                    destination.write(file, f"{root}/templates/assets/{file.name}")
        index = _read_index()
        destination.write(PROJECT_INDEX_FILE, f"{root}/projects.json")
        for project in index.get("projects", []):
            source = _project_path(project["id"]) / "project.json"
            if source.is_file():
                destination.write(source, f"{root}/projects/{project['id']}/project.json")
        for kind in ASSET_TYPES:
            directory = ASSET_DIR / kind
            if directory.is_dir():
                for file in directory.iterdir():
                    if file.is_file():
                        destination.write(file, f"{root}/assets/{kind}/{file.name}")


def create_backup(include_config: bool, include_project: bool):
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    target = BACKUP_DIR / f"backup-{stamp}.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        archive_paths(include_config, include_project, archive)
    backups = sorted(BACKUP_DIR.glob("backup-*.zip"), key=lambda item: item.stat().st_mtime, reverse=True)
    for old in backups[3:]:
        old.unlink(missing_ok=True)
    return target


def _replace_directory(live: Path, staged: Path):
    live.parent.mkdir(parents=True, exist_ok=True)
    old = None
    if live.exists():
        old = live.with_name(f"{live.name}.old-{uuid.uuid4().hex[:8]}")
        live.rename(old)
    try:
        staged.rename(live)
    except Exception:
        if old and old.exists() and not live.exists():
            old.rename(live)
        raise
    if old:
        shutil.rmtree(old, ignore_errors=True)


def _check_import_zip_budget(archive):
    """ZIP 预算的**前置粗筛**，只看中央目录里声明的 file_size / compress_size。

    [R-11] 这些字段由打包方写入、攻击者可控，所以它只能当粗筛。实测补充：`zipfile`
    在 `read()` 时按**声明的** file_size 截断读取并在 CRC 不符时抛 BadZipFile，所以
    「少报 file_size」不会造成超额内存分配；真正的残余面是「声明值本身很大（但仍在
    MAX_IMPORT_BYTES 以内）＋压缩比恰好不超过 100」，即约 100 倍的内存放大。
    硬上限仍由 _copy_zip_member / _read_zip_member 按**实际**字节数累计。
    成员数量另设上限：0 字节成员不计入字节预算，海量成员可刷出无数空文件。
    """
    total = 0
    count = 0
    for info in archive.infolist():
        if info.is_dir():
            continue
        count += 1
        if count > MAX_IMPORT_MEMBERS:
            raise HTTPException(status_code=400, detail="导入数据包文件数量过多")
        if info.file_size < 0 or info.file_size > MAX_IMPORT_BYTES:
            raise HTTPException(status_code=400, detail="导入数据包过大")
        if info.compress_size and info.file_size / max(info.compress_size, 1) > MAX_IMPORT_RATIO:
            raise HTTPException(status_code=400, detail="导入数据包压缩比异常")
        total += info.file_size
        if total > MAX_IMPORT_BYTES:
            raise HTTPException(status_code=400, detail="导入数据包过大")


IMPORT_CHUNK_SIZE = 1024 * 1024


def _copy_zip_member(archive, name: str, target: Path, budget: dict):
    """流式解压单个成员，并按**实际**解压字节数累计硬上限。

    [R-11] 原实现用 archive.read(name) 把成员整块读进内存：声明值虚高/少报都能绕过中央
    目录预算，且会在 read() 时一次性分配内存。改为分块读写 + 全局累计，两个问题一起解决。
    失败时删掉写了一半的目标文件：staging 目录虽会在 finally 里整体 rmtree，但那只在
    导入流程走完时才发生，且 rmtree 自身也可能失败（磁盘占用 / 权限）。
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with archive.open(name) as source, target.open("wb") as destination:
            while True:
                chunk = source.read(IMPORT_CHUNK_SIZE)
                if not chunk:
                    break
                budget["extracted"] += len(chunk)
                if budget["extracted"] > MAX_IMPORT_BYTES:
                    raise HTTPException(status_code=400, detail="导入数据包解压后过大")
                destination.write(chunk)
    except BaseException:
        target.unlink(missing_ok=True)
        raise


def _read_zip_member(archive, name: str, budget: dict, limit: int = MAX_IMPORT_META_BYTES) -> bytes:
    """把元数据成员流式读进内存，同样受预算约束。

    [R-11] manifest.json / settings.json / projects.json 此前仍走 archive.read()：整块分配
    内存，且完全不计入预算。改为分块读取 + 计入同一 budget + 专属更紧的 limit。
    """
    chunks, total = [], 0
    try:
        with archive.open(name) as source:
            while True:
                chunk = source.read(IMPORT_CHUNK_SIZE)
                if not chunk:
                    break
                total += len(chunk)
                budget["extracted"] += len(chunk)
                if total > limit or budget["extracted"] > MAX_IMPORT_BYTES:
                    raise HTTPException(status_code=400, detail="导入数据包解压后过大")
                chunks.append(chunk)
    except BaseException:
        chunks.clear()
        raise
    return b"".join(chunks)


def _normalize_base_url(url) -> str:
    """规范化 baseURL 后再比较：末尾斜杠 / 主机大小写 / 显式默认端口差异不该触发「地址不一致」。"""
    parsed = urlparse(str(url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return ""
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{parsed.path.rstrip('/')}"


def _merge_imported_settings(imported: dict) -> tuple[dict, list[str]]:
    """[R-07] 导入配置时**不静默改写既有平台的连接目标**，返回 (合并后的配置, 提示列表)。

    此前 settings.json 是整体覆盖：一份来自他人的数据包可以把 baseURL 指向攻击者主机，
    用户随后按提示重填自己的 API Key，密钥就发到了那台机器上 —— 这是「分享数据包」
    场景下最直接的密钥外发链路。

    规则：
      1. 同 id、且**本机已真正配置**（地址是合法 http(s) 且带 host，不是默认占位 `https://`）、
         且地址不同 → 保留本机 baseURL + protocol + apiKey，差异记进提示。
         「非空」不等于「已配置」：默认配置里的占位 `https://` 会把用户自己备份里的真实
         地址覆盖掉，导致恢复备份后平台直接不可用（重填密钥也修不好）。
      2. 本机没有的平台按原样导入，但逐条记入提示 —— 包内地址是不可信的。
      3. 数据包把 activePlatformId 指向**本机原本不存在**的平台时不接管，否则
         「新增一个 id + 设为默认」就绕过了规则 1 的改道防护。
    """
    local = load_settings()
    local_platforms = {
        str(item.get("id")): item
        for item in local.get("platforms", [])
        if isinstance(item, dict)
    }
    notices: list[str] = []
    merged = []
    for item in imported.get("platforms", []):
        if not isinstance(item, dict):
            continue
        label = item.get("name") or item.get("id")
        local_item = local_platforms.get(str(item.get("id")))
        local_base = _normalize_base_url((local_item or {}).get("baseURL"))
        incoming_base = _normalize_base_url(item.get("baseURL"))
        if local_item is None:
            if incoming_base:
                notices.append(f"新增平台「{label}」的接口地址来自数据包（{incoming_base}），请确认可信后再填写 API Key")
            merged.append(item)
            continue
        if local_base and incoming_base and local_base != incoming_base:
            item = {**item, "baseURL": str(local_item.get("baseURL") or "").strip()}
            # 地址与协议是一组配置：只换地址会拼出「本机地址 + 包内协议」这种从未验证过的组合
            # （例：本机是 OpenAI 协议，包内同 id 平台是 APIMart 协议 → 用错协议打本机服务）。
            local_protocol = str(local_item.get("protocol") or "").strip()
            if local_protocol:
                item["protocol"] = local_protocol
            if str(local_item.get("apiKey") or "").strip():
                item["apiKey"] = local_item["apiKey"]
            notices.append(f"平台「{label}」的接口地址与数据包内不一致，已保留本机地址与协议")
            logger.warning("[R-07] 导入配置试图改写平台 %s 的接口地址，已保留本机值", label)
        merged.append(item)
    imported = {**imported, "platforms": merged}

    active = str(imported.get("activePlatformId") or "")
    if active and active not in local_platforms:
        local_active = str(local.get("activePlatformId") or "").strip()
        if local_active:
            imported["activePlatformId"] = local_active
        notices.append(f"数据包指定的默认平台「{active}」在本机不存在，已保留本机当前平台")

    translation = imported.get("translationPlatform")
    local_translation = local.get("translationPlatform") or {}
    if isinstance(translation, dict) and translation:
        local_base = _normalize_base_url(local_translation.get("baseURL"))
        incoming_base = _normalize_base_url(translation.get("baseURL"))
        if local_base and incoming_base and local_base != incoming_base:
            translation = {**translation, "baseURL": str(local_translation.get("baseURL") or "").strip()}
            local_protocol = str(local_translation.get("protocol") or "").strip()
            if local_protocol:
                translation["protocol"] = local_protocol
            if str(local_translation.get("apiKey") or "").strip():
                translation["apiKey"] = local_translation["apiKey"]
            imported["translationPlatform"] = translation
            notices.append("翻译优化平台的接口地址与数据包内不一致，已保留本机地址与协议")
            logger.warning("[R-07] 导入配置试图改写翻译优化平台的接口地址，已保留本机值")
    return imported, notices


def _extract_import_projects(archive, names, root: str, staging: Path, budget: dict, index_bytes: bytes):
    (staging / "projects").mkdir(parents=True, exist_ok=True)
    (staging / "assets").mkdir(parents=True, exist_ok=True)
    (staging / "templates").mkdir(parents=True, exist_ok=True)
    # [R-11] 全包共享一个「实际解压字节数」预算：声明值可伪造，实际写入量不可伪造。
    # 预算由调用方持有 —— manifest / settings / projects.json 走 _read_zip_member 时已计入。
    for name in names:
        relative = Path(name).relative_to(root)
        if len(relative.parts) == 3 and relative.parts[0] == "projects" and relative.parts[2] == "project.json" and re.fullmatch(r"[a-f0-9]{32}", relative.parts[1]):
            target = staging / "projects" / relative.relative_to("projects")
        elif len(relative.parts) == 3 and relative.parts[0] == "assets" and relative.parts[1] in ASSET_TYPES and relative.parts[2] == Path(relative.parts[2]).name:
            target = staging / "assets" / relative.relative_to("assets")
        elif relative == Path("templates/prompt-templates.json") or (len(relative.parts) == 3 and relative.parts[:2] == ("templates", "assets") and relative.parts[2] == Path(relative.parts[2]).name):
            target = staging / relative
        else:
            continue
        _copy_zip_member(archive, name, target, budget)
    # 索引已在 import_storage 里流式读过一次，这里直接落盘，避免重复解压（也不重复计预算）
    (staging / "projects.json").write_bytes(index_bytes)


def _validate_staged_assets(staging: Path):
    """[R-10] 导入资源补内容校验。

    上传路径（api/asset.py）会用魔数嗅探并**由嗅探结果决定扩展名**；导入路径此前只校验
    成员名与路径，任意字节都能落进 assets/ 并被当作图片提供出去。

    这里按魔数复核：**认不出是图片的一律整包拒绝**（这才是「往资源目录塞任意字节」的攻击面）。
    对「认得是图片、但扩展名与嗅探结果不一致」只记警告不改写 —— 老版本或第三方工具
    导出的合法资源包可能存在扩展名不一致，直接拒绝会把用户自己的历史数据挡在门外。

    覆盖两个目录：`assets/<kind>/`（画布资源）与 `templates/assets/`（提示词模板图片）。
    两者来自同一个不可信数据包、经同一个响应函数对外提供，不能只保护其中一个。
    扩展名比较用 IMAGE_EXT_MIME（含 jpeg→jpg 别名），否则内容确为 JPEG 的 `x.jpeg`
    会永远命中「不一致」分支，把日志刷成噪音。
    """
    for root, pattern in ((staging / "assets", "*/*"), (staging / "templates" / "assets", "*")):
        if not root.is_dir():
            continue
        for path in sorted(root.glob(pattern)):
            if not path.is_file():
                continue
            try:
                with path.open("rb") as handle:
                    head = handle.read(64)  # 所有魔数判定都在前 12 字节内
            except OSError as error:
                raise HTTPException(status_code=400, detail=f"数据包内资源无法读取（{type(error).__name__}）") from error
            mime = sniff_image_mime(head)
            if not mime:
                logger.warning("[R-10] 导入资源内容不是可识别的图片，已拒绝: %s", path.name)
                raise HTTPException(status_code=400, detail="数据包内资源内容不是可识别的图片，已拒绝导入")
            if IMAGE_EXT_MIME.get(path.suffix.lstrip(".").lower()) != mime:
                # 响应侧 asset_file_response 按**扩展名**决定 MIME，所以这里不能说「按 octet-stream 提供」。
                logger.warning("[R-10] 导入资源扩展名与内容不一致（保留原名，将按扩展名提供）: %s", path.name)


def _validate_staged_projects(staging: Path):
    """[P0-3] 导入落盘前先做内层 schema 校验。

    含恶意 payload（如 promptHeight 字符串注入）的数据包必须在写入项目目录**之前**被拒绝，
    否则会先落盘再在广播时才发现，恶意数据已经就位。
    """
    for project_file in (staging / "projects").glob("*/project.json"):
        try:
            payload = json.loads(project_file.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            raise HTTPException(status_code=400, detail=f"数据包内项目数据无法解析（{type(error).__name__}）") from error
        if not isinstance(payload, dict):
            raise HTTPException(status_code=400, detail="数据包内项目数据格式无效")
        try:
            ProjectModel(**payload)
        except (ValueError, TypeError) as error:
            logger.warning("[P0-3] 导入项目未通过 schema 校验，已拒绝: %s", error)
            raise HTTPException(status_code=400, detail="数据包内项目数据校验失败，已拒绝导入") from error


def _swap_imported_project_dirs(staging: Path):
    _replace_directory(PROJECTS_DIR, staging / "projects")
    _replace_directory(ASSET_DIR, staging / "assets")
    _replace_directory(TEMPLATES_DIR, staging / "templates")
    _write_index(json.loads((staging / "projects.json").read_text(encoding="utf-8")))
    reindex_job_stores()


# 回滚失败时必须挂在响应文案上的告警。理由与 _rollback_import 的返回值同源：
# 回滚没成功却回答「已回滚」（或干脆只说「数据包无效」）等于向用户承诺一件没发生的事。
ROLLBACK_FAILED_SUFFIX = "；自动回滚未成功，数据可能不完整，导入前的备份已保留在备份目录，可重新导入该备份恢复"


def _rollback_import(backup: Path | None, include_config: bool, include_project: bool) -> bool:
    """导入失败时回滚到备份状态，返回是否**确认回滚成功**。

    判定条件用「本次导入是否已经动过该类数据」（intent 标记，在写操作**之前**置位），
    而不是「写操作是否已成功返回」：旧实现把标记置在写操作**之后**，写操作自己抛异常时
    标记仍为 False，于是跳过回滚留下半损坏状态。

    返回值的意义：调用方据此决定对用户说什么 —— **每一条**会产生响应的失败出口都要用上，
    而不是只在某一条里说真话。回滚失败却回答「已回滚」（或只说「数据包无效」）等于向用户
    承诺一件没发生的事，所以这里必须把成败如实传出去，见 ROLLBACK_FAILED_SUFFIX。
    """
    if not backup:
        return True  # 还没建备份说明还没动过任何数据，无需回滚
    if not include_config and not include_project:
        return True
    try:
        _restore_backup(backup, include_config, include_project)
        return True
    except Exception:
        logger.exception("导入失败后回滚备份失败，数据可能处于不完整状态")
        return False


def _restore_backup(backup: Path, includeConfig: bool, includeProject: bool):
    with zipfile.ZipFile(backup) as archive:
        names = {zip_member_path(name, DATA_DIR).as_posix() for name in archive.namelist()}
        root = "zhenhui-canvas-backup/"
        if includeConfig and f"{root}settings.json" in names:
            imported = json.loads(archive.read(f"{root}settings.json").decode("utf-8"))
            _decrypt_api_keys(imported)
            _write_settings(normalize_settings(imported))
        if includeProject:
            # 与导入主路径（main.py 中 has_project_in_zip 的判定）保持对称的成员校验：
            # 备份包若因磁盘写满等原因缺成员，_extract_import_projects 仍会先建出空目录，
            # 直接交换会把线上目录换成空目录 —— 回滚反而造成数据丢失。宁可不回滚并上报失败。
            required = (f"{root}projects.json", f"{root}templates/prompt-templates.json")
            missing = [name for name in required if name not in names]
            if missing:
                raise ValueError(f"备份包缺少项目数据成员，拒绝回滚：{missing}")
            staging = DATA_DIR / f".restore-{uuid.uuid4().hex}"
            budget = {"extracted": 0}
            index_bytes = _read_zip_member(archive, f"{root}projects.json", budget)
            try:
                _extract_import_projects(archive, names, root, staging, budget, index_bytes)
                _swap_imported_project_dirs(staging)
            finally:
                shutil.rmtree(staging, ignore_errors=True)


@app.get("/api/storage")
async def get_storage():
    return storage_layout()


@app.get("/api/prompt-templates")
async def get_prompt_templates():
    return _read_prompt_templates() or {}


@app.put("/api/prompt-templates")
async def put_prompt_templates(payload: PromptTemplatesPayloadModel):
    _write_prompt_templates(payload.model_dump())
    return {"success": True}


@app.post("/api/templates/assets")
async def save_template_asset(file: UploadFile = File(...), name: str = Form(...)):
    content = await read_upload_limited(file)
    mime = sniff_image_mime(content, file.content_type)
    if not mime:
        raise HTTPException(status_code=400, detail="不支持的图片格式")
    extension = IMAGE_MIME_EXTENSIONS[mime]
    stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(name).stem).strip("-")[:40] or "template"
    filename = f"{stem}-{uuid.uuid4().hex[:12]}.{extension}"
    TEMPLATE_ASSET_DIR.mkdir(parents=True, exist_ok=True)
    target = TEMPLATE_ASSET_DIR / filename
    atomic_write_bytes(target, content)  # [P0-4] 统一原子写，tmp 名唯一
    return {"url": f"/api/templates/assets/{filename}", "filename": filename}


@app.get("/api/templates/assets/{filename}")
async def get_template_asset(filename: str):
    if filename != Path(filename).name:
        raise HTTPException(status_code=404, detail="图片资源不存在")
    target = TEMPLATE_ASSET_DIR / filename
    if not target.is_file():
        raise HTTPException(status_code=404, detail="图片资源不存在")
    return asset_file_response(target, filename)


@app.post("/api/storage/choose-directory")
async def choose_storage_directory():
    def choose():
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        selected = filedialog.askdirectory(title="选择 ZhenHui Canvas 数据目录", mustexist=False)
        root.destroy()
        return selected
    # [§6.2] tkinter 并发守卫：在锁内调用，避免并发打开多个对话框导致 Tcl 解释器冲突
    async with _tkinter_lock:
        try:
            selected = await asyncio.to_thread(choose)
        except Exception as error:
            # [P0-9] 不把异常原文回带（tkinter 报错里含本机绝对路径），只写日志
            logger.exception("[P0-9] 打开目录选择窗口失败: %s", error)
            raise HTTPException(status_code=500, detail="无法打开目录选择窗口，请重试") from error
    if not selected:
        return {"cancelled": True, **storage_layout()}
    target = Path(selected).expanduser().resolve()
    source = DATA_DIR.resolve()
    if target == source:
        raise HTTPException(status_code=400, detail="选择的目录已经是当前数据目录")
    if _paths_overlap(source, target):
        raise HTTPException(status_code=400, detail="目标目录不能是当前数据目录的子目录或父目录")
    if target.exists() and any(target.iterdir()):
        raise HTTPException(status_code=400, detail="目标目录必须为空")
    try:
        target.mkdir(parents=True, exist_ok=True)
        for item in [entry for entry in source.iterdir() if entry.resolve() != target]:
            shutil.copytree(item, target / item.name) if item.is_dir() else shutil.copy2(item, target / item.name)
        set_data_dir(target)
        return storage_layout()
    except Exception as error:
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)
        # [P0-9] 异常原文含本机绝对路径，只写日志
        logger.exception("[P0-9] 数据目录迁移失败: %s", error)
        raise HTTPException(status_code=500, detail="数据迁移失败，请检查目标目录是否可写后重试") from error


@app.post("/api/storage/export")
async def export_storage(includeConfig: bool = True, includeProject: bool = True):
    if not includeConfig and not includeProject:
        raise HTTPException(status_code=400, detail="至少选择一项导出数据")

    def choose():
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        target = filedialog.asksaveasfilename(
            title="导出 ZhenHui Canvas 数据",
            defaultextension=".zip",
            initialfile=f"zhenhui-canvas-{datetime.now().strftime('%Y%m%d-%H%M%S')}.zip",
            filetypes=[("ZIP 数据包", "*.zip")],
        )
        root.destroy()
        return target

    # [§6.2] tkinter 并发守卫：在锁内调用，避免并发打开多个对话框导致 Tcl 解释器冲突
    async with _tkinter_lock:
        try:
            selected = await asyncio.to_thread(choose)
        except Exception as error:
            # [P0-9] 不把异常原文回带（含本机绝对路径），只写日志
            logger.exception("[P0-9] 打开保存窗口失败: %s", error)
            raise HTTPException(status_code=500, detail="无法打开保存窗口，请重试") from error
    if not selected:
        return {"cancelled": True}
    target = Path(selected).expanduser().resolve()
    try:
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
            archive_paths(includeConfig, includeProject, archive)
    except OSError as error:
        # [P0-9] OSError 原文含目标绝对路径，只写日志
        logger.exception("[P0-9] 导出数据包失败: %s", error)
        raise HTTPException(status_code=500, detail="导出失败，请检查目标位置是否可写") from error
    result = {"success": True, "path": str(target)}
    if includeConfig:
        result["notice"] = "API Key 随包加密（enc:v2），仅本机可还原；跨机恢复需重新填写 API Key"
        logger.info("导出数据包：API Key 以 enc:v2 密文写入，跨机需重填")
    return result


async def _stream_import_to_temp(request: Request, source: Path) -> int:
    """[R-34] 上传流 → 临时文件，边写边计字节数，返回实际写入量。

    必须**边写边拒**：先落盘再检查会让一个超大包先在磁盘上完整存在过。
    """
    written = 0
    with source.open("wb") as target:
        async for chunk in request.stream():
            written += len(chunk)
            if written > MAX_IMPORT_BYTES:
                raise HTTPException(status_code=400, detail="导入数据包过大")
            target.write(chunk)
    return written


def _validate_import_archive(archive) -> tuple[str, set[str], dict[str, int]]:
    """[R-34] 校验包结构与 manifest，返回 (root, 成员名集合, 字节预算)。"""
    _check_import_zip_budget(archive)
    names = {zip_member_path(name, DATA_DIR).as_posix() for name in archive.namelist()}
    root = "zhenhui-canvas-backup/"
    manifest_name = f"{root}manifest.json"
    if manifest_name not in names:
        raise HTTPException(status_code=400, detail="不是有效的 ZhenHui Canvas 数据包")
    # [R-11] 元数据成员与项目成员共享同一个「实际解压字节数」预算：此前它们走
    # archive.read() 整块入内存且完全不计数，是预算里唯一的敞口。
    budget = {"extracted": 0}
    manifest = json.loads(_read_zip_member(archive, manifest_name, budget).decode("utf-8"))
    # [R-34] version 可能是字符串、null 等任意 JSON 标量，int() 会抛 TypeError/ValueError
    # 冒泡成 500；损坏或恶意数据包应当按 400 拒绝，与其它拒绝路径保持一致。
    try:
        version = int(manifest.get("version", 0))
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="只支持多项目数据包")
    if version != 2:
        raise HTTPException(status_code=400, detail="只支持多项目数据包")
    return root, names, budget


def _read_import_project_index(archive, root: str, budget: dict) -> bytes:
    """[R-34] 读取并校验项目索引；返回原始字节，供后续解压阶段复用而不必二次读取。"""
    index_bytes = _read_zip_member(archive, f"{root}projects.json", budget)
    imported_index = json.loads(index_bytes.decode("utf-8"))
    if not isinstance(imported_index.get("projects"), list) or not imported_index.get("activeProjectId"):
        raise HTTPException(status_code=400, detail="项目索引无效")
    return index_bytes


def _import_config_from_archive(archive, root: str, budget: dict) -> tuple[list, list]:
    """[R-34] 导入配置（**会改写线上设置**），返回 (无法解密的条目, 合并提示)。

    调用方必须在调用**之前**把 applied_config 置位：本函数内部就会写盘，
    等到它返回再置位，异常路径就会跳过回滚。
    """
    imported = json.loads(_read_zip_member(archive, f"{root}settings.json", budget).decode("utf-8"))
    _decrypt_api_keys(imported)
    restored = normalize_settings(imported)
    # [R-07] 不静默改写既有平台的连接目标：见 _merge_imported_settings
    restored, notices = _merge_imported_settings(restored)
    undecryptable = [p.get("id") for p in restored.get("platforms", []) if is_encrypted(str(p.get("apiKey", "")))]
    translation = restored.get("translationPlatform") or {}
    if is_encrypted(str(translation.get("apiKey", ""))):
        undecryptable.append("translationPlatform")
    if undecryptable:
        logger.warning(f"备份中的 API Key 无法在本机解密（.key 不匹配），需在设置中重新填写: {undecryptable}")
    _write_settings(restored)
    return undecryptable, notices


def _stage_import_projects(archive, names, root: str, budget: dict, index_bytes: bytes) -> Path:
    """[R-34] 解压到 staging 并校验（**不碰线上数据**），成功返回 staging 路径。

    失败时自行清理 staging：调用方只有在成功返回后才会把路径交给 finally 清理，
    若这里抛异常，staging 变量根本不会被赋值，残留就只能靠本函数的自清理兜住。
    """
    staging = DATA_DIR / f".import-staging-{uuid.uuid4().hex}"
    try:
        _extract_import_projects(archive, names, root, staging, budget, index_bytes)
        _validate_staged_projects(staging)  # [P0-3] 落盘前先校验，恶意 payload 直接拒绝
        _validate_staged_assets(staging)    # [R-10] 资源内容按魔数复核
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return staging


async def _build_import_result(include_config: bool, include_project: bool, undecryptable: list, config_notices: list) -> dict:
    """[R-34] 构造导入结果，并对导入后的项目各广播一次，让已连接的客户端刷新。"""
    result = {"success": True, "imported": {}, **storage_layout()}
    if include_config:
        result["imported"]["config"] = True
        notices = []
        if undecryptable:
            notices.append(f"以下 API Key 无法在本机解密（备份密钥 .key 不匹配），需在设置中重新填写：{'、'.join(undecryptable)}")
            result["undecryptable"] = undecryptable
        # [R-07] 把「接口地址被保留为本机值」这类差异如实告诉用户，而不是静默处理
        notices.extend(config_notices)
        if notices:
            result["notice"] = "；".join(notices)
    if include_project:
        index = _read_index()
        result["imported"]["project"] = True
        result["imported"]["projectCount"] = len(index.get("projects", []))
        for project in index.get("projects", []):
            # [P0-1] 索引项缺 id 时不要 KeyError（会让已成功的导入以 500 收场）
            project_id = project.get("id") if isinstance(project, dict) else None
            if not project_id:
                continue
            path = _project_path(project_id) / "project.json"
            if path.is_file():
                try:
                    payload = project_dict(ProjectLoadModel(**json.loads(path.read_text(encoding="utf-8"))))
                except (OSError, ValueError):
                    logger.error("[P0-1] 导入后广播读取项目失败，跳过: %s", project_id)
                    continue
                await broadcast_project(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), project_id=project_id)
    return result


@app.post("/api/storage/import")
async def import_storage(request: Request, includeConfig: bool = True, includeProject: bool = True):
    if not includeConfig and not includeProject:
        raise HTTPException(status_code=400, detail="至少选择一项导入数据")
    source = DATA_DIR / f".import-{uuid.uuid4().hex}.zip"
    staging = None
    backup = None
    # intent 标记：在**真正改动线上数据之前**置位。旧实现把标记置在写操作之后，
    # 写操作自己抛异常（如 TypeError）时标记仍为 False → 跳过回滚留下半损坏状态。
    # 同时它也让「还没动过任何数据就失败」的路径跳过整段回滚，避免无谓的 IO 放大。
    applied_config = False
    applied_project = False
    undecryptable = []
    config_notices = []
    try:
        # [R-34] 各阶段已拆成具名函数（见上方），本函数只保留**编排与失败语义**：
        # 哪个阶段会写盘、哪个阶段失败会留下半成品，这些都被封装进各自的实现了。
        # 返回值是包的实际字节数：接口承诺了它，调用方就用起来 —— 导入体积是排查
        # 「导入很慢 / 包是不是超大」这类反馈时唯一现成的线索，丢掉太可惜。
        written = await _stream_import_to_temp(request, source)
        logger.info("导入包已接收 %d 字节", written)
        with zipfile.ZipFile(source) as archive:
            root, names, budget = _validate_import_archive(archive)
            has_config_in_zip = f"{root}settings.json" in names
            has_project_in_zip = f"{root}projects.json" in names and f"{root}templates/prompt-templates.json" in names
            will_import_config = includeConfig and has_config_in_zip
            will_import_project = includeProject and has_project_in_zip
            if not will_import_config and not will_import_project:
                missing = []
                if includeConfig and not has_config_in_zip:
                    missing.append("配置")
                if includeProject and not has_project_in_zip:
                    missing.append("项目数据")
                raise HTTPException(status_code=400, detail=f"ZIP 不包含所选的{missing[0] if len(missing) == 1 else '、'.join(missing)}")

            includeConfig = will_import_config
            includeProject = will_import_project
            index_bytes = b""
            if includeProject:
                index_bytes = _read_import_project_index(archive, root, budget)
            backup = create_backup(includeConfig, includeProject)
            if includeConfig:
                # 写盘发生在 _import_config_from_archive 内部，标记必须在调用前就置位
                applied_config = True
                undecryptable, config_notices = _import_config_from_archive(archive, root, budget)
            if includeProject:
                # staging 阶段不碰线上数据；真正替换是下面这句 swap
                staging = _stage_import_projects(archive, names, root, budget, index_bytes)
                applied_project = True
                _swap_imported_project_dirs(staging)
    except HTTPException as error:
        # 最常见的失败出口（校验不通过、包结构不对、路径逃逸…）。回滚失败必须体现在
        # 响应里，否则用户只看到「数据包无效」，不知道线上数据可能已被部分替换。
        if not _rollback_import(backup, applied_config, applied_project):
            error.detail = f"{error.detail}{ROLLBACK_FAILED_SUFFIX}"
        raise
    except (zipfile.BadZipFile, UnicodeDecodeError, ValueError, OSError) as error:
        rollback_ok = _rollback_import(backup, applied_config, applied_project)
        # [P0-9] 异常原文可能含本机路径/内部结构，只写日志；响应仅回错误类型
        logger.warning("[P0-9] 导入数据包无效: %s", error)
        detail = f"数据包无效或已损坏（{type(error).__name__}）"
        if not rollback_ok:
            detail += ROLLBACK_FAILED_SUFFIX
        raise HTTPException(status_code=400, detail=detail) from error
    except asyncio.CancelledError:
        # 请求被取消（客户端断开 / 服务关闭）属于协作式信号，回滚后原样向上传递，不能当作失败吞掉。
        # 这条没有响应可写，所以失败只能进日志（运维据此排查）。
        if not _rollback_import(backup, applied_config, applied_project):
            logger.error("导入请求被取消且自动回滚未成功，数据可能处于不完整状态（导入前的备份仍在备份目录）")
        raise
    except Exception as error:
        # 兜底回滚：此前 KeyError / TypeError / AttributeError / RuntimeError 一类异常
        # 完全不走回滚，直接冒泡成 500，而此时目录/索引可能已被部分替换 —— 数据半损坏。
        rollback_ok = _rollback_import(backup, applied_config, applied_project)
        logger.exception("导入过程发生未预期错误")
        # 只有确认回滚成功才敢说「已回滚」：回滚失败时数据确实可能不完整，
        # 此时必须如实告知并指向可用的恢复途径（备份包仍在 BACKUP_DIR）。
        detail = "导入失败，已回滚到导入前的状态" if rollback_ok else f"导入失败{ROLLBACK_FAILED_SUFFIX}"
        raise HTTPException(status_code=500, detail=detail) from error
    finally:
        source.unlink(missing_ok=True)
        if staging:
            shutil.rmtree(staging, ignore_errors=True)
    return await _build_import_result(includeConfig, includeProject, undecryptable, config_notices)


@app.get("/api/projects")
async def list_projects():
    return _read_index()

@app.post("/api/workspaces")
async def create_workspace(request: WorkspaceCreateRequest):
    index = _read_index()
    workspace = {"id": _project_id(), "name": request.name.strip() or "新工作空间", "projectIds": [], "order": max((item.get("order", 0) for item in index["workspaces"]), default=-1) + 1, "createdAt": now_iso()}
    index["workspaces"].append(workspace)
    _write_index(index)
    return workspace

@app.patch("/api/workspaces/{workspace_id}")
async def update_workspace(workspace_id: str, request: WorkspaceUpdateRequest):
    index = _read_index()
    workspace = next((item for item in index["workspaces"] if item["id"] == workspace_id), None)
    if not workspace:
        raise HTTPException(status_code=404, detail="工作空间不存在")
    is_default = workspace_id == index.get("defaultWorkspaceId")
    if is_default and request.name is not None: raise HTTPException(status_code=400, detail="默认工作空间无法重命名")
    if is_default and request.pinned is not None: raise HTTPException(status_code=400, detail="默认工作空间无法取消置顶")
    if request.name is not None: workspace["name"] = request.name.strip() or workspace["name"]
    if request.projectIds is not None: workspace["projectIds"] = request.projectIds
    if request.pinned is not None:
        workspace["pinned"] = request.pinned
        if request.pinned: workspace["pinnedAt"] = time.time()
        else: workspace.pop("pinnedAt", None)
    _write_index(index)
    return workspace

@app.delete("/api/workspaces/{workspace_id}")
async def delete_workspace(workspace_id: str, project_action: str = "move"):
    index = _read_index()
    workspace = next((item for item in index["workspaces"] if item["id"] == workspace_id), None)
    if not workspace: raise HTTPException(status_code=404, detail="工作空间不存在")
    if workspace_id == index.get("defaultWorkspaceId"): raise HTTPException(status_code=400, detail="默认工作空间无法删除")
    default = next((item for item in index["workspaces"] if item["id"] == index.get("defaultWorkspaceId")), None)
    if not default: default = next((item for item in index["workspaces"] if item["id"] != workspace_id), None)
    if not default: raise HTTPException(status_code=400, detail="至少保留一个工作空间")
    project_ids = set(workspace["projectIds"])
    if project_ids and project_action == "delete":
        remaining = [item for item in index["projects"] if item["id"] not in project_ids]
        if not remaining:
            opened_at = now_iso()
            project = {"id": _project_id(), "workspaceId": default["id"], "name": f"新建项目 {datetime.now().strftime('%H:%M:%S')}", "createdAt": opened_at, "updatedAt": opened_at, "lastOpenedAt": opened_at}
            remaining.append(project)
            default["projectIds"].append(project["id"])
            path = _project_path(project["id"])
            path.mkdir(parents=True, exist_ok=True)
            (path / "project.json").write_text(json.dumps(project_dict(ProjectModel()), ensure_ascii=False, indent=2), encoding="utf-8")
        index["projects"] = remaining
        retained_assets = retained_asset_refs(index)
        for project_id in project_ids:
            trash_project(project_id, retained_assets)
    elif project_ids:
        default["projectIds"].extend(workspace["projectIds"])
        for project in index["projects"]:
            if project["id"] in project_ids: project["workspaceId"] = default["id"]
    index["workspaces"].remove(workspace)
    if not any(item["id"] == index["activeProjectId"] for item in index["projects"]): index["activeProjectId"] = index["projects"][0]["id"]
    _write_index(index)
    return {"success": True}

@app.post("/api/projects")
async def create_project(request: ProjectCreateRequest):
    logger.info(f"创建项目: name={request.name}, workspace_id={request.workspaceId}")
    index = _read_index()
    workspace = next((item for item in index["workspaces"] if item["id"] == request.workspaceId), None)
    if not workspace: raise HTTPException(status_code=404, detail="工作空间不存在")
    default_name = f"新建项目 {datetime.now().strftime('%H:%M:%S')}"
    opened_at = now_iso()
    project = {"id": _project_id(), "workspaceId": workspace["id"], "name": request.name.strip() or default_name, "createdAt": opened_at, "updatedAt": opened_at, "lastOpenedAt": opened_at}
    index["projects"].append(project)
    workspace["projectIds"].append(project["id"])
    index["activeProjectId"] = project["id"]
    _project_path(project["id"]).mkdir(parents=True, exist_ok=True)
    (_project_path(project["id"]) / "project.json").write_text(json.dumps(project_dict(ProjectModel()), ensure_ascii=False, indent=2), encoding="utf-8")
    _write_index(index)
    logger.info(f"项目创建成功: id={project['id']}, name={project['name']}")
    return project

@app.patch("/api/projects/{project_id}")
async def update_project(project_id: str, request: ProjectUpdateRequest):
    index = _read_index()
    project = next((item for item in index["projects"] if item["id"] == project_id), None)
    if not project: raise HTTPException(status_code=404, detail="项目不存在")
    if request.name is not None: project["name"] = request.name.strip() or project["name"]
    if request.workspaceId and request.workspaceId != project["workspaceId"]:
        target = next((item for item in index["workspaces"] if item["id"] == request.workspaceId), None)
        if not target: raise HTTPException(status_code=404, detail="工作空间不存在")
        old = next((item for item in index["workspaces"] if item["id"] == project["workspaceId"]), None)
        if old is None: raise HTTPException(status_code=400, detail="源工作空间不存在，无法移动项目")
        old["projectIds"] = [item for item in old["projectIds"] if item != project_id]
        target["projectIds"].append(project_id)
        project["workspaceId"] = target["id"]
    project["updatedAt"] = now_iso()
    _write_index(index)
    return project

@app.post("/api/projects/{project_id}/activate")
async def activate_project(project_id: str):
    index = _read_index()
    project = next((item for item in index["projects"] if item["id"] == project_id), None)
    if not project: raise HTTPException(status_code=404, detail="项目不存在")
    project["lastOpenedAt"] = now_iso()
    index["activeProjectId"] = project_id
    _write_index(index)
    return index

@app.delete("/api/projects/{project_id}")
async def delete_project(project_id: str):
    index = _read_index()
    if len(index["projects"]) <= 1: raise HTTPException(status_code=400, detail="至少保留一个项目")
    project = next((item for item in index["projects"] if item["id"] == project_id), None)
    if not project: raise HTTPException(status_code=404, detail="项目不存在")
    index["projects"] = [item for item in index["projects"] if item["id"] != project_id]
    for workspace in index["workspaces"]: workspace["projectIds"] = [item for item in workspace["projectIds"] if item != project_id]
    if index["activeProjectId"] == project_id: index["activeProjectId"] = index["projects"][0]["id"]
    trash_project(project_id, retained_asset_refs(index))
    _write_index(index)
    return {"success": True, "activeProjectId": index["activeProjectId"]}

@app.get("/api/projects/{project_id}")
async def load_project_by_id(project_id: str):
    path = _require_indexed_project(project_id) / "project.json"
    if not path.exists(): return project_dict(ProjectModel())
    try:
        payload = upgrade_project(json.loads(path.read_text(encoding="utf-8")))  # [R5] /api/project 的 load_project 委托至此，共用同一入口
        if not isinstance(payload, dict):
            raise ValueError("项目数据不是 JSON 对象")
        # [D-14] 读盘走 ProjectLoadModel：不加规模/视口上限，超限的存量项目也必须能打开
        return project_dict(ProjectLoadModel(**payload))
    except (OSError, ValueError) as error:
        # [P0-1] 项目文件损坏 / 结构非法 / 内层校验失败（pydantic ValidationError 继承
        # ValueError）时隔离现场并回退空项目，避免单个坏文件让项目永久打不开、用户只能手工删文件。
        logger.error("[P0-1] 项目数据无法解析或校验失败，隔离原文件: %s", error)
        quarantine_corrupt_file(path)
        return project_dict(ProjectModel())

@app.put("/api/projects/{project_id}")
async def save_project_by_id(project_id: str, project: ProjectModel, request: Request):
    path = _require_indexed_project(project_id) / "project.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    existing = {}
    if path.exists():
        try:
            existing = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            # [L-13] 此前是 `except (OSError, ValueError): pass`：读既有文件失败时 existing
            # 退化成 {}，于是下面 [R11] 的 409 冲突判定被**整条跳过**（existing_revision 变
            # None），`payload["revision"]` 从 1 重新开始 —— revision 基线被静默清零，
            # 「其他窗口已更新」的保护随之失效，且日志里没有任何痕迹。
            #
            # 这里选择「记日志后继续写」而不是 fail-closed：文件已经不可解析，不存在
            # 「被覆盖的可读数据」；拒绝写入会让用户在项目文件损坏时彻底无法保存，
            # 而 [P0-1] 的损坏隔离机制会在 GET 侧兜住现场。可观测性由这条 error 保证。
            logger.error(
                "[L-13] 读取既有项目文件失败，本次保存将重置 revision 基线（409 冲突保护本次不生效）: %s",
                path,
            )
    payload = project_dict(project)
    # [R11] 区分"字段缺失"(legacy 无基线) 与显式 revision=0：仅存量文件带 revision 时才判过期。
    # 前端回显服务端 revision（main.js 的 projectSnapshot() 发送 / applyProject() 回填，409 时重载），
    # 不自增，< 判定安全。
    # 注：此处刻意引用**函数名**而非行号 —— 原注释写 `main.js :306 / :479`，早已漂移失效。
    # 版本值统一走安全转换：磁盘残留脏数据或客户端传非数字时回退默认值，不抛 ValueError→500。
    def _safe_int(value, default=None):
        if value is None:
            return default
        try:
            return int(value)
        except (TypeError, ValueError):
            return default

    existing_revision = _safe_int(existing.get("revision"))
    client_revision = _safe_int(payload.get("revision"), 0)
    if existing_revision is not None and client_revision < existing_revision:
        raise HTTPException(status_code=409, detail="项目已在其他窗口更新")
    payload["revision"] = (existing_revision or 0) + 1
    # [P0-4] 唯一 tmp 原子写，避免多窗口并发保存共用 .tmp 互相踩踏损坏项目文件
    atomic_write_text(path, json.dumps(payload, ensure_ascii=False, indent=2))
    index = _read_index()
    item = next((item for item in index["projects"] if item["id"] == project_id), None)
    if item: item["updatedAt"] = now_iso()
    _write_index(index)
    await broadcast_project(json.dumps(payload, ensure_ascii=False, separators=(',', ':')), exclude=request.headers.get("X-Client-Id"), project_id=project_id)
    return {"success": True, "revision": payload["revision"]}

@app.get("/api/projects/{project_id}/assets/{kind}/{filename}")
async def get_project_asset(project_id: str, kind: str, filename: str):
    target = asset_path(kind, filename, project_id)
    if not target.is_file(): raise HTTPException(status_code=404, detail="图片资源不存在")
    return asset_file_response(target, filename)

@app.delete("/api/projects/{project_id}/assets/{kind}/{filename}")
async def delete_project_asset(project_id: str, kind: str, filename: str):
    target = asset_path(kind, filename, project_id)
    if target.is_file(): target.unlink()
    return {"success": True}

@app.get("/api/settings/general")
async def get_general_settings():
    # [P0-1] 不直接裸读 settings.json：损坏文件会在这里 500；交由 load_settings() 统一隔离回退。
    raw = {}
    if SETTINGS_FILE.exists():
        try:
            candidate = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            raw = candidate if isinstance(candidate, dict) else {}
        except (OSError, ValueError):
            logger.error("[P0-1] 读取 generalSettings 原文失败，交由 load_settings 隔离处理")
    return {"settings": load_settings().get("generalSettings", dict(GENERAL_SETTINGS)), "initialized": isinstance(raw.get("generalSettings"), dict)}

@app.put("/api/settings/general")
async def update_general_settings(settings: GeneralSettingsModel, request: Request):
    current = load_settings()
    general = settings.model_dump()
    current["generalSettings"] = general
    _write_settings(current)
    await broadcast_general_settings(general, request.headers.get("X-Client-Id"))
    return general


@app.get("/api/settings/general/stream")
async def general_settings_stream(request: Request, clientId: str = ""):
    # [F-08] 先限流再建队列：超限直接 429，不要留下一个没人消费的队列
    _enforce_sse_limit(GENERAL_SETTINGS_SUBSCRIBERS, clientId)
    # ↑ 与下面的 add 之间**不得插入 await**：见 _enforce_sse_limit 的「原子性前提」
    queue = asyncio.Queue(maxsize=SSE_QUEUE_MAXSIZE)
    queue.client_id = clientId
    GENERAL_SETTINGS_SUBSCRIBERS.add(queue)

    async def event_generator():
        try:
            yield f"data: {json.dumps(load_settings().get('generalSettings', dict(GENERAL_SETTINGS)), ensure_ascii=False, separators=(',', ':'))}\n\n"
            while not await request.is_disconnected():
                # [P0-5] 加超时：断连后 queue.get() 永不返回，finally 不执行 → 每次刷新
                # 泄漏一个挂起任务 + 常驻队列。超时后发心跳并回到循环顶部检查断连。
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=SSE_IDLE_TIMEOUT)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                yield f"data: {message}\n\n"
        finally:
            GENERAL_SETTINGS_SUBSCRIBERS.discard(queue)

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

@app.get("/api/settings")
async def get_settings():
    return public_settings(load_settings())

@app.put("/api/settings")
async def update_settings(settings: ApiSettingsModel):
    return public_settings(save_settings(settings))

@app.get("/api/settings/agent")
async def get_agent_settings():
    return load_settings().get("agentSettings", {})

@app.put("/api/settings/agent")
async def update_agent_settings(settings: AgentSettingsModel):
    current = load_settings()
    current["agentSettings"] = settings.model_dump() if hasattr(settings, "model_dump") else settings.dict()
    _write_settings(current)
    return current["agentSettings"]

@app.get("/api/project")
async def load_project():
    return await load_project_by_id(_read_index()["activeProjectId"])

@app.put("/api/project")
async def save_project(project: ProjectModel, request: Request):
    return await save_project_by_id(_read_index()["activeProjectId"], project, request)

@app.get("/api/project/stream")
async def project_stream(request: Request, clientId: str = "", projectId: str = ""):
    # [F-08] 先限流再建队列：超限直接 429，不要留下一个没人消费的队列
    _enforce_sse_limit(PROJECT_SUBSCRIBERS, clientId)
    # ↑ 与下面的 add 之间**不得插入 await**：见 _enforce_sse_limit 的「原子性前提」
    queue: asyncio.Queue = asyncio.Queue(maxsize=SSE_QUEUE_MAXSIZE)
    queue.client_id = clientId
    queue.project_id = projectId
    PROJECT_SUBSCRIBERS.add(queue)
    _index_project_subscriber(queue)

    async def event_generator():
        try:
            active_id = projectId or _read_index()["activeProjectId"]
            path = _project_path(active_id) / "project.json"
            if path.exists():
                try:
                    payload = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    # [P0-1] 项目文件损坏时不要 500，交由 load_project_by_id 的隔离逻辑处理
                    logger.error("[P0-1] SSE 首帧读取项目失败，跳过首帧: %s", path.name)
                    payload = None
                if payload is not None:
                    yield f"data: {json.dumps(payload, ensure_ascii=False, separators=(',', ':'))}\n\n"
            while True:
                if await request.is_disconnected(): break
                # [P0-5] 加超时 + 心跳：断连后 queue.get() 永不返回会让 finally 不执行，
                # 每次刷新泄漏一个挂起任务 + 常驻队列。
                try:
                    message = await asyncio.wait_for(queue.get(), timeout=SSE_IDLE_TIMEOUT)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                yield f"data: {message}\n\n"
        finally:
            PROJECT_SUBSCRIBERS.discard(queue)
            _unindex_project_subscriber(queue)

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# [R-38] 部分资源管理路由已迁移至 api/asset.py（共 3 条；projects/templates 资源路由仍在下方）

# 启动服务
if __name__ == "__main__":
    # [审查修正] 传自定义 log_config：uvicorn 默认会给自己的 logger 装独立 handler
    # （propagate=False），那些 handler 不经过 _MaskingFormatter —— 未处理异常的 traceback
    # 会经 uvicorn.error 明文打进控制台。UVICORN_LOG_CONFIG 把 default/access 两个
    # formatter 换成脱敏子类。详见文件上方「uvicorn 自身 handler 的脱敏」注释块。
    uvicorn.run(app, host="127.0.0.1", port=8000, log_config=UVICORN_LOG_CONFIG)

# FastAPI 后端服务

from fastapi import FastAPI, HTTPException, Request, UploadFile, File, Form
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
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
import os
import re
import shutil
import socket
import sys
import threading
import time
import uuid
import uvicorn
import zipfile
from datetime import datetime
from contextlib import asynccontextmanager
from logging.handlers import RotatingFileHandler
from urllib.parse import unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))
from models import (
    ImageGenerateRequest, TextGenerateRequest, TranslateOptimizeRequest,
    ImageToTextRequest, AgentChatRequest, AgentSettingsModel, ApiSettingsModel,
    PlatformValidationDraft, ProjectModel,
    ProjectCreateRequest, ProjectUpdateRequest, WorkspaceCreateRequest, WorkspaceUpdateRequest,
    GeneralSettingsModel, PromptTemplatesPayloadModel
)
from utils import (
    AppConfig, ApiError, encrypt_api_key, decrypt_api_key, is_encrypted,
    upstream_error_message, raise_for_upstream, zip_member_path, mask_secrets
)
from middleware.error_handler import (
    api_error_handler, http_exception_handler, validation_error_handler, general_exception_handler
)
from api import generation, agent, asset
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
        return mask_secrets(str(value))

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


def _paths_overlap(left: Path, right: Path) -> bool:
    left, right = left.resolve(), right.resolve()
    try:
        right.relative_to(left)
        return True
    except ValueError:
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


# ==================== [P0-4] 统一原子写 + 损坏文件隔离 ====================
# 索引的「读→改→写」都在事件循环线程内同步完成（中间没有 await），因此进程内不会
# 交错；真正会互相踩踏的是多进程/多线程共用固定 .tmp 名。这里用 pid+uuid 唯一化
# 临时文件名，写入前不再有共享路径可被覆盖。
#
# 为什么用 threading.RLock 而不是 asyncio.Lock：_read_index/_write_index 是同步函数，
# 且全部调用点的 read→modify→write 之间没有 await，asyncio.Lock 无法在同步代码里
# acquire；要硬套需把 12+ 个端点改成 async，风险大于收益。
# [P1 技术债] 若将来出现「读→await→写」的新调用链，需把索引读写整体改 async +
# asyncio.Lock（或引入事务式 _mutate_index），否则会重新出现丢更新。
_INDEX_LOCK = threading.RLock()


def _temp_path(path: Path) -> Path:
    """生成唯一临时文件名（pid + uuid），避免并发写共用 .tmp 互相踩踏。"""
    return path.with_name(f".{path.name}.{os.getpid()}-{uuid.uuid4().hex}.tmp")


def atomic_write_text(path: Path, text: str) -> None:
    """[P0-4] 统一原子写文本：唯一 tmp 名 + replace，避免半写文件与并发踩踏。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = _temp_path(path)
    try:
        temporary.write_text(text, encoding="utf-8")
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def quarantine_corrupt_file(path: Path) -> None:
    """[P0-1] 把损坏的数据文件改名保留现场，让应用能带着空数据启动，而不是全盘 500。"""
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target = path.with_name(f"{path.name}.corrupt-{stamp}")
    try:
        path.replace(target)
        logger.error("[P0-1] 数据文件损坏，已隔离保留现场: %s -> %s", path.name, target.name)
    except OSError:
        logger.exception("[P0-1] 隔离损坏文件失败（数据目录可能只读）: %s", path)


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

# [R33] SSE 队列上限：防止慢消费者导致内存只增不减
SSE_QUEUE_MAXSIZE = 32
# [P0-5] SSE 空闲超时：定期唤醒生成器以检测断连并执行 finally 清理，避免任务/队列泄漏
SSE_IDLE_TIMEOUT = 15


def push_latest(queue, serialized: str):
    """[R33] 有界 SSE 队列背压：满时丢最旧、保最新。

    两条流同步的都是「最新状态快照」（设置 / 项目），慢消费者堆积的中间态无重放
    价值，丢中间态保最新态是正确语义；用 put_nowait 不阻塞生产端，避免单个慢
    客户端拖住整个广播循环。
    """
    try:
        queue.put_nowait(serialized)
        return
    except asyncio.QueueFull:
        pass
    try:
        queue.get_nowait()
    except asyncio.QueueEmpty:
        pass
    try:
        queue.put_nowait(serialized)
    except asyncio.QueueFull:
        pass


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
    dead = []
    for queue in list(PROJECT_SUBSCRIBERS):
        if getattr(queue, "client_id", None) == exclude or (project_id and getattr(queue, "project_id", project_id) != project_id):
            continue
        try:
            push_latest(queue, serialized)
        except Exception:
            dead.append(queue)
    for queue in dead:
        PROJECT_SUBSCRIBERS.discard(queue)
IMAGE_MIME_EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/bmp": "bmp",
}
IMAGE_EXT_MIME = {ext: mime for mime, ext in IMAGE_MIME_EXTENSIONS.items()}
IMAGE_EXT_MIME["jpeg"] = "image/jpeg"
MAX_ASSET_BYTES = 50 * 1024 * 1024
MAX_ASSET_MB = MAX_ASSET_BYTES // (1024 * 1024)
PROBE_TIMEOUT = 15.0
MAX_IMPORT_BYTES = 2 * 1024 * 1024 * 1024
MAX_IMPORT_RATIO = 100
MAX_RUNNING_JOBS = 8
MULTI_IMAGE_OUTPUT_INSTRUCTION = "多图默认输出格式（仅在用户没有指定冲突格式时生效）：按图片顺序分别描述，每张图片单独输出一段，段落之间空一行；不要合并成一段，不要输出共同总结，不加标题、编号或解释。如果用户提示词明确要求其他输出格式，优先遵循用户提示词。"
GENERATION_TIMEOUT = 1800
GENERATION_JOB_TTL = 24 * 60 * 60
POLL_INTERVAL = 5
INITIAL_POLL_DELAY = 10


def sniff_image_mime(content: bytes, declared: Optional[str] = None) -> Optional[str]:
    declared = (declared or "").split(";", 1)[0].strip().lower()
    if declared == "image/jpg":
        declared = "image/jpeg"
    if declared in IMAGE_MIME_EXTENSIONS:
        return declared
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content.startswith(b"GIF87a") or content.startswith(b"GIF89a"):
        return "image/gif"
    if len(content) >= 12 and content.startswith(b"RIFF") and content[8:12] == b"WEBP":
        return "image/webp"
    if content.startswith(b"BM"):
        return "image/bmp"
    if len(content) >= 12 and content[4:8] == b"ftyp" and content[8:12] in {b"avif", b"avis"}:
        return "image/avif"
    return None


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


def image_media_type(filename: str) -> str:
    return IMAGE_EXT_MIME.get(Path(filename).suffix.lstrip(".").lower(), "application/octet-stream")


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
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return False
    return any(address in network for network in _BLOCKED_OUTBOUND_NETWORKS)


async def validate_outbound_url(url: str) -> None:
    """[P0-9] 出站前校验目标地址；对域名做一次 DNS 解析并复检解析出的 IP（防 DNS rebinding）。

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
    _app.state.load_generation_job = load_generation_job
    _app.state.ensure_job_slot = ensure_job_slot
    _app.state.running_job_count = running_job_count
    _app.state.persist_generation_job = persist_generation_job
    _app.state.run_generation_job = run_generation_job
    _app.state.public_generation_job = public_generation_job
    _app.state.generate_image_result = generate_image_result
    _app.state.agent_chat_jobs = agent_chat_jobs
    _app.state.agent_chat_tasks = agent_chat_tasks
    _app.state.load_agent_chat_job = load_agent_chat_job
    _app.state.persist_agent_chat_job = persist_agent_chat_job
    _app.state.run_agent_chat_job = run_agent_chat_job
    _app.state.public_agent_chat_job = public_agent_chat_job
    _app.state.asset_path = asset_path
    _app.state.atomic_write_bytes = atomic_write_bytes  # [P0-4] 供 api/asset.py 复用统一原子写
    _app.state.read_upload_limited = read_upload_limited
    _app.state.sniff_image_mime = sniff_image_mime
    _app.state.image_media_type = image_media_type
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
agent_chat_jobs: Dict[str, Dict[str, Any]] = {}
agent_chat_tasks: Dict[str, asyncio.Task] = {}

# job_id -> project_id 反向索引：按 job_id 查询时直接定位项目，避免遍历所有项目的任务文件
agent_chat_job_projects: Dict[str, str] = {}
generation_job_projects: Dict[str, str] = {}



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
# allowed_hosts 不含端口（Starlette 会先剥离 Host 的端口再比对）。
app.add_middleware(
    TrustedHostMiddleware,
    allowed_hosts=["127.0.0.1", "localhost", "127.0.0.1:3004", "localhost:3004"],
)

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
app.add_exception_handler(ApiError, api_error_handler)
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


def save_settings(payload: Union[ApiSettingsModel, Dict], path: Optional[Path] = None) -> None:
    existing = load_settings(path) if (path or SETTINGS_FILE).exists() else {"platforms": []}
    existing_keys = {platform["id"]: platform.get("apiKey", "") for platform in existing.get("platforms", [])}
    incoming = payload.model_dump() if hasattr(payload, "model_dump") else payload.dict() if hasattr(payload, "dict") else payload
    incoming = dict(incoming)
    incoming["generalSettings"] = existing.get("generalSettings", dict(GENERAL_SETTINGS))
    incoming["agentSettings"] = existing.get("agentSettings", {})
    normalized = normalize_settings(incoming)
    for platform in normalized["platforms"]:
        if not platform["apiKey"]:
            platform["apiKey"] = existing_keys.get(platform["id"], "")
    if normalized["translationPlatform"] and not normalized["translationPlatform"]["apiKey"]:
        normalized["translationPlatform"]["apiKey"] = (existing.get("translationPlatform") or {}).get("apiKey", "")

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
        content = {"status": "degraded", "version": "0.1.0", "unavailable": unavailable}
        if reasons:
            content["reason"] = "；".join(reasons)
        return JSONResponse(status_code=503, content=content)
    return {"status": "ok", "version": "0.1.0"}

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
    return platform

def resolve_translation_platform(settings):
    platform = settings.get("translationPlatform")
    if not platform:
        raise HTTPException(status_code=400, detail="请先在 API 配置的翻译优化中配置可用的默认模型")
    model = next((str(item).strip() for item in platform.get("textModels", []) if str(item).strip()), "")
    parsed_url = urlparse(str(platform.get("baseURL") or "").strip())
    if not model or parsed_url.scheme not in {"http", "https"} or not parsed_url.netloc or not str(platform.get("apiKey") or "").strip():
        raise HTTPException(status_code=400, detail="请先在 API 配置的翻译优化中配置可用的默认模型")
    return platform, model

def extract_chat_content(raw):
    choices = raw.get("choices") if isinstance(raw, dict) else None
    message = choices[0].get("message") if isinstance(choices, list) and choices and isinstance(choices[0], dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "".join(str(item.get("text") or "") for item in content if isinstance(item, dict))
    if not isinstance(content, str) or not content.strip():
        raise HTTPException(status_code=502, detail="文本生成接口没有返回有效内容")
    # 提取 thinking 内容（OpenAI reasoning 模型）
    thinking = None
    if "<thinking>" in content and "</thinking>" in content:
        import re
        match = re.search(r"<thinking>\s*(.*?)\s*</thinking>", content, re.DOTALL)
        if match:
            thinking = match.group(1).strip()
            content = re.sub(r"<thinking>.*?</thinking>\s*", "", content, flags=re.DOTALL).strip()
    return {"content": content.strip(), "thinking": thinking}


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
            if len(image_urls) >= 16:
                break
            original = str(image_url or "").strip()
            if original.startswith(("/api/assets/", "/api/projects/")):
                original = await convert_reference_to_data_url(original, project_id=request.projectId)
            if original.startswith(("data:image/", "http://", "https://")):
                image_urls.append(original)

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


def convert_size_to_apimart(width: int, height: int):
    """将像素尺寸转换为 APIMart 比例+分辨率格式"""
    ratio = width / height
    common_ratios = [
        (1, 1, "1:1"), (3, 2, "3:2"), (2, 3, "2:3"), (4, 3, "4:3"), (3, 4, "3:4"),
        (5, 4, "5:4"), (4, 5, "4:5"), (16, 9, "16:9"), (9, 16, "9:16"),
        (2, 1, "2:1"), (1, 2, "1:2"), (21, 9, "21:9"), (9, 21, "9:21"),
    ]
    best_ratio = min(common_ratios, key=lambda item: abs(ratio - item[0] / item[1]))
    long_edge = max(width, height)
    pixels = width * height
    if long_edge >= 3000 or pixels > 4_500_000:
        resolution = "4k"
    elif long_edge >= 1800 or pixels > 1_800_000:
        resolution = "2k"
    else:
        resolution = "1k"
    return best_ratio[2], resolution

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
    
    response = await app.state.http_client.post(submit_url, headers=headers, json=body)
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
    await asyncio.sleep(INITIAL_POLL_DELAY)
    while time.monotonic() < deadline:
        response = await app.state.http_client.get(task_url, headers=headers)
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
                match = re.fullmatch(r"data:([^;,]+);base64,(.+)", reference, re.DOTALL)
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

def atomic_write_bytes(path, content: bytes):
    """[R14] 先写临时文件再 replace，避免半写文件被读到。
    [P0-4] 临时名唯一（pid+uuid），不再与其他写者共用固定名互相踩踏。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = _temp_path(path)
    try:
        temporary.write_bytes(content)
        temporary.replace(path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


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

async def convert_reference_to_data_url(ref_url: str, max_size: int = 1536, project_id: Optional[str] = None):
    """将本地参考图转换为 data URL"""
    if not ref_url or ref_url.startswith(("http://", "https://")):
        return ref_url
    if ref_url.startswith("/api/projects/"):
        parts = ref_url.split("/")
        if len(parts) < 7:
            return ""
        path = asset_path(parts[5], parts[6], parts[3])
    elif ref_url.startswith("/api/assets/"):
        parts = ref_url.split("/")
        if len(parts) < 5:
            return ""
        path = asset_path(parts[3], parts[4])
    else:
        return ""

    if not path.is_file():
        logger.warning(f"参考图文件不存在: {path}")
        return ""

    try:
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
    except ImportError as error:
        raise HTTPException(status_code=500, detail="当前环境缺少 Pillow，无法处理参考图") from error
    except (OSError, ValueError) as error:
        logger.error(f"图片转换失败: {path}, 错误: {error}")
        return ""

def classify_upstream_model(model_id: str) -> str:
    value = str(model_id or "").lower()
    video_keys = ["veo", "sora", "wan2", "wanx", "doubao-seedance", "doubao-1", "kling", "hailuo", "video", "t2v-", "i2v-", "s2v"]
    if any(key in value for key in video_keys):
        return "video"
    image_keys = ["banana", "image", "dalle", "dall-e", "imagen", "flux", "stable", "sdxl", "midjourney", "nano-banana", "ideogram", "fal-ai", "z-image", "qwen-image", "klein", "seedream", "doubao-seedream", "text-to-image", "image-to-image"]
    if any(key in value for key in image_keys):
        return "image"
    return "text"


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
                match = re.fullmatch(r"data:(image/[^;,]+);base64,(.+)", original_url, re.DOTALL | re.IGNORECASE)
                if not match:
                    image_url = ""
                else:
                    try:
                        if len(base64.b64decode(match.group(2), validate=True)) > MAX_ASSET_BYTES:
                            image_url = ""
                    except (ValueError, binascii.Error):
                        image_url = ""
            elif not original_url.startswith(("http://", "https://")):
                image_url = ""
            else:
                image_url = original_url
            if not image_url:
                raise HTTPException(status_code=400, detail=f"第 {index} 张图片地址无效或图片超过 {MAX_ASSET_MB}MB")
            image_urls.append(image_url)
        return {"success": True, "text": await request_openai_vision(platform, request.model, image_urls, request.prompt)}
    else:
        return {"success": True, "text": await request_openai_text(platform, request.model, request.prompt)}


def agent_chat_job_store(project_id: str):
    return _project_path(project_id) / "agent-chat-tasks.json"


def read_agent_chat_job_store(project_id: str):
    path = agent_chat_job_store(project_id)
    if not path.is_file():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else {}
    except (OSError, ValueError):
        return {}


def write_agent_chat_job_store(project_id: str, jobs: Dict[str, Any]):
    path = agent_chat_job_store(project_id)
    atomic_write_text(path, json.dumps(jobs, ensure_ascii=False, indent=2))  # [P0-4] 唯一 tmp 原子写
    agent_chat_job_projects.update(dict.fromkeys(jobs, project_id))
    for old_key in list(agent_chat_job_projects.keys()):
        if old_key not in jobs and agent_chat_job_projects.get(old_key) == project_id:
            agent_chat_job_projects.pop(old_key, None)


def persist_agent_chat_job(job_id: str):
    job = agent_chat_jobs.get(job_id)
    project_id = str(job.get("projectId") or "") if job else ""
    if not job or not project_id:
        return
    store = read_agent_chat_job_store(project_id)
    cutoff = time.time() - GENERATION_JOB_TTL
    store = {key: value for key, value in store.items() if value.get("status") == "generating" or value.get("completedAt", cutoff) >= cutoff}
    store[job_id] = job
    write_agent_chat_job_store(project_id, store)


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


def load_agent_chat_job(job_id: str):
    job = agent_chat_jobs.get(job_id)
    return job if job else load_persisted_job(job_id, agent_chat_job_projects, agent_chat_jobs, read_agent_chat_job_store)


def public_agent_chat_job(job):
    return {key: value for key, value in job.items() if key not in {"request", "projectId"}}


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
            "error": str(error.detail if isinstance(error, HTTPException) else error),
        })
    finally:
        if agent_chat_jobs[job_id].get("status") != "generating":
            agent_chat_jobs[job_id]["completedAt"] = time.time()
        persist_agent_chat_job(job_id)
        agent_chat_tasks.pop(job_id, None)


async def restore_agent_chat_jobs():
    if not PROJECTS_DIR.is_dir():
        return
    for path in PROJECTS_DIR.glob("*/agent-chat-tasks.json"):
        project_id = path.parent.name
        for job_id, job in read_agent_chat_job_store(project_id).items():
            if not isinstance(job, dict) or job.get("status") != "generating":
                continue
            agent_chat_jobs[job_id] = job
            job.update({
                "status": "interrupted",
                "error": "后端已重启，未完成的 Agent 任务不会自动重新执行，请手动重试",
                "completedAt": time.time(),
            })
            persist_agent_chat_job(job_id)


# Agent 对话路由已迁移至 api/agent.py
# @app.post("/api/agent/chat/jobs/{job_id}")
# @app.get("/api/agent/chat/jobs/{job_id}")
# @app.delete("/api/agent/chat/jobs/{job_id}")
# @app.post("/api/agent/chat")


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


def generated_image_dimensions(url: str, project_id: Optional[str], width: int, height: int):
    try:
        from PIL import Image
        output_dir = project_assets(project_id) if project_id else ASSET_DIR
        with Image.open(output_dir / "output" / Path(unquote(url.rsplit("/", 1)[-1])).name) as image:
            return image.size
    except (OSError, ValueError):
        return width, height


# 统一图片生成协议
async def generate_image_result(request: ImageGenerateRequest, on_image=None, on_task=None, resume_tasks=None, completed_images=None):
    platform = resolve_image_platform(request, load_settings(SETTINGS_FILE))
    protocol = platform.get("protocol", "openai")

    reference_images = []
    for ref_url in request.referenceImages:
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

        output_width, output_height = generated_image_dimensions(local_url, request.projectId, request.width, request.height)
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
            reason = outcome.detail if isinstance(outcome, HTTPException) else str(outcome)
            failed.append({"index": index, "reason": str(reason) or "图片生成失败"})
        else:
            results.append(outcome)
    if failed and not results:
        first_error = next((item for item in completed if isinstance(item, Exception)), None)
        raise first_error if first_error is not None else HTTPException(status_code=502, detail="图片生成失败")
    return {"success": True, "images": sorted(results, key=lambda image: image["index"]), "failed": failed}


def generation_job_store(project_id: str):
    return _project_path(project_id) / "agent-tasks.json"


def read_generation_job_store(project_id: str):
    path = generation_job_store(project_id)
    if not path.is_file():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else {}
    except (OSError, ValueError):
        return {}


def write_generation_job_store(project_id: str, jobs: Dict[str, Any]):
    path = generation_job_store(project_id)
    atomic_write_text(path, json.dumps(jobs, ensure_ascii=False, indent=2))  # [P0-4] 唯一 tmp 原子写
    generation_job_projects.update(dict.fromkeys(jobs, project_id))
    for old_key in list(generation_job_projects.keys()):
        if old_key not in jobs and generation_job_projects.get(old_key) == project_id:
            generation_job_projects.pop(old_key, None)


def write_project_generation_jobs(project_id: str):
    store = read_generation_job_store(project_id)
    cutoff = time.time() - GENERATION_JOB_TTL
    store = {
        key: value for key, value in store.items()
        if isinstance(value, dict) and (value.get("status") == "generating" or float(value.get("completedAt") or 0) >= cutoff)
    }
    for job_id, job in generation_jobs.items():
        if isinstance(job, dict) and str(job.get("projectId") or "") == project_id:
            store[job_id] = job
    write_generation_job_store(project_id, store)


def persist_generation_job(job_id: str):
    job = generation_jobs.get(job_id)
    project_id = str(job.get("projectId") or "") if job else ""
    if not job or not project_id:
        return
    try:
        write_project_generation_jobs(project_id)
    except Exception as error:
        logger.error(f"写盘失败 job={job_id} project={project_id}: {error}")
        raise


def load_generation_job(job_id: str):
    job = generation_jobs.get(job_id)
    return job if job else load_persisted_job(job_id, generation_job_projects, generation_jobs, read_generation_job_store)


def reindex_job_stores():
    """重建 job_id -> project_id 索引（启动、切换数据目录、导入/还原项目数据后调用）"""
    agent_chat_job_projects.clear()
    generation_job_projects.clear()
    if not PROJECTS_DIR.is_dir():
        return
    for basename, index, read_store in (
        ("agent-chat-tasks.json", agent_chat_job_projects, read_agent_chat_job_store),
        ("agent-tasks.json", generation_job_projects, read_generation_job_store),
    ):
        for path in PROJECTS_DIR.glob(f"*/{basename}"):
            index.update(dict.fromkeys(read_store(path.parent.name), path.parent.name))


def public_generation_job(job):
    return {key: value for key, value in job.items() if key not in {"request", "upstreamTasks", "projectId"}}


def prune_generation_job_stores():
    if not PROJECTS_DIR.is_dir():
        return
    cutoff = time.time() - GENERATION_JOB_TTL
    for path in PROJECTS_DIR.glob("*/agent-tasks.json"):
        project_id = path.parent.name
        store = read_generation_job_store(project_id)
        pruned = {
            key: value for key, value in store.items()
            if isinstance(value, dict) and (value.get("status") == "generating" or float(value.get("completedAt") or 0) >= cutoff)
        }
        if pruned != store:
            write_generation_job_store(project_id, pruned)


def cleanup_generation_jobs():
    cutoff = time.time() - GENERATION_JOB_TTL
    expired = [job_id for job_id, job in generation_jobs.items() if job.get("completedAt", float("inf")) < cutoff]
    for job_id in expired:
        generation_jobs.pop(job_id, None)
    prune_generation_job_stores()


async def _job_gc_loop():
    while True:
        await asyncio.sleep(3600)
        cleanup_generation_jobs()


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
                persist_generation_job(job_id)
            except Exception as write_error:
                logger.error(f"写盘失败阻止任务启动 job={job_id} index={index}: {write_error}")
                raise

        async def add_image(image):
            images = generation_jobs[job_id].setdefault("images", [])
            images[:] = [item for item in images if number_or_none(item.get("index")) != number_or_none(image.get("index"))]
            images.append(image)
            try:
                persist_generation_job(job_id)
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
            persist_generation_job(job_id)
        except Exception as write_error:
            logger.error(f"CancelledError写盘失败 job={job_id}: {write_error}")
        raise
    except Exception as error:
        generation_jobs[job_id].update({
            "success": False,
            "status": "error",
            "error": str(error.detail if isinstance(error, HTTPException) else error),
        })
    finally:
        if generation_jobs[job_id].get("status") != "generating":
            generation_jobs[job_id]["completedAt"] = time.time()
        try:
            persist_generation_job(job_id)
        except Exception as write_error:
            logger.error(f"finally块写盘失败 job={job_id}: {write_error}")
        generation_tasks.pop(job_id, None)


def number_or_none(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


async def restore_generation_jobs():
    if not PROJECTS_DIR.is_dir():
        return
    for path in PROJECTS_DIR.glob("*/agent-tasks.json"):
        project_id = path.parent.name
        for job_id, job in read_generation_job_store(project_id).items():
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
                job.update({"success": False, "status": "error", "error": mask_secrets(str(error)), "completedAt": time.time()})
                persist_generation_job(job_id)


# 图片生成路由已迁移至 api/generation.py
# @app.post("/api/generate/image")
# @app.post("/api/generate/image/jobs/{job_id}")
# @app.get("/api/generate/image/jobs/{job_id}")
# @app.delete("/api/generate/image/jobs/{job_id}")

# 图片理解：使用配置平台的 OpenAI 兼容视觉模型
@app.post("/api/image-to-text")
async def image_to_text(request: ImageToTextRequest):
    platform = resolve_text_platform(request, load_settings(SETTINGS_FILE))
    image_urls = []
    for index, image_url in enumerate(request.imageUrls, start=1):
        original_url = image_url.strip()
        image_url = original_url
        if image_url.startswith(("/api/assets/", "/api/projects/")):
            image_url = await convert_reference_to_data_url(image_url, project_id=request.projectId)
        elif image_url.startswith("data:"):
            match = re.fullmatch(r"data:(image/[^;,]+);base64,(.+)", image_url, re.DOTALL | re.IGNORECASE)
            if not match:
                image_url = ""
            else:
                try:
                    if len(base64.b64decode(match.group(2), validate=True)) > MAX_ASSET_BYTES:
                        image_url = ""
                except (ValueError, binascii.Error):
                    image_url = ""
        elif not image_url.startswith(("http://", "https://")):
            image_url = ""
        if not image_url:
            raise HTTPException(status_code=400, detail=f"第 {index} 张图片地址无效或图片超过 {MAX_ASSET_MB}MB")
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
    total = 0
    for info in archive.infolist():
        if info.is_dir():
            continue
        if info.file_size < 0 or info.file_size > MAX_IMPORT_BYTES:
            raise HTTPException(status_code=400, detail="导入数据包过大")
        if info.compress_size and info.file_size / max(info.compress_size, 1) > MAX_IMPORT_RATIO:
            raise HTTPException(status_code=400, detail="导入数据包压缩比异常")
        total += info.file_size
        if total > MAX_IMPORT_BYTES:
            raise HTTPException(status_code=400, detail="导入数据包过大")


def _extract_import_projects(archive, names, root: str, staging: Path):
    (staging / "projects").mkdir(parents=True, exist_ok=True)
    (staging / "assets").mkdir(parents=True, exist_ok=True)
    (staging / "templates").mkdir(parents=True, exist_ok=True)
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
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(archive.read(name))
    (staging / "projects.json").write_bytes(archive.read(f"{root}projects.json"))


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


def _restore_backup(backup: Path, includeConfig: bool, includeProject: bool):
    with zipfile.ZipFile(backup) as archive:
        names = {zip_member_path(name, DATA_DIR).as_posix() for name in archive.namelist()}
        root = "zhenhui-canvas-backup/"
        if includeConfig and f"{root}settings.json" in names:
            imported = json.loads(archive.read(f"{root}settings.json").decode("utf-8"))
            _decrypt_api_keys(imported)
            _write_settings(normalize_settings(imported))
        if includeProject:
            staging = DATA_DIR / f".restore-{uuid.uuid4().hex}"
            try:
                _extract_import_projects(archive, names, root, staging)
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
    return FileResponse(target, media_type=image_media_type(filename))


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


@app.post("/api/storage/import")
async def import_storage(request: Request, includeConfig: bool = True, includeProject: bool = True):
    if not includeConfig and not includeProject:
        raise HTTPException(status_code=400, detail="至少选择一项导入数据")
    source = DATA_DIR / f".import-{uuid.uuid4().hex}.zip"
    staging = None
    backup = None
    applied_config = False
    applied_project = False
    written = 0
    undecryptable = []
    try:
        with source.open("wb") as target:
            async for chunk in request.stream():
                written += len(chunk)
                if written > MAX_IMPORT_BYTES:
                    raise HTTPException(status_code=400, detail="导入数据包过大")
                target.write(chunk)
        with zipfile.ZipFile(source) as archive:
            _check_import_zip_budget(archive)
            names = {zip_member_path(name, DATA_DIR).as_posix() for name in archive.namelist()}
            root = "zhenhui-canvas-backup/"
            manifest_name = f"{root}manifest.json"
            if manifest_name not in names:
                raise HTTPException(status_code=400, detail="不是有效的 ZhenHui Canvas 数据包")
            manifest = json.loads(archive.read(manifest_name).decode("utf-8"))
            if int(manifest.get("version", 0)) != 2:
                raise HTTPException(status_code=400, detail="只支持多项目数据包")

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
            if includeProject:
                imported_index = json.loads(archive.read(f"{root}projects.json").decode("utf-8"))
                if not isinstance(imported_index.get("projects"), list) or not imported_index.get("activeProjectId"):
                    raise HTTPException(status_code=400, detail="项目索引无效")
            backup = create_backup(includeConfig, includeProject)
            if includeConfig:
                imported = json.loads(archive.read(f"{root}settings.json").decode("utf-8"))
                _decrypt_api_keys(imported)
                restored = normalize_settings(imported)
                undecryptable = [p.get("id") for p in restored.get("platforms", []) if is_encrypted(str(p.get("apiKey", "")))]
                translation = restored.get("translationPlatform") or {}
                if is_encrypted(str(translation.get("apiKey", ""))):
                    undecryptable.append("translationPlatform")
                if undecryptable:
                    logger.warning(f"备份中的 API Key 无法在本机解密（.key 不匹配），需在设置中重新填写: {undecryptable}")
                _write_settings(restored)
                applied_config = True
            if includeProject:
                staging = DATA_DIR / f".import-staging-{uuid.uuid4().hex}"
                _extract_import_projects(archive, names, root, staging)
                _validate_staged_projects(staging)  # [P0-3] 落盘前先校验，恶意 payload 直接拒绝
                applied_project = True
                _swap_imported_project_dirs(staging)
    except HTTPException:
        if backup and (applied_config or applied_project):
            try:
                _restore_backup(backup, applied_config, applied_project)
            except Exception:
                logger.exception("导入失败后回滚备份失败")
        raise
    except (zipfile.BadZipFile, UnicodeDecodeError, ValueError, OSError) as error:
        if backup and (applied_config or applied_project):
            try:
                _restore_backup(backup, applied_config, applied_project)
            except Exception:
                logger.exception("导入失败后回滚备份失败")
        # [P0-9] 异常原文可能含本机路径/内部结构，只写日志；响应仅回错误类型
        logger.warning("[P0-9] 导入数据包无效: %s", error)
        raise HTTPException(status_code=400, detail=f"数据包无效或已损坏（{type(error).__name__}）") from error
    finally:
        source.unlink(missing_ok=True)
        if staging:
            shutil.rmtree(staging, ignore_errors=True)
    result = {"success": True, "imported": {}, **storage_layout()}
    if includeConfig:
        result["imported"]["config"] = True
        if undecryptable:
            result["notice"] = f"以下 API Key 无法在本机解密（备份密钥 .key 不匹配），需在设置中重新填写：{'、'.join(undecryptable)}"
            result["undecryptable"] = undecryptable
    if includeProject:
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
                    payload = project_dict(ProjectModel(**json.loads(path.read_text(encoding="utf-8"))))
                except (OSError, ValueError):
                    logger.error("[P0-1] 导入后广播读取项目失败，跳过: %s", project_id)
                    continue
                await broadcast_project(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), project_id=project_id)
    return result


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
        return project_dict(ProjectModel(**payload))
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
        try: existing = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError): pass
    payload = project_dict(project)
    # [R11] 区分"字段缺失"(legacy 无基线) 与显式 revision=0：仅存量文件带 revision 时才判过期。
    # 前端回显服务端 revision（main.js :306 发送 / :479 回填，409 时重载），不自增，< 判定安全。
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
    return FileResponse(target, media_type=image_media_type(filename))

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
    queue: asyncio.Queue = asyncio.Queue(maxsize=SSE_QUEUE_MAXSIZE)
    queue.client_id = clientId
    queue.project_id = projectId
    PROJECT_SUBSCRIBERS.add(queue)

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

    return StreamingResponse(event_generator(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# 部分资源管理路由已迁移至 api/asset.py（共 3 条；projects/templates 资源路由仍在下方）
# @app.post("/api/assets")
# @app.get("/api/assets/{kind}/{filename}")
# @app.delete("/api/assets/{kind}/{filename}")

# 启动服务
if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)

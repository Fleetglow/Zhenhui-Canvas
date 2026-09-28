import copy
import logging
import math
import re
import uuid
from datetime import datetime
from pathlib import Path
from typing import Dict
from urllib.parse import urlparse

from fastapi import HTTPException
from models import ProjectModel
from utils import mask_payload, mask_secrets

logger = logging.getLogger(__name__)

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
    for key in ("events", "toolHistory", "lastToolResults", "pendingOperations", "result", "currentRequest", "request"):
        if key in copy_of_job:
            copy_of_job[key] = copy.deepcopy(copy_of_job[key])
    return copy_of_job


def project_dict(project: ProjectModel):
    return project.model_dump() if hasattr(project, "model_dump") else project.dict()


def strip_prompt_layout_directives(text: str) -> str:
    return re.sub(r"[^，。；;]*(?:比例|横版|竖版|横向|纵向|构图)[^，。；;]*[，。；;]?", "", text).strip()


def number_or_none(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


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

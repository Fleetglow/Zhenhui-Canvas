import logging
import uuid

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response
from utils import mask_payload

logger = logging.getLogger(__name__)


def build_router(config, index_service, settings_service, sse_service):
    router = APIRouter()

    @router.get("/api/health")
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
            config.data_dir.mkdir(parents=True, exist_ok=True)
            probe = config.data_dir / f".health-{uuid.uuid4().hex}"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
        except OSError:
            logger.exception("[P0-1] 健康检查：数据目录不可写")
            mark("dataDir", f"数据目录不可写（{config.data_dir}）")
        try:
            index = index_service._read_index()
            if not index.get("projects"):
                mark("index", "项目索引为空")
        except Exception:
            logger.exception("[P0-1] 健康检查：项目索引不可读")
            mark("index", "项目索引不可读")
        try:
            settings_service.load_settings()
        except Exception:
            logger.exception("[P0-1] 健康检查：设置不可读")
            mark("settings", "设置不可读")
        if unavailable:
            content = {"status": "degraded", "version": "0.1.0", "unavailable": unavailable, "sse": sse_service._sse_stats()}
            if reasons:
                content["reason"] = "；".join(reasons)
            return JSONResponse(status_code=503, content=content)
        return {"status": "ok", "version": "0.1.0", "sse": sse_service._sse_stats()}


    @router.post("/api/csp-report")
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

    return router

import logging

from constants import _ALLOWED_ORIGINS, MAX_IMPORT_BYTES
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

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


class SecurityHeadersMiddleware:
    _HEADERS = [
        (b"x-content-type-options", b"nosniff"),
        (b"referrer-policy", b"no-referrer"),
        (b"x-frame-options", b"DENY"),
        # report-only：先观察，不阻断渲染
        #
        # script-src **故意不带** 'unsafe-inline'：report-only 不会阻断，去掉它才能让
        # 「内联脚本」这一类违例真正上报出来。保留 'unsafe-inline' 的话，最需要观察的
        # 违例永远收不到，灰度就失去意义。
        # 'report-sample' 让上报体带上违规代码片段，便于据此决定「加 hash 后切 enforce」。
        #
        # 已消除的两类永久违例（前端同改，见 frontend/vite.config.js 顶部注释）：
        # 换肤引导脚本外置为 public/theme-bootstrap.js；PixiJS 的 new Function 由
        # src/main.js 的 `import 'pixi.js/unsafe-eval'` 换成 polyfill。
        #
        # 桌面版由 FastAPI 提供前端页面，使用这里的头；浏览器版由 Vite 提供页面。
        # 两份策略需保持一致（有测试断言）。
        #
        # 只给 report-uri、不给 report-to：report-to 需要配套的 Report-To 响应头才生效，
        # 只写指令等于死配置；report-uri 虽被标记为弃用，但仍是当前浏览器唯一可直接工作的通道。
        (b"content-security-policy-report-only", (
            b"default-src 'self'; "
            b"img-src 'self' data: blob:; "
            b"style-src 'self' 'unsafe-inline'; "
            b"script-src 'self' 'report-sample'; "
            # Vite HMR 客户端在 WebSocket ping 不通时退化为 `new SharedWorker(blobURL)`，
            # worker-src 未指定会一路回退到 default-src 'self'，blob: 不在其中即报违例。
            # 'self' 不能省：显式声明后只有列出的来源允许，只写 blob: 会挡掉 pixi 的
            # 同 origin URL Worker（产物里的 webworkerAll chunk）。
            b"worker-src 'self' blob:; "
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


class CrossSiteGuardMiddleware:
    """[P0-2] 拒绝来自非白名单 Origin / 明确跨站的请求。

    规则：
      1. 带 Origin 且既不在白名单也不是本机同源 → 403；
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
        # Vite 保留浏览器的 Host，端口变化时同源请求仍可通过检查。
        host = headers.get(b"host", b"").decode("latin-1")
        same_local_origin = (
            host.split(":", 1)[0] in {"127.0.0.1", "localhost"}
            and origin == f"{scope.get('scheme', 'http')}://{host}"
        )
        if (origin and origin not in _ALLOWED_ORIGINS and not same_local_origin) or fetch_site == "cross-site":
            logger.warning("拦截跨站请求: path=%s origin=%r sec-fetch-site=%r", scope.get("path"), origin, fetch_site)
            await JSONResponse(status_code=403, content=_error_body("拒绝跨站请求"))(scope, receive, send)
            return
        await self.app(scope, receive, send)

"""统一错误处理中间件"""
import logging
from fastapi import Request, status
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from utils.api_error import ApiError
from utils.error_handlers import mask_secrets

logger = logging.getLogger(__name__)


async def api_error_handler(request: Request, exc: ApiError) -> JSONResponse:
    """处理自定义 ApiError"""
    logger.warning(
        f"API 错误: {request.url.path}, "
        f"status={exc.status_code}, "
        f"code={exc.error_code}, "
        f"message={mask_secrets(exc.message)}"
    )
    return JSONResponse(
        status_code=exc.status_code,
        content=exc.to_dict()
    )


async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """处理标准 HTTPException"""
    detail = mask_secrets(exc.detail)
    if exc.status_code == 502:
        logger.warning(
            f"上游错误: {request.url.path}, "
            f"detail={detail}"
        )
    elif exc.status_code >= 500:
        logger.error(
            f"服务器错误: {request.url.path}, "
            f"status={exc.status_code}, "
            f"detail={detail}"
        )
    elif exc.status_code == 404:
        logger.debug(f"资源不存在: {request.url.path}")
    elif exc.status_code >= 400:
        logger.warning(
            f"客户端错误: {request.url.path}, "
            f"status={exc.status_code}, "
            f"detail={detail}"
        )

    # error 与 detail 同值，兼容新旧前端（前端 apiErrorMessage 同时读取两键）
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": detail, "detail": detail},
        headers=getattr(exc, "headers", None)
    )


async def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    """处理请求参数验证错误"""
    # 只取 loc/type/msg，不带 input 原值——ImageGenerateRequest 的 referenceImages 含 base64 data URL，单条即可打爆日志轮转
    details = [
        {"loc": e.get("loc"), "type": e.get("type"), "msg": mask_secrets(e.get("msg"))}
        for e in exc.errors()
    ]
    logger.warning(
        f"参数验证失败: {request.url.path}, "
        f"errors={details}"
    )
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        content={"error": "请求参数无效", "detail": "请求参数无效", "details": details}
    )


async def general_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """处理未捕获的异常"""
    logger.error(
        f"未处理异常: {request.url.path}, "
        f"error={exc}",
        exc_info=True
    )
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"error": "服务器内部错误", "detail": "服务器内部错误"}
    )

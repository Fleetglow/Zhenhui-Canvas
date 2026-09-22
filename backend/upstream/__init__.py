"""上游 API 适配层（R-30）。

从 ``main.py`` 逐步迁入的「与上游模型服务打交道」那一层：请求编码、响应解码、
平台/模型判定。搬迁按两步走：

- 第一步（本次）：只搬**无状态纯函数**，函数体原样搬迁、零行为变更，``main.py``
  仍以同名暴露，调用点一个都不用改（与 R-29 搬 ``utils/media.py`` 同一手法）。
- 第二步（待立项）：``request_*`` 协程。它们牵扯 httpx 客户端、重试与错误分类，
  风险高一个量级，需要单独的保护网与迁移计划。

刻意**不**放这里的东西：
- 平台配置解析（``resolve_image_platform`` / ``resolve_text_platform`` /
  ``resolve_platform_validation_draft`` 等）—— 属于 R-32 的 platforms 范畴；
- 存储层（``asset_path`` 等）—— 属于数据目录，不是上游适配。
"""

# [U-04] 显式导出面：本层目前只有第一步搬入的无状态纯函数。
# 第二步搬入 request_* 协程后，请同步更新这里 —— 否则 from upstream import * 会
# 静默少导出（不报错，只是名字不存在），排查起来很费劲。
from upstream.adapt import (
    MAX_ASSET_BYTES,
    classify_upstream_model,
    convert_size_to_apimart,
    extract_chat_content,
    normalize_image_url,
)

__all__ = [
    "MAX_ASSET_BYTES",
    "classify_upstream_model",
    "convert_size_to_apimart",
    "extract_chat_content",
    "normalize_image_url",
]

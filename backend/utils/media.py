"""媒体类型判定与资源响应工具

R-29：从 ``main.py`` 搬入的无状态纯函数与常量（零行为变更，函数体原样搬迁）。
集中放这里是为了让「图片类型判定」这一职责有唯一归属，上传路径、导入校验、
资源响应三处原本各自引用散落在 main.py 的常量表。

已知例外：`sniff_image_mime` 改为真正的魔数优先 —— 搬迁时的 docstring 就写着
「魔数优先、声明兜底」，但函数体是声明命中白名单就直接返回，魔数根本不跑，
两者相反。现在按注释的语义对齐（declared 降级为魔数认不出时的兜底）。
"""

from pathlib import Path
from typing import Optional

from fastapi.responses import FileResponse

# 已识别的 MIME -> 扩展名（导入/生成时用它反查该存成什么后缀）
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


def sniff_image_mime(content: bytes, declared: Optional[str] = None) -> Optional[str]:
    """按魔数判定图片真实类型；认不出返回 None。

    ``declared`` 是上游声明的 Content-Type，只在魔数认不出时作为兜底 ——
    魔数优先、声明兜底，避免上游乱报类型导致我们存下错误扩展名。
    """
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
    # 魔数认不出才看声明：declared 是客户端/上游可控输入，不能反过来压过文件内容
    declared = (declared or "").split(";", 1)[0].strip().lower()
    if declared == "image/jpg":
        declared = "image/jpeg"
    return declared if declared in IMAGE_MIME_EXTENSIONS else None


def image_media_type(filename: str) -> str:
    return IMAGE_EXT_MIME.get(Path(filename).suffix.lstrip(".").lower(), "application/octet-stream")


def asset_file_response(target: Path, filename: str) -> FileResponse:
    """[R-10] 非图片类型一律强制下载。

    未知扩展名此前只回 `application/octet-stream`：虽然通常触发下载，但浏览器仍可能
    按内容嗅探渲染（当时没有 nosniff 兜底），构成内容伪造 / 理论存储型 XSS 面。
    这里对非图片类型显式加 `Content-Disposition: attachment`，与 nosniff 一起形成兜底。
    传 `filename=` 而不是手写 headers：Starlette 会按 RFC 5987 生成
    `attachment; filename*=utf-8''…`，下载名不再退化为 URL 末段（且中文名可用）。
    """
    media_type = image_media_type(filename)
    if media_type == "application/octet-stream":
        return FileResponse(target, media_type=media_type, filename=filename)
    return FileResponse(target, media_type=media_type)

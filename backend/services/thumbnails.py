"""Disposable, versioned image derivatives; original assets are never modified."""
import asyncio
import hashlib
import io
import json
import logging
import os
import re
import struct
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import Response
from PIL import Image, UnidentifiedImageError

from utils.file_utils import atomic_write_bytes, atomic_write_text

logger = logging.getLogger(__name__)
EDGES = {256, 512, 1024, 2048}
MAX_PIXELS = 40_000_000
CACHE_BYTES = 2 * 1024**3
ALGORITHM = "thumb-v2"
FORMATS = {"JPEG", "PNG", "WEBP", "BMP"}


def unavailable():
    return HTTPException(503, "缩略图暂时不可用，请重试", headers={"Retry-After": "2"})


class ThumbnailService:
    def __init__(self, config):
        self.config = config
        self._pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="thumbnail")
        self._flights = {}
        self._lock = threading.RLock()
        self._active = set()
        self._closed = False

    async def _submit(self, key, function, *args):
        if self._closed:
            raise unavailable()
        future = self._flights.get(key)
        if future is None:
            if len(self._flights) >= 32:
                raise unavailable()
            future = asyncio.get_running_loop().run_in_executor(self._pool, function, *args)
            self._flights[key] = future

            def finished(done):
                self._flights.pop(key, None)
                # Retrieve failures even when every HTTP waiter has disconnected.
                if not done.cancelled():
                    done.exception()

            future.add_done_callback(finished)
        # Capacity belongs to the actual job, not to any one HTTP waiter.
        return await asyncio.shield(future)

    async def response(self, source: Path, edge: int, if_none_match: str = None):
        if edge not in EDGES:
            raise HTTPException(400, "无效的缩略图档位")
        if source.name in {"", ".", ".."} or any(char in source.name for char in (":", "\\", "/", "\x00")):
            raise HTTPException(400, "无效的图片资源路径")
        root = self.config.data_dir.resolve()
        try:
            identity = source.resolve()
        except (OSError, ValueError, RuntimeError):
            raise HTTPException(400, "无效的图片资源路径") from None
        # Conditional probes never share a result with an unconditional request.
        body, media_type, headers = None, None, {}
        if if_none_match:
            _, _, headers = await self._submit(
                ("validate", str(root), str(identity), edge, if_none_match),
                self._generate_image, root, source, edge, if_none_match
            )
        if not headers:
            body, media_type, headers = await self._submit(
                (str(root), str(identity), edge), self._generate, root, source, edge
            )
        try:
            self._check(root, source, source.resolve(), headers["X-Image-Version"])
        except FileNotFoundError:
            raise HTTPException(404, "图片资源不存在") from None
        except OSError:
            raise unavailable() from None
        return Response(status_code=304, headers=headers) if body is None else Response(body, media_type=media_type, headers=headers)

    def _source(self, root, source):
        if self.config.data_dir.resolve() != root:
            raise unavailable()
        if source.name in {"", ".", ".."} or any(char in source.name for char in (":", "\\", "/", "\x00")):
            raise HTTPException(400, "无效的图片资源路径")
        try:
            parts = source.relative_to(self.config.data_dir).parts
        except ValueError:
            try:
                parts = source.relative_to(root).parts
            except ValueError:
                raise HTTPException(400, "无效的图片资源路径") from None
        assets = root / "assets"
        if len(parts) == 5 and parts[0] == "conversations" and re.fullmatch(r"[a-f0-9]{32}", parts[1]) and parts[2] == "assets":
            assets = root / "conversations" / parts[1] / "assets"
            if assets.resolve() != assets:
                raise HTTPException(400, "无效的图片资源路径")
        resolved = source.resolve()
        try:
            relative = resolved.relative_to(assets.resolve())
        except ValueError:
            raise HTTPException(400, "无效的图片资源路径") from None
        # Reject an asset-root symlink escaping the data directory as well.
        if not assets.resolve().is_relative_to(root) or len(relative.parts) != 2 or relative.parts[0] not in self.config.asset_types:
            raise HTTPException(400, "无效的图片资源路径")
        relative = resolved.relative_to(root)
        stat = resolved.stat()
        if not resolved.is_file():
            raise HTTPException(404, "图片资源不存在")
        fingerprint = (str(root), str(resolved), stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, ALGORITHM)
        version = hashlib.sha256(repr(fingerprint).encode()).hexdigest()
        return resolved, relative, version

    def _check(self, root, source, resolved, version):
        current, _, current_version = self._source(root, source)
        if current != resolved or current_version != version:
            raise unavailable()

    @staticmethod
    def _orientation(image, source):
        # Pillow's PNG getexif() calls load(); scan chunk headers instead, including
        # eXIf after IDAT, so a hot-cache request never decompresses source pixels.
        if image.format == "PNG":
            with source.open("rb") as stream:
                stream.seek(8)
                while True:
                    header = stream.read(8)
                    if len(header) != 8:
                        break
                    size, kind = struct.unpack(">I4s", header)
                    if kind == b"eXIf":
                        if size > 1024 * 1024:
                            raise HTTPException(415, "图片方向元数据过大")
                        exif = Image.Exif()
                        exif.load(stream.read(size))
                        return exif.get(274, 1)
                    if kind == b"IEND":
                        break
                    stream.seek(size + 4, 1)
            return 1
        return image.getexif().get(274, 1)

    @staticmethod
    def _render(image, orientation, edge, output_format):
        operations = {2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180,
                      4: Image.Transpose.FLIP_TOP_BOTTOM, 5: Image.Transpose.TRANSPOSE,
                      6: Image.Transpose.ROTATE_270, 7: Image.Transpose.TRANSVERSE,
                      8: Image.Transpose.ROTATE_90}
        # Do not duplicate full-size RGB/RGBA pixels when conversion is unnecessary.
        mode = "RGBA" if output_format == "PNG" else "RGB"
        converted = image if image.mode == mode else image.convert(mode)
        oriented = converted
        try:
            if orientation in operations:
                oriented = converted.transpose(operations[orientation])
            oriented.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            oriented.info.clear()  # Pixels already oriented; do not retain EXIF rotation.
            output = io.BytesIO()
            oriented.save(output, format=output_format, **({"quality": 85} if output_format == "JPEG" else {}))
            return output.getvalue()
        finally:
            if oriented is not converted:
                oriented.close()
            if converted is not image:
                converted.close()

    def _cache_root(self, root):
        cache = root / "thumbnail-cache"
        if cache.is_symlink() or cache.resolve().parent != root:
            raise unavailable()
        return cache

    def _generate(self, root, source, edge):
        active = (str(root), str(source.resolve()), edge)
        with self._lock:
            self._active.add(active)
        try:
            return self._generate_image(root, source, edge)
        finally:
            with self._lock:
                self._active.discard(active)

    def _generate_image(self, root, source, edge, if_none_match=None):
        try:
            resolved, relative, version = self._source(root, source)
            with resolved.open("rb") as stream, Image.open(stream) as image:
                width, height = image.size
                if width <= 0 or height <= 0 or width * height > MAX_PIXELS:
                    raise HTTPException(413, "图片像素超过缩略图安全上限")
                if image.format not in FORMATS or getattr(image, "is_animated", False) or getattr(image, "n_frames", 1) != 1 or image.mode not in {"1", "L", "LA", "P", "RGB", "RGBA", "CMYK"}:
                    raise HTTPException(415, "不支持此图片的缩略图转换")
                orientation = self._orientation(image, resolved)
                if orientation in {5, 6, 7, 8}:
                    width, height = height, width
                output_format = "PNG" if "A" in image.getbands() or "transparency" in image.info else "JPEG"
                extension = "png" if output_format == "PNG" else "jpg"
                headers = {"X-Image-Width": str(width), "X-Image-Height": str(height),
                           "X-Image-Version": version, "X-Thumbnail-Original": "0",
                           "ETag": f'"{version}-{edge}-{extension}"', "Cache-Control": "private, no-cache"}
                if if_none_match is not None:
                    tags = {tag.strip().removeprefix("W/") for tag in if_none_match.split(",")}
                    self._check(root, source, resolved, version)
                    return None, None, headers if "*" in tags or headers["ETag"] in tags else {}
                identity = hashlib.sha256(str(resolved).encode()).hexdigest()
                cache = self._cache_root(root)
                target = cache / f"{identity}.{version}.{edge}.{extension}"
                metadata = target.with_suffix(target.suffix + ".json")
                with self._lock:
                    self._check(root, source, resolved, version)
                    if target.is_symlink() or metadata.is_symlink():
                        raise unavailable()
                    body = target.read_bytes() if target.is_file() and metadata.is_file() else None
                    if body is not None and time.time() - target.stat().st_mtime > 60:
                        os.utime(target, None)
                if body is None:
                    try:
                        body = self._render(image, orientation, edge, output_format)
                    except OSError:
                        raise HTTPException(415, "图片损坏或不支持缩略图转换") from None
                    with self._lock:
                        self._check(root, source, resolved, version)
                        cache.mkdir(parents=True, exist_ok=True)
                        atomic_write_bytes(target, body)
                        try:
                            atomic_write_text(metadata, json.dumps({"source": relative.as_posix(), "sourceRoot": "data", "version": version}))
                        except BaseException:
                            target.unlink(missing_ok=True)
                            raise
                self._check(root, source, resolved, version)
                return body, "image/png" if extension == "png" else "image/jpeg", headers
        except HTTPException:
            raise
        except FileNotFoundError:
            raise HTTPException(404, "图片资源不存在") from None
        except (Image.DecompressionBombError, Image.DecompressionBombWarning):
            raise HTTPException(413, "图片像素超过缩略图安全上限") from None
        except (UnidentifiedImageError, SyntaxError, ValueError, EOFError, struct.error):
            raise HTTPException(415, "图片损坏或不支持缩略图转换") from None
        except OSError:
            # Decoder errors and filesystem failures must never expose paths.
            raise unavailable() from None
        except Exception:
            logger.exception("缩略图生成失败")
            raise unavailable() from None

    async def invalidate(self, source):
        root = self.config.data_dir.resolve()
        try:
            await self._submit(("invalidate", str(root), str(source)), self._invalidate, root, source)
        except HTTPException:
            # Missing sources cannot be served; GC retries cleanup if admission is full.
            logger.warning("缩略图失效清理延后至 GC")

    def _invalidate(self, root, source):
        # Identity is the shared physical asset, never the referencing project.
        try:
            identity = hashlib.sha256(str(source.resolve()).encode()).hexdigest()
            with self._lock:
                for file in self._cache_root(root).glob(f"{identity}.*"):
                    if self.config.data_dir.resolve() != root:
                        return
                    file.unlink(missing_ok=True)
        except OSError:
            logger.warning("缩略图失效清理失败", exc_info=True)
        except HTTPException:
            logger.warning("缩略图缓存目录不可用")

    def _gc(self, root):
        try:
            cache = self._cache_root(root)
            now = time.time()

            def stamp(file):
                if file.is_symlink():
                    return None
                try:
                    stat = file.stat()
                    return (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
                except FileNotFoundError:
                    return None

            def valid(meta, target):
                if not isinstance(meta, dict):
                    return False
                try:
                    source_root = root if meta.get("sourceRoot") == "data" else root / "assets"
                    _, _, version = self._source(root, source_root / meta["source"])
                    return meta["version"] == version and target.is_file() and not target.is_symlink()
                except (HTTPException, OSError, ValueError, KeyError, TypeError):
                    return False

            def remove(files, snapshots, meta=None):
                # Only final per-entry checks/deletion serialize with publication.
                with self._lock:
                    if self.config.data_dir.resolve() != root or self._cache_root(root) != cache:
                        return False
                    identity = files[0].name.split(".", 1)[0]
                    if any(storage == str(root) and hashlib.sha256(path.encode()).hexdigest() == identity
                           for storage, path, _ in self._active):
                        return False
                    if any(file.is_symlink() or stamp(file) != snapshot for file, snapshot in zip(files, snapshots)):
                        return False
                    if meta is not None and valid(meta, files[0]):
                        return False
                    for file in files:
                        file.unlink(missing_ok=True)
                    return True

            # Directory enumeration, JSON reads, source checks and sorting stay outside lock.
            entries = []
            for file in cache.iterdir() if cache.is_dir() else ():
                if self.config.data_dir.resolve() != root:
                    return
                try:
                    snapshot = stamp(file)
                    if snapshot is None or not file.is_file():
                        continue
                    if file.name.endswith(".tmp"):
                        if now - snapshot[3] / 1_000_000_000 > 3600:
                            remove([file], [snapshot])
                    elif file.suffix == ".json":
                        target = file.with_suffix("")
                        target_stamp = stamp(target)
                        try:
                            meta = json.loads(file.read_text(encoding="utf-8"))
                        except (OSError, ValueError):
                            meta = {}
                        if not valid(meta, target):
                            remove([target, file], [target_stamp, snapshot], meta)
                    else:
                        metadata = file.with_suffix(file.suffix + ".json")
                        metadata_stamp = stamp(metadata)
                        if metadata_stamp is None:
                            if now - snapshot[3] / 1_000_000_000 > 3600:
                                remove([file, metadata], [snapshot, None])
                        else:
                            entries.append((snapshot[3], snapshot[2], file, snapshot, metadata_stamp))
                except OSError:
                    logger.warning("缩略图 GC 条目清理失败", exc_info=True)
            total = sum(size for _, size, _, _, _ in entries)
            for _, size, file, snapshot, metadata_stamp in sorted(entries):
                if total <= CACHE_BYTES:
                    break
                if remove([file, file.with_suffix(file.suffix + ".json")], [snapshot, metadata_stamp]):
                    total -= size
        except (OSError, HTTPException):
            logger.warning("缩略图 GC 失败", exc_info=True)

    async def collect(self):
        root = self.config.data_dir.resolve()
        await self._submit(("gc", str(root)), self._gc, root)

    async def close(self):
        self._closed = True
        try:
            root = self.config.data_dir.resolve()
            gc_key = ("gc", str(root))
            gc_future = self._flights.get(gc_key)
            other_work_running = any(key != gc_key for key in self._flights)
            # 启动期 GC 成功且期间没有其他缩略图任务时直接复用；否则关闭前再做一次最终清理。
            await asyncio.gather(*self._flights.values(), return_exceptions=True)
            gc_succeeded = (
                gc_future is not None
                and not gc_future.cancelled()
                and gc_future.exception() is None
            )
            if not gc_succeeded or other_work_running:
                await asyncio.get_running_loop().run_in_executor(self._pool, self._gc, root)
        finally:
            await asyncio.to_thread(self._pool.shutdown, wait=True)

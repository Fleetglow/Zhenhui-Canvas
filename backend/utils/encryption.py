"""API Key 本地加密工具

v2（enc:v2:）：Windows DPAPI（CryptProtectData），密钥绑定当前用户账户，
本机无密钥文件落盘，拷走 settings.json 也无法在别的账户/机器解密。

v1（enc:v1:，遗留）：XOR + 本机 .key 文件，仅防肉眼。仅用于读取旧数据——
load 时解出明文，下次保存自动升级为 v2，无需显式迁移。

非 Windows 或 DPAPI 不可用时回退 v1。
"""
import base64
import ctypes
import ctypes.wintypes as wintypes
import logging
import os
import secrets
from pathlib import Path

logger = logging.getLogger(__name__)

PREFIX_V1 = "enc:v1:"
PREFIX_V2 = "enc:v2:"


# ---------- DPAPI (v2) ----------

class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_crypt(data: bytes, protect: bool) -> bytes:
    if os.name != "nt":
        raise OSError("DPAPI 仅支持 Windows")
    buf = ctypes.create_string_buffer(data, len(data))
    blob_in = _DATA_BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))
    blob_out = _DATA_BLOB()
    func = ctypes.windll.crypt32.CryptProtectData if protect else ctypes.windll.crypt32.CryptUnprotectData
    if not func(ctypes.byref(blob_in), None, None, None, None, 0, ctypes.byref(blob_out)):
        raise OSError(f"{'CryptProtectData' if protect else 'CryptUnprotectData'} 调用失败")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(blob_out.pbData)


# ---------- XOR (v1, 遗留/回退) ----------

def get_encryption_key(config_dir: Path) -> bytes:
    """获取或生成 v1 混淆密钥"""
    key_file = config_dir / ".key"
    config_dir.mkdir(parents=True, exist_ok=True)

    if key_file.exists():
        return key_file.read_bytes()

    key = secrets.token_bytes(32)
    key_file.write_bytes(key)
    if os.name == 'nt':
        try:
            ctypes.windll.kernel32.SetFileAttributesW(str(key_file), 2)  # FILE_ATTRIBUTE_HIDDEN
        except Exception:
            pass
    return key


def _xor(data: bytes, key: bytes) -> bytes:
    return bytes(byte ^ key[i % len(key)] for i, byte in enumerate(data))


# ---------- 对外接口 ----------

def encrypt_api_key(plain_key: str, config_dir: Path) -> str:
    """加密 API Key，优先 DPAPI（v2），失败回退 XOR（v1）；已加密原样返回"""
    if not plain_key or is_encrypted(plain_key):
        return plain_key
    raw = plain_key.encode('utf-8')
    try:
        return PREFIX_V2 + base64.b64encode(_dpapi_crypt(raw, protect=True)).decode('ascii')
    except OSError as error:
        logger.warning(f"DPAPI 不可用，回退 XOR 混淆: {error}")
        key = get_encryption_key(config_dir)
        return PREFIX_V1 + base64.b64encode(_xor(raw, key)).decode('ascii')


def decrypt_api_key(encrypted_key: str, config_dir: Path, strict: bool = False) -> str:
    """还原 API Key；无前缀视为明文原样返回；解密失败保留原密文（防止保存时覆盖丢失）
    
    Args:
        encrypted_key: 加密后的 key
        config_dir: 配置目录
        strict: True 时解密失败抛异常，False 保留原密文（默认）
    """
    if not is_encrypted(encrypted_key):
        return encrypted_key
    try:
        raw = base64.b64decode(encrypted_key.split(":", 2)[2], validate=True)
        if encrypted_key.startswith(PREFIX_V2):
            return _dpapi_crypt(raw, protect=False).decode('utf-8')
        return _xor(raw, get_encryption_key(config_dir)).decode('utf-8')
    except Exception as error:
        if strict:
            raise ValueError(f"API Key 解密失败: {error}") from error
        # 密钥丢失或数据损坏：返回原密文而非空串。
        # 空串会在下次保存设置时被当作"无 key"覆盖落盘，导致不可恢复的数据丢失；
        # 保留密文则等密钥恢复后仍可解出原始 key。
        logger.warning(f"API Key 解密失败，保留原密文: {error}")
        return encrypted_key


def is_encrypted(value: str) -> bool:
    """仅凭前缀判断，不做启发式猜测（猜测会误伤明文 key）"""
    return bool(value) and (value.startswith(PREFIX_V1) or value.startswith(PREFIX_V2))


def _check(condition, label):
    """显式校验，替代 `assert` 语句。

    为什么不用 `assert`：`assert` 是**语句**，在 `python -O` 下会被整体剥离 ——
    此时本模块的自测会静默变成空操作（跑完打印 ok，但一条都没验）。
    下面用普通 `if not ...: raise`，不受 -O 影响。
    """
    if not condition:
        raise AssertionError(f'[encryption self-test] {label}')


def demo():
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        for plain in ['sk-abc123', '3f8a9c2b-1d4e-4f7a-9b2c-5e6d7f8a9b0c', '1234567890abcdef', '密钥中文']:
            _check(not is_encrypted(plain), f'明文不应被判为密文: {plain}')
            enc = encrypt_api_key(plain, d)
            _check(is_encrypted(enc) and enc != plain, f'加密结果异常: {plain}')
            _check(decrypt_api_key(enc, d) == plain, f'解密应还原: {plain}')
            _check(encrypt_api_key(enc, d) == enc, f'不应重复加密: {plain}')
            _check(decrypt_api_key(plain, d) == plain, f'明文应直通: {plain}')
        _check(encrypt_api_key('', d) == '' and decrypt_api_key('', d) == '', '空串应原样返回')
        # v1 遗留格式仍可解（迁移路径）
        v1 = PREFIX_V1 + base64.b64encode(_xor('legacy-key'.encode(), get_encryption_key(d))).decode()
        _check(decrypt_api_key(v1, d) == 'legacy-key', 'v1 遗留格式应可解')
        # 解密失败（密文损坏/密钥不匹配）必须保留原密文，防止保存时被覆盖
        broken = 'enc:v2:!!!非法base64!!!'
        _check(decrypt_api_key(broken, d) == broken, '损坏密文应原样返回')
    print('ok')


if __name__ == '__main__':
    demo()

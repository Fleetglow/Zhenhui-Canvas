"""Password-protected configuration member for portable ZIP backups."""

from hashlib import pbkdf2_hmac
from secrets import token_bytes

from Cryptodome.Cipher import AES

PORTABLE_SETTINGS_NAME = "settings.v1.enc"
SETTINGS_OVERHEAD = 16 + 12 + 16  # Salt, nonce, authentication tag.


def _cipher(password: bytes, salt: bytes, nonce: bytes):
    # These parameters are fixed for settings.v1.enc. A new format gets a new member name.
    key = pbkdf2_hmac("sha256", password, salt, 600_000, dklen=32)
    cipher = AES.new(key, AES.MODE_GCM, nonce=nonce)
    cipher.update(b"zhenhui-canvas-backup/settings.v1.enc")
    return cipher


def encrypt_backup_settings(settings: bytes, password: bytes) -> bytes:
    salt, nonce = token_bytes(16), token_bytes(12)
    ciphertext, tag = _cipher(password, salt, nonce).encrypt_and_digest(settings)
    return salt + nonce + tag + ciphertext


def decrypt_backup_settings(payload: bytes, password: bytes) -> bytes:
    if len(payload) <= SETTINGS_OVERHEAD:
        raise ValueError("数据包内的加密配置已损坏")
    salt, nonce, tag = payload[:16], payload[16:28], payload[28:44]
    return _cipher(password, salt, nonce).decrypt_and_verify(payload[SETTINGS_OVERHEAD:], tag)

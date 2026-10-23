import copy
import json
import logging
import uuid
from pathlib import Path
from typing import Any, Dict, Optional, Union
from models import ApiSettingsModel
from upstream.adapt import image_model_capabilities
from utils import (
    atomic_write_text,
    decrypt_api_key,
    encrypt_api_key,
    is_encrypted,
    quarantine_corrupt_file,
)

logger = logging.getLogger(__name__)

class SettingsService:
    def __init__(self, config, runtime):
        self.config = config
        self.runtime = runtime

    def default_settings(self):
        platforms = [
            {"id": "63355", "name": "63355", "baseURL": "https://", "apiKey": "", "protocol": "openai", "imageModels": [], "textModels": []},
            {"id": "plato-ai", "name": "柏拉图AI", "baseURL": "https://", "apiKey": "", "protocol": "openai", "imageModels": ["gpt-image-2", "gpt-image-gemini-3-flash"], "textModels": ["gpt-5.5", "deepseek-v3.2"]},
            {"id": "apikui", "name": "APIkui", "baseURL": "https://", "apiKey": "", "protocol": "openai", "imageModels": [], "textModels": []},
        ]
        return {"activePlatformId": "plato-ai", "platforms": platforms, "translationPlatform": None, "generalSettings": dict(self.runtime.general_settings), "agentSettings": {"mode": "auto", "ratioAuto": True, "ratio": "自动", "resolution": "1K", "textPlatformId": "", "textModel": "", "imagePlatformId": "", "imageModel": "", "autoModel": True}}


    def normalize_settings(self, payload):
        platforms = []
        for item in payload.get("platforms", []):
            platform_id = str(item.get("id") or uuid.uuid4().hex[:12])
            protocol = str(item.get("protocol") or "openai").strip().lower()
            if protocol not in {"apimart", "openai"}:
                protocol = "openai"
            image_models = [str(model) for model in item.get("imageModels", []) if str(model).strip()]
            text_models = [str(model) for model in item.get("textModels", []) if str(model).strip()]
            platforms.append({
                "id": platform_id,
                "name": str(item.get("name") or "新API"),
                "baseURL": str(item.get("baseURL") or "https://"),
                "apiKey": str(item.get("apiKey") or ""),
                "protocol": protocol,
                "connectionMode": "direct" if item.get("connectionMode") == "direct" else "system",
                "imageModels": image_models,
                "textModels": text_models,
                "modelSettings": self._normalize_model_settings(item, image_models + text_models),
            })
        active = str(payload.get("activePlatformId") or "")
        if platforms and active not in {platform["id"] for platform in platforms}:
            active = platforms[0]["id"]
        translation = payload.get("translationPlatform")
        if isinstance(translation, dict):
            protocol = str(translation.get("protocol") or "openai").strip().lower()
            text_models = [str(model) for model in translation.get("textModels", []) if str(model).strip()]
            model_settings = self._normalize_model_settings(translation, text_models)
            translation = {
                "name": str(translation.get("name") or "翻译优化"),
                "baseURL": str(translation.get("baseURL") or "https://"),
                "apiKey": str(translation.get("apiKey") or ""),
                "protocol": protocol if protocol in {"apimart", "openai"} else "openai",
                "connectionMode": "direct" if translation.get("connectionMode") == "direct" else "system",
                "textModels": text_models,
                "modelSettings": model_settings,
            }
        else:
            translation = None
        general = payload.get("generalSettings")
        general = {key: bool(general.get(key, default)) for key, default in self.runtime.general_settings.items()} if isinstance(general, dict) else dict(self.runtime.general_settings)
        agent = payload.get("agentSettings") if isinstance(payload.get("agentSettings"), dict) else {}
        agent = {
            "mode": "auto",
            "ratioAuto": bool(agent.get("ratioAuto", True)),
            "ratio": agent.get("ratio") if isinstance(agent.get("ratio"), str) and agent["ratio"] in {"自动", "1:1", "2:3", "3:2", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21", "3:1", "1:3"} else "自动",
            "resolution": agent.get("resolution") if isinstance(agent.get("resolution"), str) and agent["resolution"] in {"1K", "2K", "4K"} else "1K",
            "textPlatformId": str(agent.get("textPlatformId") or ""),
            "textModel": str(agent.get("textModel") or ""),
            "imagePlatformId": str(agent.get("imagePlatformId") or ""),
            "imageModel": str(agent.get("imageModel") or ""),
            "autoModel": bool(agent.get("autoModel", True)),
        }
        return {"activePlatformId": active, "platforms": platforms, "translationPlatform": translation, "generalSettings": general, "agentSettings": agent}


    def _normalize_model_settings(self, platform, models):
        raw = platform.get("modelSettings") or {}
        return {
            model_id: {
                "name": str(raw[model_id].get("name") or model_id),
                "baseURL": str(raw[model_id].get("baseURL") or "").strip(),
                "apiKey": raw[model_id].get("apiKey"),
                **({"sourceId": raw[model_id]["sourceId"]} if raw[model_id].get("sourceId") else {}),
            }
            for model_id in dict.fromkeys(models)
            if model_id in raw and isinstance(raw[model_id], dict)
        }

    def load_settings(self, path: Optional[Path] = None, decrypt: bool = True) -> Dict[str, Any]:
        """读取设置。decrypt=False 时保留 enc:v2 密文（用于导出/备份，避免明文落盘；不写盘、无副作用）。"""
        if path is None:
            path = self.config.settings_file
        if not path.exists():
            return self.default_settings()
        try:
            settings = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            # [P0-1] 设置损坏时隔离现场并回退默认值，保证应用能起来（原实现直接 500，且
            # detail 里会带出本机绝对路径）。
            logger.error("[P0-1] 设置文件无法解析，隔离原文件并回退默认设置: %s", error)
            quarantine_corrupt_file(path)
            return self.default_settings()
        if not isinstance(settings, dict):
            logger.error("[P0-1] 设置文件结构非法（%s），隔离原文件并回退默认设置", type(settings).__name__)
            quarantine_corrupt_file(path)
            return self.default_settings()
        if decrypt:
            try:
                self._decrypt_api_keys(settings)
            except Exception:
                # 解密失败只影响密钥可用性，不应让整个设置读取失败（前端会显示为未配置密钥）。
                logger.exception("[P0-1] API Key 解密失败，保留密文待用户重新填写")
        try:
            return self.normalize_settings(settings)
        except Exception:
            logger.exception("[P0-1] 设置归一化失败，隔离原文件并回退默认设置")
            quarantine_corrupt_file(path)
            return self.default_settings()


    def _api_key_holders(self, settings):
        for platform in settings.get("platforms") or []:
            yield platform
            yield from (platform.get("modelSettings") or {}).values()
        translation = settings.get("translationPlatform")
        if isinstance(translation, dict):
            yield translation
            yield from (translation.get("modelSettings") or {}).values()


    def _decrypt_api_keys(self, settings):
        for item in self._api_key_holders(settings):
            api_key = item.get("apiKey", "")
            if api_key and is_encrypted(api_key):
                item["apiKey"] = decrypt_api_key(api_key, self.config.app_config_dir)


    def _encrypt_in_place(self, settings):
        """就地加密 settings 中的明文 API Key（带前缀的跳过，不重复加密）"""
        for item in self._api_key_holders(settings):
            api_key = item.get("apiKey", "")
            if api_key and not is_encrypted(api_key):
                item["apiKey"] = encrypt_api_key(api_key, self.config.app_config_dir)


    def _write_settings(self, settings, path=None):
        """加密 API Key 后原子写入设置文件——所有 settings 写盘必须走这里，防止明文落盘"""
        if path is None:
            path = self.config.settings_file
        # 深拷贝避免改调用方的 dict
        settings = copy.deepcopy(settings)
        self._encrypt_in_place(settings)
        # [P0-4] 统一原子写（唯一 tmp 名），避免与其他写者共用 .tmp 互相踩踏
        atomic_write_text(path, json.dumps(settings, ensure_ascii=False, indent=2))


    def _is_blank_secret(self, value: str) -> bool:
        """[SEC-P0-8] 「未提供密钥」的判据必须比 `.strip()` 更严。

        `.strip()` 只去**空白类**字符（`\\t` `\\n` `\\r` `\\f` `\\v`、NBSP `\\u00a0`、
        全角空格 `\\u3000` 都会被去掉），但**不去**零宽/格式类不可见字符 ——
        `\\u200b` ZWSP / `\\u200c` ZWNJ / `\\u200d` ZWJ / `\\u2060` WORD JOINER /
        `\\ufeff` BOM / `\\u180e` / `\\x00` NUL 全都是 truthy 且 `.strip()` 后仍非空。

        它们能继续绕过护栏，后果与 [SEC-P0-8] 的原始缺陷同类：已保存的真实密钥会被这些
        不可见字符**静默覆盖**（密钥丢失；安全卫士 2026-09-21 用两轮探针实测确认）。
        真实密钥必然含可打印字符，因此「剔除全部不可打印字符后为空」即等价于「未提供」。

        注意 `" ".isprintable()` 为 True，所以普通空格仍需末尾的 `.strip()` 兜住。
        """
        return not "".join(ch for ch in value if ch.isprintable()).strip()


    def _reusable_saved_api_key(self, saved_key: str, saved_base: str, draft_base: str, label: str) -> str:
        """保存设置时保留未重新填写的 API Key，不限制请求地址修改。"""
        return saved_key


    def save_settings(self, payload: Union[ApiSettingsModel, Dict], path: Optional[Path] = None) -> None:
        existing = self.load_settings(path) if (path or self.config.settings_file).exists() else {"platforms": []}
        existing_platforms = existing.get("platforms", [])
        existing_keys = {platform["id"]: platform.get("apiKey", "") for platform in existing_platforms}
        existing_bases = {platform["id"]: str(platform.get("baseURL") or "").strip() for platform in existing_platforms}
        incoming = payload.model_dump() if hasattr(payload, "model_dump") else payload.dict() if hasattr(payload, "dict") else payload
        incoming = dict(incoming)
        incoming["generalSettings"] = existing.get("generalSettings", dict(self.runtime.general_settings))
        incoming["agentSettings"] = existing.get("agentSettings", {})
        # [SEC-P0-7] 前端修改 agentSettings 时只发 `{agentSettings: {...}}`，不含 platforms —— 若
        # 不保留 existing platforms 就会被 normalize_settings 初始化成空数组，清空全部平台配置。
        if "platforms" not in incoming:
            incoming["platforms"] = existing.get("platforms", [])
        normalized = self.normalize_settings(incoming)
        # API Key 未重新填写时沿用已保存值，保存不限制请求地址修改。
        # [SEC-P0-8] 判空必须比 `.strip()` 更严（用 `_is_blank_secret`）：纯空白（`"   "`）是
        # truthy，会**跳过整条护栏**并把已保存的真实密钥覆盖成空白 —— 既是护栏绕过也是密钥
        # 丢失。零宽/格式类不可见字符（`\u200b` / `\ufeff` / `\x00` 等）`strip()` 去不掉，
        # 是同一缺陷的残留面，一并封住。前端始终发 `""`，需构造请求才可达，
        # 但按「不可见 = 未提供」处理是严格更正确的语义。
        for platform in normalized["platforms"]:
            if self._is_blank_secret(platform["apiKey"]):
                platform["apiKey"] = self._reusable_saved_api_key(
                    existing_keys.get(platform["id"], ""),
                    existing_bases.get(platform["id"], ""),
                    str(platform.get("baseURL") or "").strip(),
                    f"平台「{platform.get('name') or platform['id']}」",
                )
        for platform in normalized["platforms"] + ([normalized["translationPlatform"]] if normalized["translationPlatform"] else []):
            saved = next((item for item in existing_platforms if item["id"] == platform.get("id")), None) if platform.get("id") else existing.get("translationPlatform")
            saved_models = (saved or {}).get("modelSettings") or {}
            for model_id, model in platform["modelSettings"].items():
                if model["apiKey"] is None:
                    model["apiKey"] = (saved_models.get(model.get("sourceId", model_id)) or {}).get("apiKey", "")
                else:
                    model["apiKey"] = str(model["apiKey"])
                model.pop("sourceId", None)
        if normalized["translationPlatform"] and self._is_blank_secret(normalized["translationPlatform"]["apiKey"]):
            saved_translation = existing.get("translationPlatform") or {}
            normalized["translationPlatform"]["apiKey"] = self._reusable_saved_api_key(
                saved_translation.get("apiKey", ""),
                str(saved_translation.get("baseURL") or "").strip(),
                str(normalized["translationPlatform"].get("baseURL") or "").strip(),
                "翻译优化平台",
            )

        # _write_settings 内部 deepcopy：返回值保持明文，apiKeyMask 才能取到真实 key 尾 4 位
        self._write_settings(normalized, path)
        return normalized


    def _public_model_settings(self, platform):
        result = {}
        for model_id, model in (platform.get("modelSettings") or {}).items():
            api_key = model.get("apiKey") or ""
            usable = bool(api_key) and not is_encrypted(api_key)
            result[model_id] = {
                "name": model.get("name") or model_id,
                "baseURL": model.get("baseURL") or "",
                "hasApiKey": usable,
                "apiKeyMask": f"••••••••••••{api_key[-4:]}" if usable else "",
            }
        return result

    def public_settings(self, settings):
        result = {"activePlatformId": settings.get("activePlatformId", ""), "platforms": [], "translationPlatform": None, "generalSettings": settings.get("generalSettings", dict(self.runtime.general_settings)), "agentSettings": settings.get("agentSettings", {})}
        for item in settings.get("platforms", []):
            platform = {key: value for key, value in item.items() if key not in {"apiKey", "modelSettings"}}
            platform["modelSettings"] = self._public_model_settings(item)
            platform["imageCapabilities"] = {model: image_model_capabilities(item, model) for model in item.get("imageModels", [])}
            api_key = item.get("apiKey", "")
            usable = bool(api_key) and not is_encrypted(api_key)
            platform["hasApiKey"] = usable
            platform["apiKeyMask"] = f"••••••••••••{api_key[-4:]}" if usable else ""
            result["platforms"].append(platform)
        translation = settings.get("translationPlatform")
        if translation:
            platform = {key: value for key, value in translation.items() if key not in {"apiKey", "modelSettings"}}
            platform["modelSettings"] = self._public_model_settings(translation)
            api_key = translation.get("apiKey", "")
            usable = bool(api_key) and not is_encrypted(api_key)
            platform["hasApiKey"] = usable
            platform["apiKeyMask"] = f"••••••••••••{api_key[-4:]}" if usable else ""
            result["translationPlatform"] = platform
        return result

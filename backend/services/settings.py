import copy
import json
import logging
import math
import uuid
from pathlib import Path
from typing import Any, Dict, Optional, Union
from fastapi import HTTPException
from models import ApiSettingsModel
from upstream.adapt import connection_address, group_platform, image_model_capabilities, model_connection, model_group, valid_connection_address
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
        return self.normalize_settings({"activePlatformId": "plato-ai", "platforms": platforms})


    def normalize_settings(self, payload):
        platforms = []
        for item in payload.get("platforms", []):
            platform_id = str(item.get("id") or uuid.uuid4().hex[:12])
            protocol = str(item.get("protocol") or "openai").strip().lower()
            if protocol not in {"apimart", "openai"}:
                protocol = "openai"
            groups = self._normalize_groups(item)
            image_models = [model for group in groups for model in group["imageModels"]]
            text_models = [model for group in groups for model in group["textModels"]]
            platforms.append({
                "id": platform_id,
                "name": str(item.get("name") or "新API"),
                "baseURL": str(item.get("baseURL") or "https://"),
                "apiKey": str(item.get("apiKey") or ""),
                "protocol": protocol,
                "connectionMode": "direct" if item.get("connectionMode") == "direct" else "system",
                "groups": groups,
                "imageModels": image_models,
                "textModels": text_models,
                "modelSettings": self._normalize_model_settings(item, image_models + text_models),
            })
        active = str(payload.get("activePlatformId") or "")
        if platforms and active not in {platform["id"] for platform in platforms}:
            active = platforms[0]["id"]
        preferences = self.normalize_model_preferences(payload.get("modelPreferences"), platforms)
        general = payload.get("generalSettings")
        general = {
            key: (general.get(key) if isinstance(general.get(key), str) and general.get(key) in {'inspiration', 'chat', 'projects', 'history', 'recentCanvas'} else default)
            if key == 'startupPage' else bool(general.get(key, default))
            for key, default in self.runtime.general_settings.items()
        } if isinstance(general, dict) else dict(self.runtime.general_settings)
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
        return {"activePlatformId": active, "platforms": platforms, "modelPreferences": preferences, "generalSettings": general, "agentSettings": agent}


    def normalize_model_preferences(self, preferences, platforms):
        preferences = preferences if isinstance(preferences, dict) else {}
        configured = {platform["id"]: set(platform["textModels"]) for platform in platforms}
        priority = []
        seen = set()
        entries = preferences.get("priority")
        for entry in entries if isinstance(entries, list) else []:
            if not isinstance(entry, dict):
                continue
            platform_id, model_id = str(entry.get("platformId") or ""), str(entry.get("modelId") or "")
            key = (platform_id, model_id)
            if model_id in configured.get(platform_id, ()) and key not in seen:
                seen.add(key)
                priority.append({"platformId": platform_id, "modelId": model_id})
        image = self._normalize_node_preference(preferences.get("image"), "image")
        text = self._normalize_node_preference(preferences.get("text"), "text")
        return {"priority": priority if isinstance(entries, list) else None, "image": image, "text": text}


    def _normalize_node_preference(self, preference, kind):
        preference = preference if isinstance(preference, dict) else {}
        remember = preference.get("rememberSelection")
        selection = {
            "rememberSelection": remember if isinstance(remember, bool) else True,
            "platformId": str(preference.get("platformId") or ""),
            "modelId": str(preference.get("modelId") or ""),
        }
        if kind == "image":
            options = {
                "quality": ("自动", "低", "中", "高"),
                "resolution": ("1K", "2K", "4K"),
                "ratio": ("3:4", "自动", "1:1", "2:3", "3:2", "4:3", "16:9", "9:16", "21:9", "9:21", "3:1", "1:3"),
                "count": (1, 2, 3, 4),
                "background": ("opaque", "transparent"),
            }
            for field, values in options.items():
                value = preference.get(field)
                selection[field] = value if type(value) is type(values[0]) and value in values else values[0]
        return selection


    def _normalize_groups(self, platform, *, validate=False):
        raw = platform.get("groups")
        if not isinstance(raw, list):
            raw = [{"id": "default", "name": "默认分组", "imageModels": platform.get("imageModels"), "textModels": platform.get("textModels")}]
        groups, ids, owners = [], set(), {}
        for index, item in enumerate(raw):
            if not isinstance(item, dict):
                continue
            group_id = str(item.get("id") or f"group-{index + 1}")
            if group_id in ids:
                if validate:
                    raise HTTPException(400, "分组编号重复")
                group_id = f"group-{uuid.uuid5(uuid.NAMESPACE_OID, f'{index}:{group_id}').hex}"
            ids.add(group_id)
            group = {
                "id": group_id,
                "name": str(item.get("name") or "默认分组"),
                "baseURL": str(item.get("baseURL") or "").strip(),
                "apiKey": item.get("apiKey"),
            }
            for kind in ("imageModels", "textModels"):
                group[kind] = []
                models = item.get(kind)
                for model in dict.fromkeys(str(value) for value in models if str(value).strip()) if isinstance(models, list) else ():
                    owner = owners.setdefault(model, group)
                    if owner is group:
                        group[kind].append(model)
                    elif validate:
                        raise HTTPException(400, f"模型「{model}」已在「{owner['name']}」中")
            groups.append(group)
        return groups

    def _normalize_model_settings(self, platform, models):
        raw = platform.get("modelSettings") or {}
        result = {}
        for model_id in dict.fromkeys(models):
            model = raw.get(model_id)
            if not isinstance(model, dict):
                continue
            normalized = {
                "name": str(model.get("name") or model_id),
                "baseURL": str(model.get("baseURL") or "").strip(),
                "apiKey": model.get("apiKey"),
            }
            if model.get("sourceId"):
                normalized["sourceId"] = model["sourceId"]
            if model.get("inheritPlatformKey") is False:
                normalized["inheritPlatformKey"] = False
            pricing = model.get("pricing")
            if isinstance(pricing, dict):
                prices = pricing.get("prices")
                prices = prices if isinstance(prices, dict) else {}
                normalized["pricing"] = {"enabled": bool(pricing.get("enabled")), "prices": {
                    size: value if (type(value) is int and value >= 0) or (type(value) is float and math.isfinite(value) and value >= 0) else None
                    for size in ("1K", "2K", "4K") for value in (prices.get(size),)
                }}
            result[model_id] = normalized
        return result

    def remove_legacy_translation_settings(self):
        path = self.config.settings_file
        try:
            settings = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(settings, dict) and "translationPlatform" in settings:
                del settings["translationPlatform"]
                self._write_settings(settings)
        except FileNotFoundError:
            pass
        except Exception:
            logger.exception("启动时未能移除旧优化平台配置")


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
            yield from (group for group in platform.get("groups") or [] if isinstance(group, dict))
            yield from (platform.get("modelSettings") or {}).values()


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


    def save_settings(self, payload: Union[ApiSettingsModel, Dict], path: Optional[Path] = None):
        existing = self.load_settings(path)
        existing_platforms = {platform["id"]: platform for platform in existing.get("platforms", [])}
        incoming = payload.model_dump(exclude_unset=True) if isinstance(payload, ApiSettingsModel) else dict(payload)
        incoming.setdefault("activePlatformId", existing.get("activePlatformId", ""))
        if incoming.get("modelPreferences") is None:
            incoming["modelPreferences"] = existing.get("modelPreferences")
        incoming["generalSettings"] = existing.get("generalSettings", dict(self.runtime.general_settings))
        incoming["agentSettings"] = existing.get("agentSettings", {})
        # [SEC-P0-7] 前端修改 agentSettings 时只发 `{agentSettings: {...}}`，不含 platforms —— 若
        # 不保留 existing platforms 就会被 normalize_settings 初始化成空数组，清空全部平台配置。
        if "platforms" not in incoming:
            incoming["platforms"] = existing.get("platforms", [])
        for item in incoming["platforms"]:
            self._normalize_groups(item, validate=True)
        normalized = self.normalize_settings(incoming)
        for platform in normalized["platforms"]:
            saved = existing_platforms.get(platform["id"], {})
            if self._is_blank_secret(platform["apiKey"]):
                platform["apiKey"] = self.reuse_connection_key(saved.get("apiKey"), saved.get("baseURL"),
                    platform["baseURL"], f"平台「{platform['name']}」")
            saved_groups = {group["id"]: group for group in saved.get("groups", [])}
            for group in platform["groups"]:
                old_group = saved_groups.get(group["id"])
                key = group["apiKey"]
                if key is not None and not self._is_blank_secret(str(key)):
                    group["apiKey"] = str(key).strip()
                    continue
                if key != "" and old_group is not None:
                    old = group_platform(saved, old_group)
                    new = group_platform(platform, {**group, "apiKey": ""})
                    label = f"分组「{group['name']}」"
                    group["apiKey"] = self.reuse_connection_key(old_group.get("apiKey"), old["baseURL"], new["baseURL"], label)
                    if not new["apiKey"]:
                        self.reuse_connection_key(old["apiKey"], old["baseURL"], new["baseURL"], label)
                else:
                    group["apiKey"] = ""
            saved_models = saved.get("modelSettings") or {}
            for model_id, model in platform["modelSettings"].items():
                source_id = model.pop("sourceId", model_id)
                old_model = saved_models.get(source_id) or {}
                if old_model.get("inheritPlatformKey") is False:
                    model["inheritPlatformKey"] = False
                if model["apiKey"] is None:
                    model["apiKey"] = old_model.get("apiKey") or ""
                    if platform.get("id"):
                        previous_group = model_group(saved or {}, source_id)
                        current_group = model_group(platform, model_id)
                        previous = model_connection(saved or {}, old_model, previous_group)
                        current = model_connection(platform, model, current_group)
                        model["apiKey"] = self.reuse_connection_key(model["apiKey"], previous["baseURL"], current["baseURL"], f"模型「{model_id}」")
                else:
                    model["apiKey"] = str(model["apiKey"])
                if model["baseURL"] and not model["apiKey"]:
                    current_group = model_group(platform, model_id)
                    group_base = group_platform(platform, current_group)["baseURL"]
                    old_model_base = connection_address(old_model.get("baseURL"))
                    model_base = connection_address(model["baseURL"])
                    platform_base = connection_address(platform["baseURL"])
                    if model_base not in {connection_address(group_base), platform_base, old_model_base}:
                        raise HTTPException(400, f"模型「{model_id}」使用独立请求地址，请填写该地址对应的 API Key")
                    if platform_base != connection_address(saved.get("baseURL")) and model_base not in {connection_address(group_base), platform_base}:
                        # 平台改址后，旧模型不能继承新地址的密钥。
                        model["inheritPlatformKey"] = False
                        if not old_model.get("apiKey"):
                            model["apiKey"] = model_connection(saved, old_model, model_group(saved, source_id))["apiKey"]
        # _write_settings 内部 deepcopy：返回值保持明文，apiKeyMask 才能取到真实 key 尾 4 位
        self._write_settings(normalized, path)
        return normalized


    def reuse_connection_key(self, key, saved_base, draft_base, label):
        if key and connection_address(saved_base) != connection_address(draft_base):
            raise HTTPException(400, f"{label}的请求地址已更改，请重新填写对应的 API Key")
        return key or ""


    def _public_key(self, item):
        key = item.get("apiKey") or ""
        usable = bool(key) and not is_encrypted(key)
        return {"hasApiKey": usable, "apiKeyMask": f"••••••••••••{key[-4:]}" if usable else "", "hasSavedApiKey": bool(key)}

    def _public_model_settings(self, platform):
        result = {}
        for model_id, model in (platform.get("modelSettings") or {}).items():
            result[model_id] = {
                "name": model.get("name") or model_id,
                "baseURL": model.get("baseURL") or "",
                **self._public_key(model),
            }
            if "pricing" in model:
                result[model_id]["pricing"] = model["pricing"]
        return result

    def public_settings(self, settings):
        preferences = settings.get("modelPreferences") or self.normalize_model_preferences(None, [])
        result = {"activePlatformId": settings.get("activePlatformId", ""), "platforms": [], "modelPreferences": preferences, "generalSettings": settings.get("generalSettings", dict(self.runtime.general_settings)), "agentSettings": settings.get("agentSettings", {})}
        for item in settings.get("platforms", []):
            platform = {key: value for key, value in item.items() if key not in {"apiKey", "modelSettings", "groups"}}
            platform["modelSettings"] = self._public_model_settings(item)
            platform["groups"] = [
                {**{key: value for key, value in group.items() if key != "apiKey"}, **self._public_key(group)}
                for group in item.get("groups", [])
            ]
            platform["configuredModels"] = []
            for group in item.get("groups", []):
                for model_id in dict.fromkeys(group["imageModels"] + group["textModels"]):
                    resolved = model_connection(item, item["modelSettings"].get(model_id, {}), group)
                    if self._public_key(resolved)["hasApiKey"] and valid_connection_address(resolved["baseURL"]):
                        platform["configuredModels"].append(model_id)
            platform["imageCapabilities"] = {model: image_model_capabilities(item, model) for model in item.get("imageModels", [])}
            platform.update(self._public_key(item))
            result["platforms"].append(platform)
        if preferences["priority"] is None:
            result["modelPreferences"] = {**preferences, "priority": []}
        return result

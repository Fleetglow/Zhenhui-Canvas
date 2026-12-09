export function isVisibleImageTrigger(element) {
  return Boolean(element?.isConnected && !element.closest('[hidden], [inert]')
    && (element.checkVisibility?.({ visibilityProperty: true }) ?? element.getClientRects().length));
}

export function scopedImageAsset(value, collection, sourceId) {
  if (!value || !/^[a-f0-9]{32}$/.test(sourceId)) return '';
  try {
    const url = new URL(value, location.origin);
    const prefix = `/api/${collection}/${sourceId}/assets/`;
    if (url.origin === location.origin && url.pathname.startsWith(prefix)
        && /^[^/]+\/[^/]+$/.test(url.pathname.slice(prefix.length))) {
      return url.pathname + url.search;
    }
  } catch {}
  return '';
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 品牌更名（mace → zhenhui）后的一次性存储键迁移：
// 旧 `mace*` 键在新 `zhenhui*` 键缺失时搬入新键；旧键保留不删，避免任何数据丢失。
// 必须在页面入口最早处调用（早于任何 localStorage 读取），否则升级用户的草稿/偏好读不到。
export function migrateLegacyStorageKeys() {
  try {
    const legacyKeys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith('mace')) legacyKeys.push(key);
    }
    legacyKeys.forEach((oldKey) => {
      const newKey = `zhenhui${oldKey.slice('mace'.length)}`;
      if (localStorage.getItem(newKey) != null) return;
      const value = localStorage.getItem(oldKey);
      if (value != null) localStorage.setItem(newKey, value);
    });
  } catch {
    // localStorage 不可用（隐私模式等）时静默跳过，与各读取点的容错一致
  }
}

export function getConfirmationAnchor(trigger, width = 280, estimatedHeight = 156) {
  const rect = trigger.getBoundingClientRect();
  const margin = 8;
  const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.right - width));
  const placement = rect.bottom + margin + estimatedHeight > window.innerHeight && rect.top > estimatedHeight
    ? 'above'
    : 'below';
  return {
    left,
    top: placement === 'above' ? rect.top - margin : rect.bottom + margin,
    placement,
  };
}

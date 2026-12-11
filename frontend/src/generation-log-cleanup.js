function imageKey(value, origin) {
  // 普通提示词和内嵌图片无需走 URL 解析。
  if (!/api\/(?:projects\/|assets\/)/.test(value)) return value;
  // 旧版全局地址、画布专属地址和同源完整地址指向同一份文件。
  try {
    const base = origin || 'http://canvas.invalid';
    const url = new URL(value, base);
    if (url.origin === base && (origin || /^\/(?!\/)/.test(value))) {
      const asset = url.pathname.match(/^\/api\/(?:projects\/[a-f0-9]{32}\/)?assets\/(input|output)\/([^/]+)$/);
      if (asset) return `/api/assets/${asset[1]}/${encodeURIComponent(decodeURIComponent(asset[2]))}`;
    }
  } catch {}
  return value;
}

export function planGenerationLogCleanup(project, origin = globalThis.location?.origin, historySnapshots = []) {
  const canvasImages = new Set();
  // 逐份读取历史快照，避免同时展开整个撤销栈。
  function collectImages(...pending) {
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'string') canvasImages.add(imageKey(value, origin));
      else if (value && typeof value === 'object') {
        for (const child of Object.values(value)) pending.push(child);
      }
    }
  }
  collectImages(project.nodes, project.canvasBackground);
  for (const snapshot of historySnapshots) {
    if (snapshot) collectImages(JSON.parse(snapshot).nodes);
  }

  const changes = new Map();
  const urls = new Set();
  for (const log of project.generationLogs) {
    let updated = log;
    // 存量记录可能使用 images，兼有两个字段时也要检查全部素材。
    for (const field of ['outputs', 'images']) {
      if (!Array.isArray(log[field])) continue;
      const remaining = log[field].filter((image) => {
        if (typeof image?.url !== 'string' || !image.url) return true;
        const key = imageKey(image.url, origin);
        if (canvasImages.has(key)) return true;
        urls.add(key);
        return false;
      });
      if (remaining.length !== log[field].length) updated = { ...updated, [field]: remaining };
    }
    if (updated === log) continue;
    changes.set(log, updated.outputs?.length || updated.images?.length ? updated : null);
  }
  return { changes, urls, count: urls.size };
}

export function applyGenerationLogCleanup(logs, changes) {
  // 用保存时的记录对象定位，保留请求期间新增的记录。
  let remaining = 0;
  for (const log of logs) {
    const updated = changes.has(log) ? changes.get(log) : log;
    if (updated) logs[remaining++] = updated;
  }
  logs.length = remaining;
}

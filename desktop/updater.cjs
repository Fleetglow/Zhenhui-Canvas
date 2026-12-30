const { createWriteStream } = require('node:fs');
const { mkdir, rename, stat, unlink } = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const GITHUB_API = 'https://api.github.com/repos/Fleetglow/Zhenhui-Canvas/releases/latest';
const GITEE_API = 'https://gitee.com/api/v5/repos/hnz4796/Zhenhui-Canvas/releases/latest';

const RELEASE_PAGES = {
  github: {
    url: 'https://github.com/Fleetglow/Zhenhui-Canvas/releases',
    prefix: 'https://github.com/Fleetglow/Zhenhui-Canvas/',
    assetPrefix: 'https://github.com/Fleetglow/Zhenhui-Canvas/releases/download/',
  },
  gitee: {
    url: 'https://gitee.com/hnz4796/Zhenhui-Canvas/releases',
    prefix: 'https://gitee.com/hnz4796/Zhenhui-Canvas/',
    assetPrefix: 'https://gitee.com/hnz4796/Zhenhui-Canvas/releases/download/',
  },
};

// 全能加速源：同时支持 GitHub API 查版本和 Release 安装包下载
const API_AND_DL_PROXIES = [
  'https://cdn.gh-proxy.org/',
  'https://hk.gh-proxy.org/',
  'https://gh-proxy.com/',
  'https://edgeone.gh-proxy.org/',
];

// 仅支持 Release 安装包下载的补充加速源
const DL_ONLY_PROXIES = [
  'https://ghproxy.053000.xyz/',
  'https://hub.ddayh.com/',
  'https://gh.monlor.com/',
];

const REQUEST_HEADERS = {
  Accept: 'application/vnd.github+json, application/json',
  'User-Agent': 'ZhenHui-Canvas-Desktop',
};

const API_TIMEOUT_MS = 7000;
const PROBE_TIMEOUT_MS = 4500;
const HEADER_TIMEOUT_MS = 12000;
const STALL_TIMEOUT_MS = 15000;

function normalizeVersion(raw) {
  return String(raw || '').trim().replace(/^v/i, '');
}

function parseVersion(raw) {
  const clean = normalizeVersion(raw);
  const [core, prerelease = ''] = clean.split('-', 2);
  const nums = core.split('.').map((part) => Number.parseInt(part, 10));
  if (!nums.length || nums.some((n) => Number.isNaN(n))) return null;
  return { nums, prerelease };
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa.nums[i] || 0) - (pb.nums[i] || 0);
    if (diff !== 0) return diff;
  }
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

function pickInstallerAsset(assets, origin, platform = process.platform, arch = process.arch) {
  if (!Array.isArray(assets)) return null;
  const assetPrefix = RELEASE_PAGES[origin]?.assetPrefix;
  if (!assetPrefix) return null;

  const candidates = assets
    .map((item) => ({
      name: String(item?.name || ''),
      url: String(item?.browser_download_url || ''),
      size: Number(item?.size || 0),
    }))
    .filter((item) => item.name
      && item.url.startsWith(assetPrefix)
      && !/\.blockmap$/i.test(item.name)
      && !/^source\s*code/i.test(item.name)
      && !/\/(?:archive|tarball|zipball)\//i.test(item.url));

  if (platform === 'win32') {
    const exe = candidates.find((a) => /\.exe$/i.test(a.name));
    if (exe) return exe;
    return candidates.find((a) => /\.msi$/i.test(a.name)) || null;
  }

  if (platform === 'darwin') {
    const dmgs = candidates.filter((a) => /\.dmg$/i.test(a.name));
    if (dmgs.length) {
      const archRe = arch === 'arm64' ? /arm64|aarch64/i : /x64|x86_64|intel/i;
      return dmgs.find((a) => archRe.test(a.name))
        || dmgs.find((a) => /universal/i.test(a.name))
        || dmgs[0];
    }
    return candidates.find((a) => /\.zip$/i.test(a.name)) || null;
  }

  return candidates[0] || null;
}

function safeReleaseUrl(key, candidate) {
  const cfg = RELEASE_PAGES[key];
  if (!cfg) return RELEASE_PAGES.github.url;
  if (typeof candidate === 'string' && candidate.startsWith(cfg.prefix)) return candidate;
  return cfg.url;
}

async function probeApiRoute({ id, origin, url, proxyPrefix = '' }) {
  const startedAt = Date.now();
  try {
    const response = await fetch(url, {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    const ms = Math.max(1, Date.now() - startedAt);
    if (!response.ok) return { id, origin, proxyPrefix, ok: false, ms: null };
    const data = await response.json();
    const version = normalizeVersion(data?.tag_name || data?.name);
    if (!version) return { id, origin, proxyPrefix, ok: false, ms: null };
    return {
      id,
      origin,
      proxyPrefix,
      ok: true,
      ms,
      version,
      notes: typeof data?.body === 'string' ? data.body.trim() : '',
      releaseUrl: safeReleaseUrl(origin, data?.html_url),
      asset: pickInstallerAsset(data?.assets, origin),
    };
  } catch {
    return { id, origin, proxyPrefix, ok: false, ms: null };
  }
}

async function probeDownloadLatency(route, parentSignal) {
  const startedAt = Date.now();
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, AbortSignal.timeout(PROBE_TIMEOUT_MS)])
    : AbortSignal.timeout(PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(route.url, {
      headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'], Range: 'bytes=0-15' },
      redirect: 'follow',
      signal,
    });
    const ms = Math.max(1, Date.now() - startedAt);
    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (response.body) await response.body.cancel().catch(() => {});
    const ok = (response.status === 200 || response.status === 206) && !ct.includes('text/html');
    return { ...route, ok, ms: ok ? ms : Infinity };
  } catch {
    return { ...route, ok: false, ms: Infinity };
  }
}

function buildDownloadRoutes(latestResults) {
  const routes = [];
  const seen = new Set();
  const add = (route) => {
    if (!route?.url || seen.has(route.url)) return;
    seen.add(route.url);
    routes.push(route);
  };

  // 先把探测成功且自带延迟的路线按速度排序加入
  const sorted = [...latestResults].sort((a, b) => a.ms - b.ms);
  const githubAsset = sorted.find((r) => r.origin === 'github' && r.asset?.url)?.asset || null;
  const giteeResult = sorted.find((r) => r.origin === 'gitee' && r.asset?.url) || null;

  for (const r of sorted) {
    if (r.origin === 'github' && r.asset?.url) {
      add({
        url: r.proxyPrefix ? `${r.proxyPrefix}${r.asset.url}` : r.asset.url,
        name: r.asset.name,
        size: r.asset.size,
      });
    } else if (r.origin === 'gitee' && r.asset?.url) {
      add({
        url: r.asset.url,
        name: r.asset.name,
        size: r.asset.size,
      });
    }
  }

  // 补齐其余 GitHub 下载加速源作为容灾备选
  if (githubAsset) {
    for (const prefix of [...DL_ONLY_PROXIES, ...API_AND_DL_PROXIES]) {
      add({
        url: `${prefix}${githubAsset.url}`,
        name: githubAsset.name,
        size: githubAsset.size,
      });
    }
    add({
      url: githubAsset.url,
      name: githubAsset.name,
      size: githubAsset.size,
    });
  }

  // 兜底保留 Gitee 路线
  if (giteeResult?.asset?.url) {
    add({
      url: giteeResult.asset.url,
      name: giteeResult.asset.name,
      size: giteeResult.asset.size,
    });
  }

  return routes;
}

function createUpdater({ currentVersion, tempDir, openExternal, openPath, onStateChange, onInstallQuit }) {
  const normalizedCurrent = normalizeVersion(currentVersion) || '0.0.0';
  let checkPromise = null;
  let downloadController = null;
  let downloadedFile = null;
  let downloadedVersion = null;
  let downloadRoutes = [];
  let preferredReleaseOrigin = 'github';

  let state = {
    currentVersion: normalizedCurrent,
    latestVersion: null,
    hasUpdate: false,
    releaseNotes: '',
    releaseUrls: {
      github: RELEASE_PAGES.github.url,
      gitee: RELEASE_PAGES.gitee.url,
    },
    download: {
      phase: 'idle', // idle | probing | downloading | downloaded | error
      percent: 0,
      received: 0,
      total: 0,
      statusText: '',
      error: null,
    },
  };

  function emit() {
    onStateChange?.(getState());
  }

  function getState() {
    return {
      ...state,
      releaseUrls: { ...state.releaseUrls },
      download: { ...state.download },
    };
  }

  async function check() {
    if (checkPromise) return checkPromise;

    checkPromise = (async () => {
      const apiRoutes = [
        { id: 'gitee', origin: 'gitee', url: GITEE_API },
        { id: 'github-direct', origin: 'github', url: GITHUB_API },
        ...API_AND_DL_PROXIES.map((prefix, idx) => ({
          id: `github-proxy-${idx}`,
          origin: 'github',
          proxyPrefix: prefix,
          url: `${prefix}${GITHUB_API}`,
        })),
      ];

      const results = await Promise.all(apiRoutes.map(probeApiRoute));
      const okResults = results.filter((r) => r.ok);

      let latestVersion = state.latestVersion;
      for (const item of okResults) {
        if (!latestVersion || compareVersions(item.version, latestVersion) > 0) {
          latestVersion = item.version;
        }
      }

      const hasUpdate = Boolean(latestVersion && compareVersions(latestVersion, normalizedCurrent) > 0);
      const latestResults = okResults.filter((item) => latestVersion && compareVersions(item.version, latestVersion) === 0);

      const notesItem = latestResults.find((item) => item.notes) || okResults.find((item) => item.notes) || null;
      const githubReleaseUrl = latestResults.find((r) => r.origin === 'github')?.releaseUrl || RELEASE_PAGES.github.url;
      const giteeReleaseUrl = latestResults.find((r) => r.origin === 'gitee')?.releaseUrl || RELEASE_PAGES.gitee.url;

      const hasGithubOk = latestResults.some((r) => r.origin === 'github');
      const hasGiteeOk = latestResults.some((r) => r.origin === 'gitee');
      preferredReleaseOrigin = !hasGithubOk && hasGiteeOk ? 'gitee' : 'github';

      downloadRoutes = buildDownloadRoutes(latestResults);

      let download = state.download;
      if (downloadedVersion && latestVersion && downloadedVersion !== latestVersion) {
        downloadedFile = null;
        downloadedVersion = null;
        download = { phase: 'idle', percent: 0, received: 0, total: 0, statusText: '', error: null };
      }

      state = {
        ...state,
        latestVersion,
        hasUpdate,
        releaseNotes: notesItem?.notes || state.releaseNotes || '',
        releaseUrls: { github: githubReleaseUrl, gitee: giteeReleaseUrl },
        download,
      };
      emit();
      return getState();
    })().finally(() => {
      checkPromise = null;
    });

    return checkPromise;
  }

  function openReleasePage(key = 'github') {
    const targetKey = key === 'gitee' ? 'gitee' : 'github';
    openExternal(safeReleaseUrl(targetKey, state.releaseUrls[targetKey]));
    return true;
  }

  function cancelDownload() {
    if (downloadController) {
      downloadController.abort();
      downloadController = null;
    }
    if (state.download.phase === 'downloading' || state.download.phase === 'probing') {
      state = {
        ...state,
        download: { phase: 'idle', percent: 0, received: 0, total: 0, statusText: '', error: null },
      };
      emit();
    }
    return getState();
  }

  async function downloadFromRoute(route, updatesDir, parentSignal) {
    const safeName = path.basename(route.name).replace(/[^a-zA-Z0-9._-]/g, '_') || `ZhenHui-Update-${Date.now()}`;
    const finalPath = path.join(updatesDir, safeName);
    const partPath = `${finalPath}.part`;

    // 单条线路使用独立控制器：响应头超时或传输停滞超时后立刻中断并切换下一线路
    const routeController = new AbortController();
    const onParentAbort = () => routeController.abort(parentSignal.reason);
    if (parentSignal.aborted) routeController.abort(parentSignal.reason);
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });

    let timeoutReason = null;
    let timer = setTimeout(() => {
      timeoutReason = '连接超时';
      routeController.abort();
    }, HEADER_TIMEOUT_MS);

    const resetStallTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timeoutReason = '下载中断';
        routeController.abort();
      }, STALL_TIMEOUT_MS);
    };

    try {
      const response = await fetch(route.url, {
        headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'] },
        redirect: 'follow',
        signal: routeController.signal,
      });
      const ct = (response.headers.get('content-type') || '').toLowerCase();
      if (!response.ok || !response.body) {
        if (response.body) await response.body.cancel().catch(() => {});
        throw new Error(`HTTP ${response.status}`);
      }
      if (ct.includes('text/html')) {
        await response.body.cancel().catch(() => {});
        throw new Error('返回了异常页面');
      }

      const contentLength = Number(response.headers.get('content-length') || route.size || 0);
      let received = 0;
      let lastEmitAt = 0;
      resetStallTimer();

      const bodyStream = Readable.fromWeb(response.body);
      bodyStream.on('data', (chunk) => {
        resetStallTimer();
        received += chunk.length;
        const now = Date.now();
        if (now - lastEmitAt >= 120) {
          lastEmitAt = now;
          const percent = contentLength > 0 ? Math.min(99, Math.round((received / contentLength) * 100)) : 0;
          state = {
            ...state,
            download: {
              ...state.download,
              phase: 'downloading',
              received,
              total: contentLength,
              percent,
            },
          };
          emit();
        }
      });

      await pipeline(bodyStream, createWriteStream(partPath), { signal: routeController.signal });
      await unlink(finalPath).catch(() => {});
      await rename(partPath, finalPath);
      return { finalPath, received, total: contentLength || received };
    } catch (error) {
      await unlink(partPath).catch(() => {});
      if (timeoutReason && !parentSignal.aborted) throw new Error(timeoutReason);
      throw error;
    } finally {
      clearTimeout(timer);
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  }

  async function startDownload() {
    if (downloadController || state.download.phase === 'downloading' || state.download.phase === 'probing') {
      return { state: getState(), openedReleasePage: false };
    }

    // 如果之前已经下完同版本安装包，直接可用
    if (downloadedFile && downloadedVersion === state.latestVersion) {
      const exists = await stat(downloadedFile).then((s) => s.isFile() && s.size > 0).catch(() => false);
      if (exists) {
        state = {
          ...state,
          download: { ...state.download, phase: 'downloaded', percent: 100, statusText: '安装包已就绪', error: null },
        };
        emit();
        return { state: getState(), openedReleasePage: false };
      }
    }

    // 同步加锁防止双击并发启动两次下载
    const controller = new AbortController();
    downloadController = controller;
    state = {
      ...state,
      download: { phase: 'probing', percent: 0, received: 0, total: 0, statusText: '正在选择最快线路…', error: null },
    };
    emit();

    // 若尚未拿到路线则补查一次
    if (!downloadRoutes.length) await check();
    if (controller.signal.aborted) {
      if (downloadController === controller) downloadController = null;
      return { state: getState(), openedReleasePage: false };
    }
    if (!downloadRoutes.length) {
      if (downloadController === controller) downloadController = null;
      state = {
        ...state,
        download: { phase: 'idle', percent: 0, received: 0, total: 0, statusText: '', error: null },
      };
      emit();
      openReleasePage(preferredReleaseOrigin);
      return { state: getState(), openedReleasePage: true };
    }

    // 并发探测候选下载路线的真实响应速度，把最快可用的排最前面
    const probed = await Promise.all(downloadRoutes.map((route) => probeDownloadLatency(route, controller.signal)));
    if (controller.signal.aborted) {
      if (downloadController === controller) downloadController = null;
      return { state: getState(), openedReleasePage: false };
    }

    const ordered = [
      ...probed.filter((r) => r.ok).sort((a, b) => a.ms - b.ms),
      ...probed.filter((r) => !r.ok),
    ];

    const updatesDir = path.join(tempDir, 'zhenhui-updates');
    await mkdir(updatesDir, { recursive: true });

    let lastError = null;
    for (let i = 0; i < ordered.length; i++) {
      if (controller.signal.aborted) break;
      const route = ordered[i];
      state = {
        ...state,
        download: {
          phase: 'downloading',
          percent: 0,
          received: 0,
          total: route.size || 0,
          statusText: i === 0 ? '正在下载安装包…' : `线路波动，正在切换备用线路重试（${i + 1}/${ordered.length}）…`,
          error: null,
        },
      };
      emit();

      try {
        const result = await downloadFromRoute(route, updatesDir, controller.signal);
        downloadedFile = result.finalPath;
        downloadedVersion = state.latestVersion;
        if (downloadController === controller) downloadController = null;
        state = {
          ...state,
          download: {
            phase: 'downloaded',
            percent: 100,
            received: result.received,
            total: result.total,
            statusText: '安装包已就绪',
            error: null,
          },
        };
        emit();
        return { state: getState(), openedReleasePage: false };
      } catch (error) {
        if (controller.signal.aborted) break;
        lastError = error;
      }
    }

    if (downloadController === controller) downloadController = null;
    if (controller.signal.aborted) {
      state = {
        ...state,
        download: { phase: 'idle', percent: 0, received: 0, total: 0, statusText: '', error: null },
      };
      emit();
      return { state: getState(), openedReleasePage: false };
    }

    state = {
      ...state,
      download: {
        phase: 'error',
        percent: 0,
        received: 0,
        total: 0,
        statusText: '',
        error: `所有下载线路均失败（${lastError?.message || '网络超时'}），请点击上方 GitHub 或 Gitee 图标手动下载`,
      },
    };
    emit();
    return { state: getState(), openedReleasePage: false };
  }

  async function installDownloaded() {
    if (!downloadedFile) throw new Error('安装包尚未就绪');
    const errorMessage = await openPath(downloadedFile);
    if (errorMessage) throw new Error(`无法打开安装程序：${errorMessage}`);
    void onInstallQuit?.();
    return true;
  }

  return {
    getState,
    check,
    openReleasePage,
    startDownload,
    cancelDownload,
    installDownloaded,
  };
}

module.exports = { createUpdater };

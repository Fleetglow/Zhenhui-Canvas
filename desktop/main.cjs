const { app, BrowserWindow, WebContentsView, Menu, dialog, ipcMain, nativeTheme, protocol, shell } = require('electron');
const { spawn } = require('node:child_process');
const { open, readFile, rename, unlink, writeFile } = require('node:fs/promises');
const { release } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createInterface } = require('node:readline');
const { createUpdater } = require('./updater.cjs');

const TITLE = '甄绘画布';
// Keep the renderer origin stable so its existing drafts and settings remain accessible.
const ORIGIN = 'http://127.0.0.1:8000';
const HOME = 'home';
const PROJECT_ID = /^[a-f0-9]{32}$/;
const BAR_HEIGHT = 38;
const ICON = path.join(__dirname, 'logo.png');
const IS_MAC = process.platform === 'darwin';
const USE_ACRYLIC = process.platform === 'win32' && Number(release().split('.')[2]) >= 22621;
const workspaceUrl = pathToFileURL(path.join(__dirname, 'workspace.html'));
if (USE_ACRYLIC) workspaceUrl.searchParams.set('acrylic', '1');
const WORKSPACE = workspaceUrl.href;
const webPreferences = {
  preload: path.join(__dirname, 'preload.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
};

let window;
let backend;
let backendOrigin;
let stoppingBackend;
let shuttingDown = false;
let allowQuit = false;
let restoredWorkspace = false;
let active;
let activation = Promise.resolve();
let themeWrite = Promise.resolve();
const themeFile = () => path.join(app.getPath('userData'), 'workspace-theme');
const sessionFile = () => path.join(app.getPath('userData'), 'workspace-session.json');
const storagePromptFile = () => path.join(app.getPath('userData'), 'storage-prompt-seen');
let tabRequest;
let storageSetup;
let nextImageDownloadId = 0;
let updater;
const tabs = new Map();

function notifyUpdateState(state) {
  if (window && !window.isDestroyed()) {
    window.webContents.send('workspace:update-available', {
      hasUpdate: Boolean(state?.hasUpdate),
      latestVersion: state?.latestVersion || null,
    });
  }
  for (const tab of tabs.values()) {
    const contents = tab.view.webContents;
    if (!tab.loadOnSelect && !contents.isDestroyed()) contents.send('update:state', state);
  }
}

function openUpdateModalInActiveTab() {
  if (shuttingDown || !updater) return;
  const current = tabs.get(active);
  const target = current && !current.loadOnSelect ? current : tabs.get(HOME);
  if (!target) return;
  if (target !== current) selectTab(HOME);
  const contents = target.view.webContents;
  if (!contents.isDestroyed()) contents.send('update:open', updater.getState());
}

async function restoreWorkspace() {
  const session = await readFile(sessionFile(), 'utf8').then(JSON.parse).catch(() => null);
  restoredWorkspace = Array.isArray(session?.projects);
  const ids = restoredWorkspace
    ? [...new Set(session.projects)].filter((id) => typeof id === 'string' && PROJECT_ID.test(id))
    : [];
  const titles = ids.length ? await fetch(`${backendOrigin}/api/projects`, { signal: AbortSignal.timeout(3000) })
    .then(async (response) => {
      if (!response.ok) return null;
      const { projects } = await response.json();
      return new Map(projects.map(({ id, name }) => [id, name]));
    }).catch(() => null) : null;
  if (shuttingDown || window.isDestroyed()) return HOME;
  createTab(HOME, '首页', `${ORIGIN}/`);
  for (const id of ids) {
    if (!titles || titles.has(id)) createCanvasTab(id, `${ORIGIN}/canvas.html?projectId=${id}`, titles?.get(id), true);
  }
  return tabs.has(session?.active) ? session.active : HOME;
}

async function saveWorkspace() {
  const projects = [...tabs.keys()].filter((id) => id !== HOME);
  const destination = sessionFile();
  const temporary = `${destination}.tmp`;
  await writeFile(temporary, JSON.stringify({ projects, active: tabs.has(active) ? active : HOME }));
  await rename(temporary, destination);
}

function startBackend() {
  const command = app.isPackaged
    ? path.join(process.resourcesPath, 'backend', process.platform === 'win32' ? 'zhenhui-backend.exe' : 'zhenhui-backend')
    : process.env.ZHENHUI_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const args = app.isPackaged ? [] : ['-u', path.join(__dirname, 'serve.py')];
  return new Promise((resolve, reject) => {
    let started = false;
    const child = backend = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {});
    let lastError = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (text) => { lastError = (lastError + text).slice(-2000); if (!app.isPackaged) process.stderr.write(text); });
    const deadline = setTimeout(() => reject(new Error('本地服务启动超时，请查看应用日志。')), 125_000);
    createInterface({ input: child.stdout }).on('line', (line) => {
      const ready = /^ZHENHUI_READY (\d{1,5})$/.exec(line);
      if (ready && Number(ready[1]) > 0 && Number(ready[1]) <= 65535) {
        clearTimeout(deadline);
        backendOrigin = `http://127.0.0.1:${ready[1]}`;
        started = true;
        resolve();
      } else if (!app.isPackaged) console.log(line);
    });
    child.once('error', (error) => { clearTimeout(deadline); reject(error); });
    child.once('close', (code) => {
      clearTimeout(deadline);
      if (backend === child) {
        backend = undefined;
        backendOrigin = undefined;
      }
      if (!started) reject(new Error(lastError.trim() || `本地服务已退出（${code}）。`));
      else if (!shuttingDown && !stoppingBackend) dialog.showErrorBox(TITLE, '本地服务意外退出。当前窗口仍可暂存草稿，请保存后重新启动。');
    });
  });
}

async function desktopJson(route, options) {
  const response = await fetch(`${backendOrigin}${route}`, { signal: AbortSignal.timeout(8000), ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${response.status}`);
  return data;
}

async function promptForStorageDirectory() {
  const shown = await readFile(storagePromptFile(), 'utf8').catch(() => null);
  const { dataDir, hasSavedDataDir, degradedReason } = await desktopJson('/api/storage');
  if ((shown === '1' && hasSavedDataDir && !degradedReason) || shuttingDown || window.isDestroyed()) return;

  const setup = { dataDir, degradedReason, directory: null };
  storageSetup = setup;
  updateCaption();
  const result = await new Promise((resolve) => {
    setup.done = resolve;
    window.once('closed', resolve);
    window.webContents.send('workspace:storage-setup', { dataDir, degradedReason });
  });
  window.removeListener('closed', setup.done);
  storageSetup = undefined;
  if (shuttingDown || window.isDestroyed()) return;
  updateCaption();
  if (!result?.restart) return;
  await stopBackend();
  if (!shuttingDown && !window.isDestroyed()) await startBackend();
}

async function chooseStorageDirectory(setup) {
  const choice = await dialog.showOpenDialog(window, {
    title: '选择甄绘画布数据目录', defaultPath: setup.directory ?? setup.dataDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (choice.canceled || shuttingDown) return null;
  [setup.directory] = choice.filePaths;
  return setup.directory;
}

async function saveStorageDirectory({ directory }) {
  const result = await desktopJson('/__desktop/storage-directory', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }), signal: undefined,
  });
  await writeFile(storagePromptFile(), '1').catch((error) => console.warn('无法记录数据目录提示状态：', error));
  return result;
}

function routeDesktopRequests() {
  protocol.handle('http', async (request) => {
    const url = new URL(request.url);
    if (url.origin !== ORIGIN || (request.initiatorOrigin && request.initiatorOrigin !== ORIGIN)) {
      return new Response(null, { status: 403 });
    }
    if (url.pathname.startsWith('/__desktop/')) return new Response(null, { status: 404 });
    if (!backendOrigin) return new Response(null, { status: 503 });
    const target = new URL(backendOrigin);
    target.pathname = url.pathname;
    target.search = url.search;
    const headers = new Headers(request.headers);
    headers.set('host', new URL(ORIGIN).host);
    headers.set('accept-encoding', 'identity');
    try {
      return await fetch(target, {
        method: request.method, headers, body: request.body, duplex: 'half',
        redirect: 'manual', signal: request.signal,
      });
    } catch (error) {
      if (!request.signal.aborted) console.error('本地请求失败：', error);
      return new Response(null, { status: 503 });
    }
  });
}

async function stopBackend() {
  if (stoppingBackend) return stoppingBackend;
  const child = backend;
  if (!child) return;
  stoppingBackend = new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(force);
      clearTimeout(deadline);
      child.removeListener('close', closed);
      error ? reject(error) : resolve();
    };
    const closed = () => finish();
    const force = setTimeout(() => child.kill('SIGKILL'), 12_000);
    const deadline = setTimeout(() => finish(new Error('本地服务未能关闭。请重试退出。')), 16_000);
    child.once('close', closed);
    child.stdin.end();
  }).finally(() => { stoppingBackend = undefined; });
  return stoppingBackend;
}

function titleBarOverlay() {
  const loading = shuttingDown || !tabs.size;
  const dark = nativeTheme.shouldUseDarkColors && !loading;
  return {
    color: storageSetup || (!loading && USE_ACRYLIC) ? '#00000000' : loading ? '#ffffff' : (dark ? '#24272d' : '#edf0f5'),
    symbolColor: dark ? '#e5e8ef' : '#343a47',
    height: BAR_HEIGHT - 1,
  };
}

function updateCaption() {
  if (!IS_MAC) window.setTitleBarOverlay(titleBarOverlay());
}

function sendTabs() {
  if (!window || window.isDestroyed()) return;
  updateCaption();
  window.webContents.send('workspace:tabs', Array.from(tabs, ([id, { title }]) => ({ id, title })), active, shuttingDown);
}

function resizeTab() {
  const tab = tabs.get(active);
  if (!tab || !window || window.isDestroyed()) return;
  const [width, height] = window.getContentSize();
  tab.view.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) });
}

function selectTab(id) {
  if (!tabs.has(id) || shuttingDown || !window || window.isDestroyed()) return;
  const changed = active !== id;
  if (changed) tabs.get(active)?.view.setVisible(false);
  active = id;
  if (changed && id !== HOME) {
    activation = activation.then(async () => {
      const response = await fetch(`${backendOrigin}/api/projects/${id}/activate`, {
        method: 'POST', signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
      if (!response.ok && response.status !== 404) throw new Error(`HTTP ${response.status}`);
      if (response.ok && active === HOME && !shuttingDown) notifyHomeShown();
    }).catch((error) => console.warn('记录最近画布失败：', error));
  }
  const tab = tabs.get(id);
  if (tab.loadOnSelect) {
    tab.loadOnSelect = false;
    void tab.view.webContents.loadURL(tab.url).catch(console.error);
  }
  resizeTab();
  tab.view.setVisible(true);
  tab.view.webContents.focus();
  if (changed && id === HOME) notifyHomeShown();
  sendTabs();
}

function notifyHomeShown() {
  const contents = tabs.get(HOME)?.view.webContents;
  if (contents && !contents.isDestroyed()) contents.send('workspace:home-shown');
}

function cycleTabs(step) {
  const ids = [...tabs.keys()];
  if (ids.length > 1) selectTab(ids[(ids.indexOf(active) + step + ids.length) % ids.length]);
}

function tabShortcuts(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.alt) return;
    if (input.control && !input.meta && input.key === 'Tab') {
      event.preventDefault();
      cycleTabs(input.shift ? -1 : 1);
    } else if ((input.control && !input.meta || IS_MAC && input.meta && !input.control)
      && !input.shift && input.key.toLowerCase() === 'w') {
      event.preventDefault();
      if (!input.isAutoRepeat) void closeTab(active);
    }
  });
}

function localUrl(value) {
  if (typeof value !== 'string' || value.length > 8192) return null;
  try {
    const url = new URL(value, ORIGIN);
    return url.origin === ORIGIN && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function homeUrl(value) {
  const url = localUrl(value);
  return url && ['/', '/index.html'].includes(url.pathname) ? url : null;
}

function canvasUrl(value) {
  const url = localUrl(value);
  const id = url?.searchParams.get('projectId');
  return url?.pathname === '/canvas.html' && PROJECT_ID.test(id || '') ? { id, url } : null;
}

function openExternal(url) {
  if (/^https?:\/\//i.test(url) && !localUrl(url)) void shell.openExternal(url).catch(console.error);
}

function createTab(id, title, url, loadOnSelect = false) {
  const view = new WebContentsView({ webPreferences });
  const contents = view.webContents;
  const tab = { view, title, url: new URL(url).href, loadOnSelect };
  tabs.set(id, tab);
  view.setBackgroundColor('#f6f7fa');
  view.setVisible(false);
  window.contentView.addChildView(view);
  tabShortcuts(contents);
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) tab.imageDownload = null;
  });
  contents.setWindowOpenHandler(({ url: target }) => {
    if (canvasUrl(target)) openCanvas(target);
    else openExternal(target);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, target) => {
    if (id === HOME && homeUrl(target)) return;
    event.preventDefault();
    if (canvasUrl(target)) openCanvas(target);
    else if (homeUrl(target)) showHome(target);
    else openExternal(target);
  });
  // The backend may redirect requests, but its view must not follow to an external site.
  contents.on('will-redirect', (event, target) => { if (!localUrl(target)) event.preventDefault(); });
  if (!loadOnSelect) void contents.loadURL(tab.url).catch(console.error);
  return tab;
}

function createCanvasTab(id, url, title = '画布', loadOnSelect = false) {
  const tab = createTab(id, title, url, loadOnSelect);
  tab.pendingTargets = [];
  tab.view.webContents.once('did-finish-load', () => {
    for (const target of tab.pendingTargets) tab.view.webContents.send('canvas:target', target);
    tab.pendingTargets = null;
  });
}

function openCanvas(value) {
  const target = canvasUrl(value);
  if (!target || shuttingDown) return;
  const { id, url } = target;
  // The home page may request the recent canvas on startup. The saved workspace already owns that choice.
  if (restoredWorkspace && url.searchParams.has('restoreRecent')) return;
  const tab = tabs.get(id);
  if (!tab) createCanvasTab(id, url);
  else if (url.searchParams.has('inspiration') || url.searchParams.has('asset')) {
    if (tab.pendingTargets) tab.pendingTargets.push(url.href);
    else tab.view.webContents.send('canvas:target', url.href);
  }
  selectTab(id);
}

async function createDefaultCanvas() {
  if (shuttingDown || !tabs.has(HOME)) return;
  try {
    const { defaultWorkspaceId: workspaceId } = await desktopJson('/api/projects');
    if (shuttingDown || window.isDestroyed()) return;
    if (!workspaceId) throw new Error('找不到默认项目');
    const { id, name } = await desktopJson('/api/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId }),
    });
    if (shuttingDown || window.isDestroyed()) return;
    if (!tabs.has(id)) createCanvasTab(id, `${ORIGIN}/canvas.html?projectId=${id}`, name);
    selectTab(id);
  } catch (error) {
    if (!shuttingDown && !window.isDestroyed()) dialog.showErrorBox('新建画布失败', error.message);
  }
}

async function moveCanvas(id, workspaceId) {
  if (shuttingDown || !tabs.has(id)) return;
  try {
    await desktopJson(`/api/projects/${id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId }),
    });
    notifyHomeShown();
  } catch (error) {
    if (!shuttingDown && !window.isDestroyed()) dialog.showErrorBox('移动画布失败', error.message);
  }
}

async function showTabMenu(id, x, y) {
  const items = [
    { label: '关闭', enabled: id !== HOME, click: () => void closeTab(id) },
    { label: '重命名', enabled: id !== HOME, click: () => renameTab(id) },
    { label: '重新加载', click: () => void reloadTab(id) },
  ];
  if (id !== HOME) {
    const submenu = await desktopJson('/api/projects').then(({ projects, workspaces }) => {
      const project = projects.find((item) => item.id === id);
      if (!project) return [{ label: '画布已不存在', enabled: false }];
      return workspaces.map(({ id: workspaceId, name }) => ({
        label: name, enabled: workspaceId !== project.workspaceId, click: () => void moveCanvas(id, workspaceId),
      }));
    }).catch(() => [{ label: '暂时无法读取项目列表', enabled: false }]);
    items.push({ label: '移动到', submenu });
  }
  if (!shuttingDown && !window.isDestroyed() && tabs.has(id)) Menu.buildFromTemplate(items).popup({ window, x, y });
}

function showHome(value) {
  const home = tabs.get(HOME);
  if (!home || shuttingDown) return;
  const url = homeUrl(value);
  if (url && home.view.webContents.getURL() !== url.href) void home.view.webContents.loadURL(url.href).catch(console.error);
  selectTab(HOME);
}

async function canClose(tab, parent = window, action = '关闭') {
  if (tab.loadOnSelect) return 'saved';
  const contents = tab.view.webContents;
  let deadline;
  let status;
  try {
    status = await Promise.race([
      contents.executeJavaScript("Promise.resolve(window.prepareDesktopClose?.() ?? 'unknown')", true),
      new Promise((resolve) => { deadline = setTimeout(resolve, 55_000); }),
    ]);
  } catch (error) {
    console.error(`画布${action}前无法确认保存状态`, error);
  } finally { clearTimeout(deadline); }
  if (status === 'saved') return 'saved';
  const { response } = await dialog.showMessageBox(parent, {
    type: 'warning', title: TITLE,
    message: status === 'draft' ? '画布未保存，草稿已暂存在这台电脑上。' : '无法确认画布已保存。',
    detail: tab.title, buttons: ['返回画布', `仍然${action}`], cancelId: 0, defaultId: 0,
  });
  return response === 1 ? 'confirmed' : null;
}

async function removeTab(id, force = false) {
  const tab = tabs.get(id);
  const contents = tab.view.webContents;
  if (!contents.isDestroyed()) {
    const closed = await new Promise((resolve) => {
      const finish = (result) => {
        contents.removeListener('destroyed', destroyed);
        contents.removeListener('will-prevent-unload', prevented);
        resolve(result);
      };
      const destroyed = () => finish(true);
      const prevented = (event) => {
        if (force) event.preventDefault();
        else finish(false);
      };
      contents.once('destroyed', destroyed);
      contents.once('will-prevent-unload', prevented);
      // Confirmation overrides a veto, not the renderer's final chance to stash a draft.
      contents.close({ waitForBeforeUnload: true });
    });
    if (!closed) return false;
  }
  window.contentView.removeChildView(tab.view);
  tabs.delete(id);
  sendTabs();
  return true;
}

async function closeTab(id) {
  if (id === HOME || shuttingDown || !tabs.has(id) || tabRequest) return;
  const closing = async () => {
    const status = await canClose(tabs.get(id));
    const ids = [...tabs.keys()];
    const index = ids.indexOf(id);
    if (status && await removeTab(id, status === 'confirmed')) {
      if (active === id) selectTab(ids[index + 1] ?? ids[index - 1]);
    } else selectTab(id);
  };
  tabRequest = closing();
  try { await tabRequest; }
  finally { tabRequest = undefined; }
}

function renameTab(id) {
  const tab = tabs.get(id);
  if (!tab || id === HOME || shuttingDown || tabRequest) return;
  selectTab(id);
  const contents = tab.view.webContents;
  const edit = () => contents.send('canvas:rename');
  if (contents.isLoadingMainFrame()) {
    const finish = () => {
      contents.removeListener('did-stop-loading', cancel);
      edit();
    };
    const cancel = () => contents.removeListener('did-finish-load', finish);
    contents.once('did-finish-load', finish);
    contents.once('did-stop-loading', cancel);
  } else edit();
}

async function reloadTab(id) {
  const tab = tabs.get(id);
  if (!tab || shuttingDown || tabRequest) return;
  if (id === HOME) {
    selectTab(id);
    tab.view.webContents.reload();
    return;
  }
  const reloading = async () => {
    const firstLoad = tab.loadOnSelect;
    selectTab(id);
    if (firstLoad) return;
    const status = await canClose(tab, window, '重新加载');
    if (!status) return;
    const contents = tab.view.webContents;
    const allowReload = (event) => event.preventDefault();
    if (status === 'confirmed') contents.once('will-prevent-unload', allowReload);
    try {
      // The current URL contains any pending imports recorded by the canvas.
      await contents.loadURL(contents.getURL() || tab.url);
    } catch (error) {
      if (error.code !== 'ERR_ABORTED') {
        dialog.showErrorBox(TITLE, '重新加载失败，请重试。');
        console.error('标签重新加载失败：', error);
      }
    } finally { contents.removeListener('will-prevent-unload', allowReload); }
  };
  tabRequest = reloading();
  try { await tabRequest; }
  finally { tabRequest = undefined; }
}

function reorderTab(id, beforeId) {
  if (shuttingDown || id === HOME || beforeId === HOME || id === beforeId || !tabs.has(id) || (beforeId && !tabs.has(beforeId))) return;
  const tab = tabs.get(id);
  tabs.delete(id);
  if (beforeId) {
    const tail = [...tabs.entries()].slice([...tabs.keys()].indexOf(beforeId));
    for (const [key] of tail) tabs.delete(key);
    tabs.set(id, tab);
    for (const [key, value] of tail) tabs.set(key, value);
  } else tabs.set(id, tab);
  sendTabs();
}

async function quit(restart = false) {
  if (tabRequest) await tabRequest.catch(console.error);
  if (allowQuit || shuttingDown) return;
  shuttingDown = true;
  let returnTo;
  try {
    if (backendOrigin && tabs.size) {
      tabs.get(active)?.view.setVisible(false);
      sendTabs();
      const count = await fetch(`${backendOrigin}/__desktop/running-jobs`, { signal: AbortSignal.timeout(2000) })
        .then(async (response) => {
          if (!response.ok) return null;
          const { count } = await response.json();
          return Number.isInteger(count) && count >= 0 ? count : null;
        }).catch(() => null);
      if (count !== 0) {
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning', title: TITLE,
          message: count === null ? '暂时无法确认是否还有任务在运行。' : '还有生成或 Agent 任务在运行。',
          detail: restart ? '重启会停止本地处理。' : '退出会停止本地处理。',
          buttons: ['继续运行', restart ? '重启' : '退出'], cancelId: 0, defaultId: 0,
        });
        if (response !== 1) return;
      }
    }
    const closing = new Map();
    for (const [id, tab] of tabs) {
      if (id === HOME) continue;
      const status = await canClose(tab);
      if (!status) { returnTo = id; return; }
      closing.set(id, status);
    }
    if (tabs.has(HOME)) await saveWorkspace();
    for (const [id, status] of closing) {
      if (!await removeTab(id, status === 'confirmed')) { returnTo = id; return; }
    }
    await activation;
    await themeWrite;
    await storageSetup?.saving?.catch(() => {});
    updater?.cancelDownload();
    // Close the home renderer before shutting down the local server so its event streams can disconnect.
    if (tabs.has(HOME)) await removeTab(HOME, true);
    await stopBackend();
    if (restart) app.relaunch();
    allowQuit = true;
  } catch (error) {
    if (backendOrigin && !tabs.size) createTab(HOME, '首页', `${ORIGIN}/`);
    returnTo = tabs.has(active) ? active : HOME;
    dialog.showErrorBox(TITLE, error.message);
  } finally {
    shuttingDown = false;
    if (!allowQuit) {
      const id = returnTo ?? active ?? HOME;
      if (tabs.has(id)) selectTab(id);
      else sendTabs();
    }
  }
  if (allowQuit) app.quit();
}

function trusted(event, contents) {
  return event.sender === contents && event.senderFrame === contents.mainFrame;
}

function trustedWorkspace(event) {
  return window && trusted(event, window.webContents) && event.senderFrame.url === WORKSPACE;
}

function sendingTab(event) {
  for (const [id, tab] of tabs) {
    if (!trusted(event, tab.view.webContents)) continue;
    const url = event.senderFrame.url;
    if (id === HOME ? homeUrl(url) : canvasUrl(url)?.id === id) return tab;
  }
  return null;
}

async function saveDownloadedImage(directory, name, bytes) {
  const { name: stem, ext } = path.parse(name);
  for (let index = 0; ; index++) {
    const destination = path.join(directory, index ? `${stem} (${index})${ext}` : name);
    // 独占创建文件，避免覆盖已有文件或其他标签页正在下载的文件。
    const file = await open(destination, 'wx').catch((error) => {
      if (error.code === 'EEXIST') return null;
      throw error;
    });
    if (!file) continue;
    try {
      try { await file.writeFile(Buffer.from(bytes)); }
      finally { await file.close(); }
    } catch (error) {
      await unlink(destination).catch(console.error);
      throw error;
    }
    return;
  }
}

async function loadCloseIcon() {
  const file = app.isPackaged
    ? path.join(process.resourcesPath, 'tab-icons/icons.mjs')
    : path.join(__dirname, '../frontend/src/icons.js');
  const { icons } = await import(pathToFileURL(file).href);
  return icons['template-close'].replaceAll('#1C2024', 'currentColor').replace('<svg ', '<svg aria-hidden="true" ');
}

ipcMain.on('workspace:ready', (event) => { if (trustedWorkspace(event)) sendTabs(); });
ipcMain.on('workspace:update-ready', (event) => {
  if (!trustedWorkspace(event) || !updater) return;
  const state = updater.getState();
  window.webContents.send('workspace:update-available', {
    hasUpdate: Boolean(state.hasUpdate),
    latestVersion: state.latestVersion || null,
  });
});
ipcMain.on('workspace:open-update', (event) => {
  if (trustedWorkspace(event)) openUpdateModalInActiveTab();
});
ipcMain.handle('workspace:close-icon', (event) => trustedWorkspace(event) ? loadCloseIcon() : null);
ipcMain.handle('workspace:choose-storage', async (event) => {
  const setup = storageSetup;
  if (!trustedWorkspace(event) || !setup || shuttingDown || setup.choosing || setup.saving || setup.result) return null;
  setup.choosing = true;
  try { return await chooseStorageDirectory(setup); }
  finally { setup.choosing = false; }
});
ipcMain.handle('workspace:save-storage', async (event) => {
  const setup = storageSetup;
  if (!trustedWorkspace(event) || !setup || shuttingDown || setup.choosing || setup.saving || setup.result) return { error: '暂时无法保存数据目录，请重试。' };
  setup.saving = saveStorageDirectory(setup);
  try {
    setup.result = await setup.saving;
    return {};
  } catch (error) {
    return { error: error.message };
  } finally {
    setup.saving = undefined;
  }
});
ipcMain.on('workspace:storage-dismissed', (event) => {
  if (trustedWorkspace(event) && storageSetup?.result) storageSetup.done(storageSetup.result);
});
ipcMain.handle('images:begin-download', async (event) => {
  const tab = sendingTab(event);
  if (!tab || shuttingDown) return null;
  if (tab.imageDownload) throw new Error('已有图片正在下载，请稍后重试');
  const batch = { id: ++nextImageDownloadId, directory: null };
  tab.imageDownload = batch;
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: '选择图片保存文件夹', defaultPath: app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0] || shuttingDown || tab.imageDownload !== batch || sendingTab(event) !== tab) return null;
    batch.directory = filePaths[0];
    return batch.id;
  } finally {
    if (!batch.directory && tab.imageDownload === batch) tab.imageDownload = null;
  }
});
ipcMain.handle('images:save-download', async (event, batchId, name, bytes) => {
  const batch = sendingTab(event)?.imageDownload;
  if (!batch?.directory || batch.id !== batchId || shuttingDown) throw new Error('图片下载已结束');
  if (typeof name !== 'string' || name.length > 120 || !/^(?:node-\d+-\d+|image-\d+|generation-\d+)(?:\.[a-z0-9]+)?$/.test(name) || !(bytes instanceof ArrayBuffer)) {
    throw new Error('图片文件无效');
  }
  await saveDownloadedImage(batch.directory, name, bytes);
});
ipcMain.handle('images:end-download', (event, batchId) => {
  const tab = sendingTab(event);
  if (tab?.imageDownload && tab.imageDownload.id === batchId) tab.imageDownload = null;
});
ipcMain.on('workspace:theme', (event, theme) => {
  if ((theme !== 'light' && theme !== 'dark') || !sendingTab(event) || nativeTheme.themeSource === theme) return;
  nativeTheme.themeSource = theme;
  themeWrite = themeWrite.then(() => writeFile(themeFile(), theme)).catch(console.error);
});
ipcMain.on('workspace:select', (event, id) => { if (trustedWorkspace(event)) selectTab(id); });
ipcMain.on('workspace:close', (event, id) => { if (trustedWorkspace(event)) void closeTab(id); });
ipcMain.handle('workspace:create-canvas', (event) => trustedWorkspace(event) ? createDefaultCanvas() : undefined);
ipcMain.on('workspace:tab-menu', (event, id, x, y) => {
  if (trustedWorkspace(event) && tabs.has(id) && Number.isInteger(x) && Number.isInteger(y)) void showTabMenu(id, x, y);
});
ipcMain.on('workspace:reorder', (event, id, beforeId) => { if (trustedWorkspace(event)) reorderTab(id, beforeId); });
ipcMain.handle('canvas:open', (event, url) => { if (sendingTab(event)) openCanvas(url); });
ipcMain.handle('workspace:home', (event, url) => { if (sendingTab(event)) showHome(url); });
ipcMain.handle('workspace:restart', (event) => {
  if (sendingTab(event)) return quit(true);
});
ipcMain.handle('update:get-state', (event) => (
  sendingTab(event) && updater ? updater.getState() : null
));
ipcMain.handle('update:check', (event) => (
  sendingTab(event) && updater ? updater.check() : null
));
ipcMain.handle('update:download', (event) => (
  sendingTab(event) && updater ? updater.startDownload() : null
));
ipcMain.handle('update:cancel-download', (event) => (
  sendingTab(event) && updater ? updater.cancelDownload() : null
));
ipcMain.handle('update:install', (event) => (
  sendingTab(event) && updater ? updater.installDownloaded() : null
));
ipcMain.handle('update:open-release', (event) => (
  sendingTab(event) && updater ? updater.openReleasePage() : false
));
ipcMain.on('canvas:title', (event, title) => {
  const tab = sendingTab(event);
  if (!tab || tab === tabs.get(HOME) || typeof title !== 'string' || !title.trim()) return;
  tab.title = title.trim().slice(0, 180);
  sendTabs();
});

// 统一把桌面端缓存与状态收到「ZhenHui Canvas\desktop」，避免在 AppData 下拆出多个目录。
app.setPath('userData', path.join(app.getPath('appData'), 'ZhenHui Canvas', 'desktop'));

if (process.platform === 'win32') app.setAppUserModelId('com.zhenhui.canvas');

if (!app.requestSingleInstanceLock()) {
  allowQuit = true;
  app.quit();
} else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus(); });
  app.on('before-quit', (event) => { if (!allowQuit && window) { event.preventDefault(); void quit(); } });
  app.whenReady().then(async () => {
    const theme = await readFile(themeFile(), 'utf8').catch(() => null);
    nativeTheme.themeSource = theme === 'dark' ? 'dark' : 'light';
    if (IS_MAC && !app.isPackaged) app.dock.setIcon(ICON);
    window = new BrowserWindow({
      title: TITLE, width: 1280, height: 800, minWidth: 800, minHeight: 600, show: false,
      titleBarStyle: 'hidden', icon: ICON,
      ...(IS_MAC ? { trafficLightPosition: { x: 14, y: 12 } } : { titleBarOverlay: titleBarOverlay() }),
      backgroundColor: USE_ACRYLIC ? '#00000000' : '#f6f7fa', webPreferences,
    });
    if (USE_ACRYLIC) window.setBackgroundMaterial('acrylic');
    if (!IS_MAC) {
      nativeTheme.on('updated', updateCaption);
      window.once('closed', () => nativeTheme.removeListener('updated', updateCaption));
    }
    const closeItem = { label: '关闭画布标签', accelerator: 'CommandOrControl+W', click: () => void closeTab(active) };
    const menu = Menu.buildFromTemplate([
      ...(IS_MAC ? [{ role: 'appMenu' }] : []),
      { label: '文件', submenu: [closeItem, { role: 'quit' }] },
      { role: 'editMenu' },
      { role: 'windowMenu', submenu: [{ role: 'minimize' }, ...(IS_MAC ? [{ role: 'zoom' }, { role: 'front' }] : [])] },
    ]);
    Menu.setApplicationMenu(menu);
    if (!IS_MAC) window.setMenuBarVisibility(false);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.on('will-redirect', (event) => event.preventDefault());
    tabShortcuts(window.webContents);
    window.on('resize', resizeTab);
    window.on('close', (event) => { if (!allowQuit) { event.preventDefault(); void quit(); } });
    window.once('ready-to-show', () => {
      window.maximize();
      window.show();
    });
    try {
      await Promise.all([window.loadURL(WORKSPACE), startBackend()]);
      if (shuttingDown || window.isDestroyed()) return;
      await promptForStorageDirectory();
      if (shuttingDown || window.isDestroyed()) return;
      routeDesktopRequests();
      selectTab(await restoreWorkspace());
      updater = createUpdater({
        currentVersion: app.getVersion(),
        tempDir: app.getPath('temp'),
        openExternal,
        openPath: (filePath) => shell.openPath(filePath),
        onStateChange: notifyUpdateState,
        onInstallQuit: () => quit(false),
      });
      void updater.check().catch((error) => console.warn('自动检查更新失败：', error));
    } catch (error) {
      if (shuttingDown) return;
      dialog.showErrorBox(`${TITLE}启动失败`, error.message);
      await quit();
    }
  });
}

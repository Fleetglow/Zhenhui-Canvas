const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:' && location.pathname.endsWith('/workspace.html')) {
  contextBridge.exposeInMainWorld('workspace', {
    select: (id) => ipcRenderer.send('workspace:select', id),
    close: (id) => ipcRenderer.send('workspace:close', id),
    createCanvas: () => ipcRenderer.invoke('workspace:create-canvas'),
    tabMenu: (id, x, y) => ipcRenderer.send('workspace:tab-menu', id, x, y),
    reorder: (id, beforeId) => ipcRenderer.send('workspace:reorder', id, beforeId),
    getCloseIcon: () => ipcRenderer.invoke('workspace:close-icon'),
    onStorageSetup: (callback) => ipcRenderer.on('workspace:storage-setup', (_event, setup) => callback(setup)),
    chooseStorage: () => ipcRenderer.invoke('workspace:choose-storage'),
    saveStorage: () => ipcRenderer.invoke('workspace:save-storage'),
    storageDismissed: () => ipcRenderer.send('workspace:storage-dismissed'),
    onTabs: (callback) => {
      ipcRenderer.on('workspace:tabs', (_event, tabs, active, saving) => callback(tabs, active, saving));
      ipcRenderer.send('workspace:ready');
    },
    openUpdate: () => ipcRenderer.send('workspace:open-update'),
    onUpdateAvailable: (callback) => {
      ipcRenderer.on('workspace:update-available', (_event, info) => callback(info));
      ipcRenderer.send('workspace:update-ready');
    },
  });
} else if (location.origin === 'http://127.0.0.1:8000') {
  let handleTarget;
  let handleHomeShown;
  let handleRename;
  let handleUpdateState;
  let handleOpenUpdate;
  let latestUpdateState = null;
  let pendingOpenUpdate = null;
  let pendingRename = false;
  ipcRenderer.on('workspace:home-shown', () => handleHomeShown?.());
  ipcRenderer.on('update:state', (_event, state) => {
    latestUpdateState = state;
    handleUpdateState?.(state);
  });
  ipcRenderer.on('update:open', (_event, state) => {
    latestUpdateState = state;
    if (handleOpenUpdate) handleOpenUpdate(state);
    else pendingOpenUpdate = state;
  });
  ipcRenderer.on('canvas:rename', () => {
    if (handleRename) handleRename();
    else pendingRename = true;
  });
  const pending = [];
  ipcRenderer.on('canvas:target', (_event, url) => {
    if (handleTarget) handleTarget(url);
    else pending.push(url);
  });
  const setTheme = (theme) => ipcRenderer.send('workspace:theme', theme);
  if (location.pathname === '/' || location.pathname === '/index.html') {
    window.addEventListener('DOMContentLoaded', () => {
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    }, { once: true });
  }
  contextBridge.exposeInMainWorld('zhenhuiDesktop', {
    setTheme,
    openCanvas: (url) => ipcRenderer.invoke('canvas:open', url),
    showHome: (url) => ipcRenderer.invoke('workspace:home', url),
    restart: () => ipcRenderer.invoke('workspace:restart'),
    getUpdateState: () => ipcRenderer.invoke('update:get-state'),
    checkForUpdates: () => ipcRenderer.invoke('update:check'),
    downloadUpdate: () => ipcRenderer.invoke('update:download'),
    cancelUpdateDownload: () => ipcRenderer.invoke('update:cancel-download'),
    installUpdate: () => ipcRenderer.invoke('update:install'),
    openUpdateRelease: () => ipcRenderer.invoke('update:open-release'),
    onUpdateState: (callback) => {
      handleUpdateState = callback;
      if (latestUpdateState) callback(latestUpdateState);
    },
    onOpenUpdate: (callback) => {
      handleOpenUpdate = callback;
      if (pendingOpenUpdate) {
        const state = pendingOpenUpdate;
        pendingOpenUpdate = null;
        callback(state);
      }
    },
    beginImageDownload: () => ipcRenderer.invoke('images:begin-download'),
    saveDownloadedImage: (batchId, name, bytes) => ipcRenderer.invoke('images:save-download', batchId, name, bytes),
    endImageDownload: (batchId) => ipcRenderer.invoke('images:end-download', batchId),
    onHomeShown: (callback) => { handleHomeShown = callback; },
    setCanvasTitle: (title) => ipcRenderer.send('canvas:title', title),
    onCanvasRename: (callback) => {
      handleRename = callback;
      if (pendingRename) callback();
      pendingRename = false;
    },
    onCanvasTarget: (callback) => {
      handleTarget = callback;
      pending.splice(0).forEach(callback);
    },
  });
}

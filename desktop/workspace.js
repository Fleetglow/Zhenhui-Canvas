const tabs = document.querySelector('#tabs');
const newCanvas = document.querySelector('#new-canvas');
const updateButton = document.querySelector('#update-available');
const loading = document.querySelector('#workspace-loading');
const loadingMessage = loading.querySelector('p');
const storageSetup = document.querySelector('#storage-setup');
const storagePath = document.querySelector('#storage-path');
const storageWarning = document.querySelector('#storage-warning');
const storageError = document.querySelector('#storage-error');
const storageChoose = document.querySelector('#storage-choose');
const storageConfirm = document.querySelector('#storage-confirm');
let draggedId;
let dropTarget;
let tabState;
let shownTab;
let closeIcon;

document.body.classList.toggle('mac', navigator.platform.startsWith('Mac'));
document.body.classList.toggle('acrylic', new URLSearchParams(location.search).get('acrylic') === '1');

function showStoragePath(path) {
  storagePath.textContent = path;
  storagePath.title = path;
}

function showStorageError(message) {
  storageError.textContent = message;
  storageError.hidden = !message;
}

function setStorageBusy(busy) {
  storageChoose.disabled = busy;
  storageConfirm.disabled = busy;
}

window.workspace.onStorageSetup(({ dataDir, degradedReason }) => {
  showStoragePath(dataDir);
  storageWarning.textContent = degradedReason ? `${degradedReason}\n点击「开始使用」将保存上方目录为新的数据目录。` : '';
  storageWarning.hidden = !degradedReason;
  loading.hidden = true;
  storageSetup.hidden = false;
  storageSetup.focus();
  window.DesktopSweep?.warmSweep(storageConfirm, 'center');
});

storageSetup.addEventListener('keydown', (event) => {
  if (event.key !== 'Tab') return;
  event.preventDefault();
  (event.target === storageChoose || (event.shiftKey && event.target === storageSetup)
    ? storageConfirm : storageChoose).focus();
});

storageChoose.addEventListener('click', async () => {
  setStorageBusy(true);
  try {
    const path = await window.workspace.chooseStorage();
    if (path) {
      showStoragePath(path);
      storageWarning.hidden = true;
      showStorageError('');
    }
  } catch {
    showStorageError('无法打开目录选择窗口，请重试。');
  } finally {
    setStorageBusy(false);
    storageChoose.focus();
  }
});

storageConfirm.addEventListener('click', async () => {
  setStorageBusy(true);
  showStorageError('');
  const confirmLabel = storageConfirm.textContent;
  storageConfirm.textContent = '正在保存目录…';
  let error;
  try { ({ error } = await window.workspace.saveStorage()); }
  catch { error = '无法保存数据目录，请重试。'; }
  finally { storageConfirm.textContent = confirmLabel; }
  if (error) {
    showStorageError(error);
    setStorageBusy(false);
    storageConfirm.focus();
    return;
  }

  const revealLoading = () => {
    if (storageSetup.hidden) return;
    storageSetup.hidden = true;
    loading.hidden = false;
  };
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(deadline);
    revealLoading();
    window.workspace.storageDismissed();
  };
  let stopSweep;
  const deadline = setTimeout(() => {
    if (stopSweep) stopSweep();
    else finish();
  }, 6000);
  const sweep = window.DesktopSweep;
  try {
    stopSweep = sweep?.sweepPage({
      ...sweep.sweepFrom(storageConfirm, 'center'),
      work: Promise.resolve(), change: revealLoading, onFinish: finish,
    });
    if (stopSweep) return;
  } catch (error) {
    console.warn('启动过渡动画不可用', error);
  }
  finish();
});

newCanvas.addEventListener('click', async () => {
  newCanvas.disabled = true;
  try { await window.workspace.createCanvas(); }
  catch (error) { console.error('新建画布失败', error); }
  finally { newCanvas.disabled = false; }
});

function clearDropTarget() {
  dropTarget?.classList.remove('is-drop-before', 'is-drop-after');
  dropTarget = undefined;
}

function createTab({ id, title }, active) {
  const tab = document.createElement('div');
  const home = id === 'home';
  tab.className = 'tab';
  tab.classList.toggle('is-selected', active);
  tab.classList.toggle('tab-home', home);
  tab.dataset.id = id;
  tab.draggable = !home;

  const select = document.createElement('button');
  select.className = 'tab-select';
  select.type = 'button';
  select.setAttribute('aria-pressed', String(active));
  select.title = title;
  if (home) select.setAttribute('aria-label', title);
  select.innerHTML = home
    ? '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 7.5 8 2l6 5.5V14h-4V9.5H6V14H2z"/></svg>'
    : '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1.84199 1.84199C4.82876 1.21224 11.0977 0.787705 13.7178 6.93679C13.9876 7.57009 14.4991 10.2886 14.4991 10.2886L10.2886 14.4991C10.2886 14.4991 7.57009 13.9876 6.93679 13.7178C0.787705 11.0977 1.21224 4.82876 1.84199 1.84199ZM1.84199 1.84199L6.05721 6.05721"/><circle cx="7.66992" cy="7.66992" r="2.25"/></svg>';
  if (!home) {
    const label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = title;
    select.append(label);
  }
  select.addEventListener('click', () => window.workspace.select(id));
  tab.append(select);

  if (!home) {
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.type = 'button';
    close.setAttribute('aria-label', `关闭 ${title}`);
    close.title = '关闭画布标签';
    close.innerHTML = closeIcon ?? '';
    close.addEventListener('click', () => window.workspace.close(id));
    tab.append(close);
  }
  return tab;
}

tabs.addEventListener('contextmenu', (event) => {
  const tab = event.target.closest('.tab');
  if (!tab) return;
  event.preventDefault();
  window.workspace.tabMenu(tab.dataset.id, event.clientX, event.clientY);
});

tabs.addEventListener('dragstart', (event) => {
  const tab = event.target.closest('.tab[draggable="true"]');
  if (!tab) return;
  draggedId = tab.dataset.id;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedId);
});

tabs.addEventListener('dragover', (event) => {
  if (!draggedId) return;
  clearDropTarget();
  const tab = event.target.closest('.tab[draggable="true"]');
  if (!tab) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const { left, width } = tab.getBoundingClientRect();
  tab.classList.add(event.clientX < left + width / 2 ? 'is-drop-before' : 'is-drop-after');
  dropTarget = tab;
});

tabs.addEventListener('drop', (event) => {
  if (!draggedId || !dropTarget) return;
  event.preventDefault();
  const before = dropTarget.classList.contains('is-drop-before') ? dropTarget : dropTarget.nextElementSibling;
  window.workspace.reorder(draggedId, before?.dataset.id);
  clearDropTarget();
});

tabs.addEventListener('dragend', () => {
  draggedId = undefined;
  clearDropTarget();
  if (tabState) renderTabs(...tabState);
});

tabs.addEventListener('wheel', (event) => {
  if (!event.deltaY || tabs.scrollWidth <= tabs.clientWidth) return;
  tabs.scrollLeft += event.deltaY;
  event.preventDefault();
}, { passive: false });

function renderTabs(items, active) {
  const scrollLeft = tabs.scrollLeft;
  tabs.replaceChildren(...items.map((item) => createTab(item, item.id === active)), newCanvas);
  tabs.scrollLeft = scrollLeft;
  if (shownTab !== active) tabs.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  shownTab = active;
}

window.workspace.onTabs((items, active, saving) => {
  const message = saving ? '正在保存，完成后会自动关闭' : '正在启动甄绘画布…';
  if (loadingMessage.textContent !== message) loadingMessage.textContent = message;
  loading.hidden = !storageSetup.hidden || (!saving && items.length > 0);
  tabState = [items, active];
  if (!draggedId) renderTabs(items, active);
});

window.workspace.getCloseIcon().then((icon) => {
  closeIcon = icon;
  if (tabState && !draggedId) renderTabs(...tabState);
}).catch((error) => console.error('标签图标加载失败', error));

updateButton.addEventListener('click', () => window.workspace.openUpdate());
window.workspace.onUpdateAvailable((info) => {
  const show = Boolean(info?.hasUpdate);
  updateButton.hidden = !show;
  if (show) {
    const label = info.latestVersion ? `发现新版本 V${info.latestVersion}` : '发现新版本';
    updateButton.title = label;
    updateButton.setAttribute('aria-label', label);
  }
});

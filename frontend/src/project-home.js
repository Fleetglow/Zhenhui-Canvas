import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Search } from './Search';
import { icons } from './icons.js';
import { escapeHtml } from './utils.js';
import { thumbnailUrl } from './CanvasImageManager.js';
import { openCanvasUrl } from './desktop-canvas.js';

export function mountProjectHome(container) {
const root = document.createElement('div');
root.id = 'project-home';
root.innerHTML = `<aside class="project-home-sidebar">
  <header><h1>项目</h1><button type="button" data-action="collapse-sidebar" aria-label="收起项目列表" title="收起项目列表" aria-expanded="true">${icons['agent-sidebar']}</button></header>
  <button class="project-home-new-workspace" type="button" data-action="new-workspace">${icons['template-add']}<span>新建项目</span></button>
  <div id="project-home-workspaces"></div>
</aside>
<section class="project-home-main" aria-label="画布">
  <header><button class="project-home-expand" type="button" data-action="expand-sidebar" aria-label="展开项目列表" title="展开项目列表" aria-expanded="false">${icons['agent-sidebar']}</button><h2 id="project-home-title">画布</h2><span id="project-home-count">0</span><div class="project-home-search"></div></header>
  <div class="app-page-notice" role="status" aria-live="polite" hidden></div>
  <p class="project-home-search-empty" role="status" hidden>没有找到匹配的画布</p>
  <div id="project-home-grid" class="project-home-grid"></div>
</section>`;
container.replaceChildren(root);

const controller = new AbortController();
const overlays = new Set();
const status = root.querySelector('.app-page-notice');
const grid = root.querySelector('#project-home-grid');
const count = root.querySelector('#project-home-count');
const searchEmpty = root.querySelector('.project-home-search-empty');
const searchRoot = createRoot(root.querySelector('.project-home-search'));
let searchQuery = '';
let active = true;
let refreshVersion = 0;
let index;
let workspaceId;
const workspaceStorageKey = 'zhenhui:projects:active-workspace';
try { workspaceId = sessionStorage.getItem(workspaceStorageKey) || undefined; } catch {}
let editingWorkspaceId;
let editingProjectId;
let renderVersion = 0;
let previewController;
let previewObserver;
let previewQueue = [];
let previewLoads = 0;

function assertActive() {
  if (!active) throw new DOMException('Project home unmounted', 'AbortError');
}

function showError(error) {
  if (!active) return;
  console.error(error);
  status.hidden = false;
  const message = document.createElement('p');
  message.textContent = `画布加载或操作失败：${error.message || error}`;
  status.replaceChildren(message);
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.dataset.action = 'retry-projects';
  retry.textContent = '重新加载';
  status.append(retry);
  root.querySelectorAll('[data-saving]').forEach((input) => { delete input.dataset.saving; });
}

function listen(target, type, handler) {
  target.addEventListener(type, (event) => {
    if (!active) return;
    try {
      Promise.resolve(handler(event)).catch(showError);
    } catch (error) {
      showError(error);
    }
  }, { signal: controller.signal });
}

const api = async (url, options) => {
  assertActive();
  const signal = options?.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const response = await fetch(url, { ...options, signal });
  assertActive();
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || `HTTP ${response.status}`);
  const result = await response.json();
  assertActive();
  return result;
};

const newProjectName = () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `新建画布 ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
};

const formatTime = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return date.toDateString() === now.toDateString() ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${pad(date.getMonth() + 1)}月${pad(date.getDate())}日`;
};

const projectAssetUrl = (url, projectId) => String(url || '').replace(/^\/api\/assets\//, `/api/projects/${projectId}/assets/`);

function applyPreview(card, meta, preview) {
  const images = preview.images.map((url) => projectAssetUrl(url, meta.id))
    .filter((url) => url.startsWith('/api/projects/') || url.startsWith('/api/assets/'));
  const target = card.querySelector('.project-home-preview');
  target.className = `project-home-preview image-count-${images.length}`;
  target.replaceChildren(...images.map((url) => {
    const span = document.createElement('span');
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    const thumbnail = thumbnailUrl(url, 256);
    if (thumbnail) image.onerror = () => {
      image.onerror = null;
      image.src = url;
    };
    image.src = thumbnail || url;
    span.append(image);
    return span;
  }));
  card.querySelector('p').textContent = `${preview.nodeCount}个节点 · ${formatTime(meta.updatedAt || meta.createdAt)} 修改`;
}

function loadPreviews() {
  while (active && previewLoads < 3 && previewQueue.length) {
    const { card, meta, version, signal } = previewQueue.shift();
    if (signal.aborted || version !== renderVersion) continue;
    previewLoads++;
    void api(`/api/projects/${meta.id}/preview`, { signal }).then((preview) => {
      if (signal.aborted || !active || version !== renderVersion) return;
      applyPreview(card, meta, preview);
    }).catch((error) => {
      if (signal.aborted || !active || version !== renderVersion) return;
      card.querySelector('p').textContent = `${formatTime(meta.updatedAt || meta.createdAt)} 修改`;
      card.querySelector('.project-home-preview').title = error.message;
    }).finally(() => { previewLoads--; loadPreviews(); });
  }
}

const openCanvas = async (projectId, isNew = false) => {
  if (!window.zhenhuiDesktop) await api(`/api/projects/${projectId}/activate`, { method: 'POST' });
  assertActive();
  await openCanvasUrl(`/canvas.html?projectId=${encodeURIComponent(projectId)}${isNew ? '&new=1' : ''}`);
};

const orderedWorkspaces = () => index.workspaces
  .map((item, position) => ({ ...item, order: item.order ?? position }))
  .sort((a, b) => {
    const aPinned = a.id === index.defaultWorkspaceId || a.pinned;
    const bPinned = b.id === index.defaultWorkspaceId || b.pinned;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (aPinned) {
      if (a.id === index.defaultWorkspaceId) return 1;
      if (b.id === index.defaultWorkspaceId) return -1;
      return Number(b.pinnedAt || 0) - Number(a.pinnedAt || 0) || a.order - b.order;
    }
    return a.order - b.order;
  });

function filterProjects() {
  let matches = 0;
  for (const card of grid.children) {
    if (card.dataset.projectName === undefined) {
      card.hidden = Boolean(searchQuery);
      continue;
    }
    card.hidden = !card.dataset.projectName.includes(searchQuery);
    if (!card.hidden) matches++;
  }
  count.textContent = matches;
  searchEmpty.hidden = !index || !searchQuery || matches > 0;
}

async function render() {
  if (!active) return;
  const version = ++renderVersion;
  previewController?.abort();
  previewObserver?.disconnect();
  previewQueue = [];
  previewController = new AbortController();
  const signal = previewController.signal;
  const current = index.projects.find((project) => project.id === index.activeProjectId);
  const workspace = index.workspaces.find((item) => item.id === workspaceId)
    || index.workspaces.find((item) => item.id === current?.workspaceId) || index.workspaces[0];
  workspaceId = workspace?.id;
  try {
    if (workspaceId) sessionStorage.setItem(workspaceStorageKey, workspaceId);
    else sessionStorage.removeItem(workspaceStorageKey);
  } catch {}

  const workspaces = root.querySelector('#project-home-workspaces');
  workspaces.replaceChildren(...orderedWorkspaces().map((item) => {
    const isDefault = item.id === index.defaultWorkspaceId;
    const row = document.createElement('div');
    row.className = `project-home-workspace${item.id === workspaceId ? ' active' : ''}${isDefault ? ' is-default' : ''}`;
    row.dataset.workspaceId = item.id;
    row.dataset.pinned = String(Boolean(item.pinned));
    const folder = document.createElement('span');
    folder.className = 'project-home-workspace-icon';
    folder.innerHTML = icons.folder;
    row.appendChild(folder);
    if (!isDefault && item.id === editingWorkspaceId) {
      const input = document.createElement('input');
      input.className = 'project-home-workspace-name';
      input.value = item.name;
      input.dataset.originalName = item.name;
      input.setAttribute('aria-label', '项目名称');
      row.appendChild(input);
    } else {
      const name = document.createElement('span');
      name.className = 'project-home-workspace-label';
      name.textContent = item.name;
      row.appendChild(name);
    }
    const count = document.createElement('span');
    count.className = 'project-home-workspace-count';
    count.textContent = item.projectIds?.length || 0;
    const more = document.createElement('button');
    more.className = 'project-home-workspace-more';
    more.dataset.action = 'workspace-menu';
    more.setAttribute('aria-label', `${item.name}更多操作`);
    more.innerHTML = icons.more;
    row.append(count);
    if (!isDefault) row.append(more);
    return row;
  }));
  queueMicrotask(() => {
    if (!active || version !== renderVersion) return;
    const input = root.querySelector('.project-home-workspace-name');
    input?.focus();
    input?.select();
  });

  root.querySelector('#project-home-title').textContent = workspace?.name || '画布';
  const projectMap = new Map(index.projects.map((project) => [project.id, project]));
  const metas = (workspace?.projectIds || [])
    .map((id, position) => ({ ...projectMap.get(id), position }))
    .filter((project) => project.id)
    .sort((a, b) => {
      const aOpened = Date.parse(a.lastOpenedAt) || 0;
      const bOpened = Date.parse(b.lastOpenedAt) || 0;
      return bOpened - aOpened || a.position - b.position;
    });
  status.hidden = true;

  const newCard = document.createElement('button');
  newCard.className = 'project-home-card project-home-card-new';
  newCard.dataset.action = 'new-project';
  newCard.innerHTML = `<span class="project-home-preview-clip"><span class="project-home-preview">${icons['template-add']}</span></span><span class="project-home-card-info"><span class="project-home-card-copy"><h3>新建画布</h3></span></span>`;
  const pending = new Map();
  const cards = metas.map((meta) => {
    const card = document.createElement('article');
    card.className = 'project-home-card';
    card.draggable = true;
    card.dataset.projectId = meta.id;
    card.dataset.projectName = String(meta.name ?? '').toLowerCase();
    card.innerHTML = `<div class="project-home-preview-clip"><div class="project-home-preview image-count-0"></div></div><div class="project-home-card-info"><div class="project-home-card-copy"><h3></h3><p>${formatTime(meta.updatedAt || meta.createdAt)} 修改</p></div><button class="project-home-card-more" data-action="project-menu" aria-label="画布菜单">${icons.more}</button></div>`;
    // updatedAt has second precision; revalidate visible summaries on every render.
    pending.set(card, meta);
    const title = card.querySelector('h3');
    if (meta.id === editingProjectId) {
      const input = document.createElement('input');
      input.className = 'project-home-project-name';
      input.value = meta.name;
      input.dataset.originalName = meta.name;
      input.setAttribute('aria-label', '画布名称');
      title.replaceWith(input);
    } else {
      title.textContent = meta.name;
    }
    return card;
  });
  grid.replaceChildren(newCard, ...cards);
  filterProjects();
  previewObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !pending.has(entry.target)) continue;
      previewQueue.push({ card: entry.target, meta: pending.get(entry.target), version, signal });
      pending.delete(entry.target);
      previewObserver?.unobserve(entry.target);
    }
    loadPreviews();
  }, { root: root.querySelector('.project-home-main'), rootMargin: '200px' });
  pending.forEach((meta, card) => previewObserver.observe(card));
  queueMicrotask(() => {
    if (!active || version !== renderVersion) return;
    const input = root.querySelector('.project-home-project-name');
    input?.focus();
    input?.select();
  });
}

async function refresh() {
  if (!active) return;
  const version = ++refreshVersion;
  ++renderVersion;
  status.hidden = false;
  const message = document.createElement('p');
  message.textContent = '正在加载画布…';
  status.replaceChildren(message);
  try {
    const nextIndex = await api('/api/projects');
    if (!active || version !== refreshVersion) return;
    index = nextIndex;
    const defaultProject = index.workspaces.find((item) => item.id === index.defaultWorkspaceId);
    if (defaultProject?.name === '默认工作空间') defaultProject.name = '默认项目';
    await render();
  } catch (error) {
    if (active && version === refreshVersion) showError(error);
  }
}

function appendOverlay(overlay) {
  overlays.add(overlay);
  document.body.appendChild(overlay);
}

function closeOverlays() {
  overlays.forEach((item) => item.remove());
  overlays.clear();
  if (!document.querySelector('.workspace-action-menu,.workspace-delete-popover')) {
    document.body.classList.remove('workspace-overlay-open');
  }
}

const closeWorkspaceOverlays = closeOverlays;

function showWorkspaceMenu(trigger, workspace) {
  if (workspace.id === index.defaultWorkspaceId) return;
  closeWorkspaceOverlays();
  const rect = trigger.getBoundingClientRect();
  const menu = document.createElement('div');
  menu.className = 'workspace-action-menu';
  menu.dataset.workspaceId = workspace.id;
  menu.style.left = `${Math.max(8, rect.right - 152)}px`;
  menu.style.top = `${Math.min(innerHeight - 124, rect.bottom + 4)}px`;
  const deleteButton = workspace.id === index.defaultWorkspaceId ? '' : `<button data-workspace-action="delete">${icons['template-delete']}<span>删除</span></button>`;
  menu.innerHTML = `<button data-workspace-action="pin">${icons.pin}<span>${workspace.pinned ? '取消置顶' : '置顶'}</span></button><button data-workspace-action="rename">${icons['template-edit']}<span>重命名</span></button>${deleteButton}`;
  document.body.classList.add('workspace-overlay-open');
  appendOverlay(menu);
}

function showWorkspaceDelete(trigger, workspace) {
  const rect = trigger.getBoundingClientRect();
  closeWorkspaceOverlays();
  const populated = workspace.projectIds?.length > 0;
  const popover = document.createElement('section');
  popover.className = 'workspace-delete-popover';
  popover.style.position = 'fixed';
  popover.dataset.workspaceId = workspace.id;
  popover.style.left = `${Math.min(innerWidth - 368, Math.max(8, rect.right - 352))}px`;
  popover.style.top = `${Math.min(innerHeight - (populated ? 220 : 150), rect.bottom + 8)}px`;
  popover.setAttribute('role', 'alertdialog');
  popover.innerHTML = populated
    ? '<h3>删除项目</h3><p>该项目中仍有画布，请选择画布的处理方式。</p><label><input type="radio" name="workspace-project-action" value="move" checked> 将画布移动到默认项目</label><label><input type="radio" name="workspace-project-action" value="delete"> 同时删除画布</label><div><button class="danger" data-workspace-confirm="delete">删除</button><button class="cancel" data-workspace-confirm="cancel">取消</button></div>'
    : '<h3>删除项目</h3><p>确定删除这个项目吗？</p><div><button class="danger" data-workspace-confirm="delete">删除</button><button class="cancel" data-workspace-confirm="cancel">取消</button></div>';
  document.body.classList.add('workspace-overlay-open');
  appendOverlay(popover);
}

function showProjectMenu(trigger, project) {
  closeOverlays();
  const rect = trigger.getBoundingClientRect();
  const menu = document.createElement('div');
  menu.className = 'project-action-menu';
  menu.dataset.projectId = project.id;
  menu.style.left = `${Math.max(8, rect.right - 152)}px`;
  menu.style.top = `${Math.min(innerHeight - 124, rect.bottom + 4)}px`;
  menu.innerHTML = `<button data-project-action="rename">${icons['template-edit']}<span>重命名</span></button><button data-project-action="move">${icons['template-back']}<span>移动到</span></button><button data-project-action="delete">${icons['template-delete']}<span>删除</span></button>`;
  appendOverlay(menu);
}

function showProjectMoveMenu(trigger, project) {
  const rect = trigger.getBoundingClientRect();
  closeOverlays();
  const menu = document.createElement('div');
  menu.className = 'project-move-menu';
  menu.dataset.projectId = project.id;
  menu.style.left = `${Math.max(8, rect.right - 208)}px`;
  menu.style.top = `${Math.min(innerHeight - 260, Math.max(8, rect.top - 8))}px`;
  const workspaces = orderedWorkspaces();
  menu.innerHTML = `<div class="project-move-title">移动到</div>${workspaces.map((item) => `<button data-move-workspace-id="${escapeHtml(item.id)}"${item.id === project.workspaceId ? ' disabled' : ''}>${icons.folder}<span class="project-move-name"></span><span class="project-move-count">${item.projectIds?.length || 0}</span></button>`).join('')}<button class="project-move-new" data-project-action="new-workspace-and-move">${icons['template-add']}<span>新建项目</span></button>`;
  menu.querySelectorAll('[data-move-workspace-id]').forEach((button, position) => { button.querySelector('.project-move-name').textContent = workspaces[position].name; });
  appendOverlay(menu);
}

function showProjectDelete(trigger, project) {
  const rect = trigger.getBoundingClientRect();
  closeOverlays();
  const popover = document.createElement('section');
  popover.className = 'project-delete-popover';
  popover.style.position = 'fixed';
  popover.dataset.projectId = project.id;
  popover.style.left = `${Math.min(innerWidth - 296, Math.max(8, rect.right - 280))}px`;
  popover.style.top = `${Math.min(innerHeight - 220, Math.max(8, rect.top - 32))}px`;
  popover.setAttribute('role', 'alertdialog');
  popover.innerHTML = '<h3>删除画布</h3><p>画布及其对话将移入回收目录，可选择是否同时回收素材资源。</p><label><input type="radio" name="project-delete-assets" value="false" checked> 仅删除画布和对话，保留素材资源</label><label><input type="radio" name="project-delete-assets" value="true"> 同时删除素材资源</label><div><button class="danger" data-project-confirm="delete">删除</button><button class="cancel" data-project-confirm="cancel">取消</button></div>';
  appendOverlay(popover);
}

async function saveProjectName(input) {
  if (input.dataset.saving || input.dataset.cancelled) return;
  input.dataset.saving = 'true';
  const projectId = input.closest('[data-project-id]')?.dataset.projectId;
  const name = input.value.trim() || input.dataset.originalName;
  if (projectId && name !== input.dataset.originalName) {
    await api(`/api/projects/${projectId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
  }
  editingProjectId = undefined;
  await refresh();
}

async function saveWorkspaceName(input) {
  if (input.dataset.saving || input.dataset.cancelled) return;
  input.dataset.saving = 'true';
  const targetId = input.closest('[data-workspace-id]')?.dataset.workspaceId;
  const name = input.value.trim() || input.dataset.originalName;
  if (targetId && name !== input.dataset.originalName) {
    await api(`/api/workspaces/${targetId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
  }
  editingWorkspaceId = undefined;
  await refresh();
}

let workspaceClickTime = 0;

listen(document, 'click', async (event) => {
  if (!(event.target instanceof Element)) return;
  const owned = root.contains(event.target) || [...overlays].some((overlay) => overlay.contains(event.target));
  if (!owned) { closeOverlays(); return; }
  if (event.target.closest('[data-action="retry-projects"]')) return refresh();
  const sidebarAction = event.target.closest('[data-action]')?.dataset.action;
  if (sidebarAction === 'collapse-sidebar' || sidebarAction === 'expand-sidebar') {
    const collapsed = sidebarAction === 'collapse-sidebar';
    closeOverlays();
    root.classList.toggle('is-collapsed', collapsed);
    root.querySelector('.project-home-sidebar').inert = collapsed;
    root.querySelector('[data-action="collapse-sidebar"]').setAttribute('aria-expanded', String(!collapsed));
    root.querySelector('[data-action="expand-sidebar"]').setAttribute('aria-expanded', String(!collapsed));
    root.querySelector(`[data-action="${collapsed ? 'expand-sidebar' : 'collapse-sidebar'}"]`).focus({ preventScroll: true });
    return;
  }
  if (!index) return;
  const workspace = event.target.closest('[data-workspace-id]');
  const card = event.target.closest('.project-home-card[data-project-id]');
  const action = event.target.closest('[data-action]')?.dataset.action;
  const workspaceAction = event.target.closest('[data-workspace-action]')?.dataset.workspaceAction;
  const workspaceConfirm = event.target.closest('[data-workspace-confirm]')?.dataset.workspaceConfirm;
  const projectAction = event.target.closest('[data-project-action]')?.dataset.projectAction;
  const projectConfirm = event.target.closest('[data-project-confirm]')?.dataset.projectConfirm;
  const moveWorkspaceId = event.target.closest('[data-move-workspace-id]')?.dataset.moveWorkspaceId;
  if (projectConfirm === 'cancel') { closeOverlays(); return; }
  if (projectConfirm === 'delete') {
    const popover = event.target.closest('.project-delete-popover');
    try {
      const deleteAssets = popover.querySelector('[name="project-delete-assets"]:checked')?.value === 'true';
      await api(`/api/projects/${popover.dataset.projectId}?delete_assets=${deleteAssets}`, { method: 'DELETE' });
      closeOverlays();
      await refresh();
    } catch (error) {
      if (active) {
        showError(error);
        alert(error.message);
      }
    }
    return;
  }
  if (moveWorkspaceId) {
    const menu = event.target.closest('.project-move-menu');
    await api(`/api/projects/${menu.dataset.projectId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: moveWorkspaceId }) });
    closeOverlays();
    await refresh();
    return;
  }
  if (projectAction) {
    const overlay = event.target.closest('.project-action-menu,.project-move-menu');
    const target = index.projects.find((item) => item.id === overlay.dataset.projectId);
    if (projectAction === 'rename') {
      editingProjectId = target.id;
      closeOverlays();
      await render();
    } else if (projectAction === 'move') {
      showProjectMoveMenu(event.target, target);
    } else if (projectAction === 'new-workspace-and-move') {
      const workspace = await api('/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '未命名项目' }) });
      await api(`/api/projects/${target.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: workspace.id }) });
      workspaceId = workspace.id;
      editingWorkspaceId = workspace.id;
      closeOverlays();
      await refresh();
    } else if (projectAction === 'delete') {
      showProjectDelete(event.target, target);
    }
    return;
  }
  if (workspaceConfirm === 'cancel') { closeWorkspaceOverlays(); return; }
  if (workspaceConfirm === 'delete') {
    const popover = event.target.closest('.workspace-delete-popover');
    const projectAction = popover.querySelector('[name="workspace-project-action"]:checked')?.value || 'move';
    await api(`/api/workspaces/${popover.dataset.workspaceId}?project_action=${projectAction}`, { method: 'DELETE' });
    workspaceId = undefined;
    closeWorkspaceOverlays();
    await refresh();
    return;
  }
  if (workspaceAction) {
    const menu = event.target.closest('.workspace-action-menu');
    const target = index.workspaces.find((item) => item.id === menu.dataset.workspaceId);
    if (workspaceAction === 'pin') {
      await api(`/api/workspaces/${target.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pinned: !target.pinned }) });
      closeWorkspaceOverlays();
      await refresh();
    } else if (workspaceAction === 'rename') {
      editingWorkspaceId = target.id;
      workspaceId = target.id;
      closeWorkspaceOverlays();
      await render();
    } else if (workspaceAction === 'delete') {
      showWorkspaceDelete(event.target, target);
    }
    return;
  }
  if (action === 'workspace-menu') {
    event.stopPropagation();
    const target = index.workspaces.find((item) => item.id === workspace.dataset.workspaceId);
    showWorkspaceMenu(event.target.closest('.project-home-workspace-more'), target);
    return;
  }
  if (!event.target.closest('.workspace-action-menu,.workspace-delete-popover,.project-action-menu,.project-move-menu,.project-delete-popover')) closeOverlays();
  if (workspace && !event.target.matches('.project-home-workspace-name')) {
    const workspaceLabel = event.target.closest('.project-home-workspace-label');
    const targetWorkspace = index.workspaces.find((item) => item.id === workspace.dataset.workspaceId);
    const isDefault = targetWorkspace?.id === index.defaultWorkspaceId;
    if (workspaceLabel && !isDefault) {
      const now = Date.now();
      if (now - workspaceClickTime < 400) {
        editingWorkspaceId = workspace.dataset.workspaceId;
        workspaceId = workspace.dataset.workspaceId;
        workspaceClickTime = 0;
        return render();
      } else {
        workspaceClickTime = now;
      }
    }
    workspaceId = workspace.dataset.workspaceId;
    return render();
  }
  if (action === 'new-workspace') {
    const workspace = await api('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '未命名项目' }),
    });
    workspaceId = workspace.id;
    editingWorkspaceId = workspace.id;
    await refresh();
    return;
  }
  if (action === 'new-project') {
    const project = await api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, name: newProjectName() }) });
    return openCanvas(project.id, true);
  }
  if (action === 'project-menu') {
    event.stopPropagation();
    const target = index.projects.find((item) => item.id === card.dataset.projectId);
    showProjectMenu(event.target.closest('.project-home-card-more'), target);
    return;
  }
  if (card && !event.target.matches('.project-home-project-name')) return openCanvas(card.dataset.projectId);
});

listen(root, 'keydown', async (event) => {
  const workspaceInput = event.target.closest('.project-home-workspace-name');
  const projectInput = event.target.closest('.project-home-project-name');
  const input = workspaceInput || projectInput;
  if (!input) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    await (workspaceInput ? saveWorkspaceName(input) : saveProjectName(input));
  } else if (event.key === 'Escape') {
    event.preventDefault();
    input.dataset.cancelled = 'true';
    if (workspaceInput) editingWorkspaceId = undefined;
    else editingProjectId = undefined;
    await render();
  }
});

listen(root, 'focusout', async (event) => {
  const workspaceInput = event.target.closest('.project-home-workspace-name');
  const projectInput = event.target.closest('.project-home-project-name');
  if (workspaceInput) await saveWorkspaceName(workspaceInput);
  else if (projectInput) await saveProjectName(projectInput);
});

listen(root, 'dragstart', (event) => {
  const card = event.target.closest('[data-project-id]');
  if (card) event.dataTransfer.setData('text/project-id', card.dataset.projectId);
});
listen(root, 'dragover', (event) => { if (event.target.closest('[data-workspace-id]')) event.preventDefault(); });
listen(root, 'drop', async (event) => {
  const workspace = event.target.closest('[data-workspace-id]');
  const projectId = event.dataTransfer.getData('text/project-id');
  if (!workspace || !projectId) return;
  event.preventDefault();
  await api(`/api/projects/${projectId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: workspace.dataset.workspaceId }) });
  await refresh();
});

searchRoot.render(createElement(Search, {
  scope: '画布列表',
  inputLabel: '搜索画布名称',
  onQueryChange(value) {
    searchQuery = value.trim().toLowerCase();
    filterProjects();
  },
}));
window.zhenhuiDesktop?.onHomeShown(() => { if (!editingWorkspaceId && !editingProjectId) void refresh(); });
void refresh();

return function unmountProjectHome() {
  if (!active) return;
  active = false;
  window.zhenhuiDesktop?.onHomeShown(null);
  ++renderVersion;
  ++refreshVersion;
  controller.abort();
  previewController?.abort();
  previewObserver?.disconnect();
  previewQueue = [];
  closeOverlays();
  editingWorkspaceId = undefined;
  editingProjectId = undefined;
  workspaceId = undefined;
  workspaceClickTime = 0;
  index = undefined;
  searchRoot.unmount();
  root.remove();
};
}

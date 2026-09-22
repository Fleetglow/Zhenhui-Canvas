import { STORAGE_KEYS } from './storageKeys.js';
import { icons } from './icons.js';
import { SettingsPanel } from './SettingsPanel.js';
import { connectGeneralSettingsSync, loadGeneralSettings, readSetting } from './settingsStore.js';
import { escapeHtml, migrateLegacyStorageKeys } from './utils.js';

migrateLegacyStorageKeys();

let index;
let settingsPanel;
let workspaceId;
let editingWorkspaceId;
let editingProjectId;
let renderVersion = 0;

document.querySelector('[data-action="new-workspace"]').innerHTML = icons['template-add'];

const themedIcon = (name) => String(icons[name] || '').replaceAll('#1C2024', 'currentColor');
const themeButton = document.querySelector('[data-action="toggle-theme"]');
const settingsButton = document.querySelector('[data-action="open-settings"]');
themeButton.querySelector('span').innerHTML = themedIcon('dark-mode');
settingsButton.querySelector('span').innerHTML = themedIcon('settings');

const updateThemeButton = () => {
  const dark = document.documentElement.dataset.theme === 'dark';
  themeButton.setAttribute('aria-pressed', String(dark));
  themeButton.title = themeButton.ariaLabel = dark ? '亮色模式' : '暗色模式';
};

const toggleTheme = () => {
  const dark = document.documentElement.dataset.theme !== 'dark';
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  localStorage.setItem(STORAGE_KEYS.theme, dark ? 'dark' : 'light');
  updateThemeButton();
};

settingsPanel = new SettingsPanel({ icons });
connectGeneralSettingsSync((settings) => settingsPanel.applyGeneralSettings(settings));
themeButton.addEventListener('click', toggleTheme);
settingsButton.addEventListener('click', (event) => settingsPanel.open(event.currentTarget));
updateThemeButton();

const api = async (url, options) => {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).detail || `HTTP ${response.status}`);
  return response.json();
};

const newProjectName = () => {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `新建项目 ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
};

const formatTime = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return date.toDateString() === now.toDateString() ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${pad(date.getMonth() + 1)}月${pad(date.getDate())}日`;
};

const projectAssetUrl = (url, projectId) => String(url || '').replace(/^\/api\/assets\//, `/api/projects/${projectId}/assets/`);

const recentCanvasImages = (project, projectId) => {
  const candidates = [];
  (project.nodes || []).forEach((node, nodeIndex) => {
    const fallback = nodeIndex + 1;
    if (node.data?.image) candidates.push({ url: node.data.image, time: Number(node.data.imageReceivedAt || node.data.createdAt) || fallback });
    (node.data?.results || []).forEach((result, resultIndex) => {
      if (result?.url) candidates.push({ url: result.url, time: Number(result.receivedAt || result.meta?.createdAt) || fallback + (resultIndex + 1) / 100 });
    });
  });
  const seen = new Set();
  return candidates.sort((a, b) => b.time - a.time).filter(({ url }) => !seen.has(url) && seen.add(url)).slice(0, 4).map(({ url }) => projectAssetUrl(url, projectId));
};

const openCanvas = async (projectId, isNew = false) => {
  await api(`/api/projects/${projectId}/activate`, { method: 'POST' });
  location.href = `/canvas.html?projectId=${encodeURIComponent(projectId)}${isNew ? '&new=1' : ''}`;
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

async function render() {
  const version = ++renderVersion;
  const current = index.projects.find((project) => project.id === index.activeProjectId);
  workspaceId ||= current?.workspaceId || index.workspaces[0]?.id;
  const workspace = index.workspaces.find((item) => item.id === workspaceId) || index.workspaces[0];
  workspaceId = workspace?.id;

  const workspaces = document.getElementById('project-home-workspaces');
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
      input.setAttribute('aria-label', '工作空间名称');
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
    const input = document.querySelector('.project-home-workspace-name');
    input?.focus();
    input?.select();
  });

  document.getElementById('project-home-title').textContent = workspace?.name || '项目';
  document.getElementById('project-home-count').textContent = workspace?.projectIds?.length || 0;
  const projectMap = new Map(index.projects.map((project) => [project.id, project]));
  const metas = (workspace?.projectIds || [])
    .map((id, position) => ({ ...projectMap.get(id), position }))
    .filter((project) => project.id)
    .sort((a, b) => {
      const aOpened = Date.parse(a.lastOpenedAt) || 0;
      const bOpened = Date.parse(b.lastOpenedAt) || 0;
      return bOpened - aOpened || a.position - b.position;
    });
  const projects = await Promise.all(metas.map((meta) => api(`/api/projects/${meta.id}`)));
  if (version !== renderVersion) return;

  const newCard = document.createElement('button');
  newCard.className = 'project-home-card project-home-card-new';
  newCard.dataset.action = 'new-project';
  newCard.innerHTML = `<span class="project-home-preview-clip"><span class="project-home-preview">${icons['template-add']}</span></span><span class="project-home-card-info"><span class="project-home-card-copy"><h3>新建项目</h3></span></span>`;
  const cards = projects.map((project, position) => {
    const meta = metas[position];
    const card = document.createElement('article');
    card.className = 'project-home-card';
    card.draggable = true;
    card.dataset.projectId = meta.id;
    const images = recentCanvasImages(project, meta.id)
      .filter((url) => url.startsWith('/api/projects/') || url.startsWith('/api/assets/'));
    card.innerHTML = `<div class="project-home-preview-clip"><div class="project-home-preview image-count-${images.length}"></div></div><div class="project-home-card-info"><div class="project-home-card-copy"><h3></h3><p>${project.nodes?.length || 0}个节点 · ${formatTime(meta.updatedAt || meta.createdAt)} 修改</p></div><button class="project-home-card-more" data-action="project-menu" aria-label="项目菜单">${icons.more}</button></div>`;
    const preview = card.querySelector('.project-home-preview');
    for (const url of images) {
      const span = document.createElement('span');
      span.style.backgroundImage = `url(${JSON.stringify(url)})`;
      preview.append(span);
    }
    const title = card.querySelector('h3');
    if (meta.id === editingProjectId) {
      const input = document.createElement('input');
      input.className = 'project-home-project-name';
      input.value = meta.name;
      input.dataset.originalName = meta.name;
      input.setAttribute('aria-label', '项目名称');
      title.replaceWith(input);
    } else {
      title.textContent = meta.name;
    }
    return card;
  });
  document.getElementById('project-home-grid').replaceChildren(newCard, ...cards);
  queueMicrotask(() => {
    const input = document.querySelector('.project-home-project-name');
    input?.focus();
    input?.select();
  });
}

async function refresh() {
  index = await api('/api/projects');
  await render();
}

function closeOverlays() {
  document.querySelectorAll('.workspace-action-menu,.workspace-delete-popover,.project-action-menu,.project-move-menu,.project-delete-popover').forEach((item) => item.remove());
  document.body.classList.remove('workspace-overlay-open');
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
  document.body.appendChild(menu);
}

function showWorkspaceDelete(trigger, workspace) {
  const rect = trigger.getBoundingClientRect();
  closeWorkspaceOverlays();
  const populated = workspace.projectIds?.length > 0;
  const popover = document.createElement('section');
  popover.className = 'workspace-delete-popover';
  popover.dataset.workspaceId = workspace.id;
  popover.style.left = `${Math.min(innerWidth - 368, Math.max(8, rect.right - 352))}px`;
  popover.style.top = `${Math.min(innerHeight - (populated ? 220 : 150), rect.bottom + 8)}px`;
  popover.setAttribute('role', 'alertdialog');
  popover.innerHTML = populated
    ? '<h3>删除工作空间</h3><p>该工作空间中仍有项目，请选择项目的处理方式。</p><label><input type="radio" name="workspace-project-action" value="move" checked> 将项目移动到默认工作空间</label><label><input type="radio" name="workspace-project-action" value="delete"> 同时删除项目</label><div><button class="danger" data-workspace-confirm="delete">删除</button><button class="cancel" data-workspace-confirm="cancel">取消</button></div>'
    : '<h3>删除工作空间</h3><p>确定删除这个工作空间吗？</p><div><button class="danger" data-workspace-confirm="delete">删除</button><button class="cancel" data-workspace-confirm="cancel">取消</button></div>';
  document.body.classList.add('workspace-overlay-open');
  document.getElementById('project-home').appendChild(popover);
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
  document.body.appendChild(menu);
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
  menu.innerHTML = `<div class="project-move-title">移动到</div>${workspaces.map((item) => `<button data-move-workspace-id="${escapeHtml(item.id)}"${item.id === project.workspaceId ? ' disabled' : ''}>${icons.folder}<span class="project-move-name"></span><span class="project-move-count">${item.projectIds?.length || 0}</span></button>`).join('')}<button class="project-move-new" data-project-action="new-workspace-and-move">${icons['template-add']}<span>新建工作空间</span></button>`;
  menu.querySelectorAll('[data-move-workspace-id]').forEach((button, position) => { button.querySelector('.project-move-name').textContent = workspaces[position].name; });
  document.body.appendChild(menu);
}

function showProjectDelete(trigger, project) {
  const rect = trigger.getBoundingClientRect();
  closeOverlays();
  const popover = document.createElement('section');
  popover.className = 'project-delete-popover';
  popover.dataset.projectId = project.id;
  popover.style.left = `${Math.min(innerWidth - 296, Math.max(8, rect.right - 280))}px`;
  popover.style.top = `${Math.min(innerHeight - 150, Math.max(8, rect.top - 32))}px`;
  popover.setAttribute('role', 'alertdialog');
  popover.innerHTML = '<h3>删除项目</h3><p>项目和素材将移动到回收目录，不会立即物理删除。</p><div><button class="danger" data-project-confirm="delete">删除</button><button class="cancel" data-project-confirm="cancel">取消</button></div>';
  document.getElementById('project-home').appendChild(popover);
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

document.addEventListener('click', async (event) => {
  const workspace = event.target.closest('[data-workspace-id]');
  const card = event.target.closest('[data-project-id]');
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
      await api(`/api/projects/${popover.dataset.projectId}`, { method: 'DELETE' });
      closeOverlays();
      await refresh();
    } catch (error) {
      alert(error.message);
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
      const workspace = await api('/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '新工作空间' }) });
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
      body: JSON.stringify({ name: '新工作空间' }),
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
  if (card && !event.target.matches('.project-home-project-name')) openCanvas(card.dataset.projectId);
});

document.addEventListener('keydown', async (event) => {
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

document.addEventListener('focusout', async (event) => {
  const workspaceInput = event.target.closest('.project-home-workspace-name');
  const projectInput = event.target.closest('.project-home-project-name');
  if (workspaceInput) await saveWorkspaceName(workspaceInput);
  else if (projectInput) await saveProjectName(projectInput);
});

document.addEventListener('dragstart', (event) => {
  const card = event.target.closest('[data-project-id]');
  if (card) event.dataTransfer.setData('text/project-id', card.dataset.projectId);
});
document.addEventListener('dragover', (event) => { if (event.target.closest('[data-workspace-id]')) event.preventDefault(); });
document.addEventListener('drop', async (event) => {
  const workspace = event.target.closest('[data-workspace-id]');
  const projectId = event.dataTransfer.getData('text/project-id');
  if (!workspace || !projectId) return;
  event.preventDefault();
  await api(`/api/projects/${projectId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: workspace.dataset.workspaceId }) });
  await refresh();
});

window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEYS.theme) return;
  if (event.newValue === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  updateThemeButton();
});

async function start() {
  await loadGeneralSettings();
  index = await api('/api/projects');
  if (readSetting('loadRecent') && index.activeProjectId && new URLSearchParams(location.search).get('home') !== '1') return openCanvas(index.activeProjectId);
  await render();
  document.documentElement.removeAttribute('data-startup-pending');
}

start().catch((error) => {
  document.documentElement.removeAttribute('data-startup-pending');
  console.error(error);
});

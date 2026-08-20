import { icons } from './icons.js';

let index;
let workspaceId;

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

const openCanvas = async (projectId) => {
  await api(`/api/projects/${projectId}/activate`, { method: 'POST' });
  location.href = `/canvas.html?projectId=${encodeURIComponent(projectId)}`;
};

async function render() {
  const current = index.projects.find((project) => project.id === index.activeProjectId);
  workspaceId ||= current?.workspaceId || index.workspaces[0]?.id;
  const workspace = index.workspaces.find((item) => item.id === workspaceId) || index.workspaces[0];
  workspaceId = workspace?.id;

  const workspaces = document.getElementById('project-home-workspaces');
  workspaces.replaceChildren(...index.workspaces.map((item) => {
    const button = document.createElement('button');
    button.className = `project-home-workspace${item.id === workspaceId ? ' active' : ''}`;
    button.dataset.workspaceId = item.id;
    button.dataset.count = item.projectIds?.length || 0;
    button.textContent = item.name;
    return button;
  }));

  document.getElementById('project-home-title').textContent = workspace?.name || '项目';
  document.getElementById('project-home-count').textContent = workspace?.projectIds?.length || 0;
  const grid = document.getElementById('project-home-grid');
  grid.innerHTML = '<button class="project-home-card project-home-card-new" data-action="new-project"><span class="project-home-preview"></span><span class="project-home-card-info"><span class="project-home-card-copy"><h3>新建项目</h3></span></span></button>';

  const projectMap = new Map(index.projects.map((project) => [project.id, project]));
  for (const meta of (workspace?.projectIds || []).map((id) => projectMap.get(id)).filter(Boolean)) {
    const project = await api(`/api/projects/${meta.id}`);
    const card = document.createElement('article');
    card.className = 'project-home-card';
    card.draggable = true;
    card.dataset.projectId = meta.id;
    const images = recentCanvasImages(project, meta.id);
    card.innerHTML = `<div class="project-home-preview image-count-${images.length}">${images.map((url) => `<span style="background-image:url('${url}')"></span>`).join('')}</div><div class="project-home-card-info"><div class="project-home-card-copy"><h3></h3><p>${project.nodes?.length || 0}个节点 · ${formatTime(meta.updatedAt || meta.createdAt)} 修改</p></div><button class="project-home-card-more" data-action="project-menu" aria-label="项目菜单">${icons.more}</button></div>`;
    card.querySelector('h3').textContent = meta.name;
    grid.appendChild(card);
  }
}

async function refresh() {
  index = await api('/api/projects');
  await render();
}

document.addEventListener('click', async (event) => {
  const workspace = event.target.closest('[data-workspace-id]');
  const card = event.target.closest('[data-project-id]');
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (workspace) { workspaceId = workspace.dataset.workspaceId; return render(); }
  if (action === 'new-workspace') {
    const name = prompt('工作空间名称', '新工作空间');
    if (name?.trim()) { await api('/api/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name.trim() }) }); await refresh(); }
    return;
  }
  if (action === 'new-project') {
    const project = await api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, name: newProjectName() }) });
    return openCanvas(project.id);
  }
  if (action === 'project-menu') { event.stopPropagation(); return; }
  if (card) openCanvas(card.dataset.projectId);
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
  if (event.key !== 'mace-canvas-theme') return;
  if (event.newValue === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
});

refresh().catch(console.error);

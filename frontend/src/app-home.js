import { createAppShell, pages } from './app-shell.js';
import { initDesktopUpdateListener, openCanvasUrl } from './desktop-canvas.js';
import { mountProjectHome } from './project-home.js';
import { mountConversationPage } from './conversation-page.js';
import { mountInspirationPage } from './inspiration-page.js';
import { migrateLegacyStorageKeys } from './utils.js';
import { loadGeneralSettings, readSetting } from './settingsStore.js';

migrateLegacyStorageKeys();
initDesktopUpdateListener();

let shell;
let unmountPage;
let activeRoute;
let conversationHandoff;

function openConversation({ conversationId, reference }) {
  const hash = `#/chat?${new URLSearchParams({ conversationId: conversationId || 'new' })}`;
  conversationHandoff = { hash, reference };
  location.hash = hash;
}

function clearConversationTarget() {
  const url = new URL(location.href);
  if (url.hash !== activeRoute || !url.hash.startsWith('#/chat?')) return;
  activeRoute = url.hash = '#/chat';
  history.replaceState(history.state, '', url);
}

function route() {
  const url = new URL(location.href);
  const [requested, ...query] = url.hash.slice(2).split('?');
  const startupPage = !activeRoute && !url.hash && !url.search ? readSetting('startupPage') : '';
  const page = pages.find((item) => item.id === requested)
    || pages.find((item) => item.id === (url.searchParams.get('home') === '1' || startupPage === 'recentCanvas' ? 'projects' : startupPage || 'inspiration'));
  const params = new URLSearchParams(page.id === 'chat' ? query.join('?') : '');
  const selected = params.get('conversationId');
  const conversationId = selected === 'new' || /^[a-f0-9]{32}$/.test(selected) ? selected : undefined;
  const asset = params.get('asset');
  const target = new URLSearchParams();
  if (conversationId) target.set('conversationId', conversationId);
  if (asset && conversationId && conversationId !== 'new') target.set('asset', asset);
  const hash = `#/${page.id}${target.size ? `?${target}` : ''}`;
  if (url.hash !== hash || url.searchParams.has('home')) {
    url.hash = hash;
    url.searchParams.delete('home');
    history.replaceState(null, '', url);
  }
  if (activeRoute === hash) return;
  const reference = conversationHandoff?.hash === hash ? conversationHandoff.reference : undefined;
  conversationHandoff = undefined;
  unmountPage?.();
  shell.content.replaceChildren();
  shell.selectPage(page);
  unmountPage = undefined;
  if (activeRoute) shell.content.focus({ preventScroll: true });
  activeRoute = hash;
  if (page.id === 'projects') unmountPage = mountProjectHome(shell.content);
  else if (page.id === 'chat') unmountPage = mountConversationPage(shell.content, { conversationId, asset, reference, clearConversationTarget });
  else if (page.id === 'inspiration') unmountPage = mountInspirationPage(shell.content);
  else if (page.id === 'history') {
    let cancelled = false;
    let unmountHistory;
    unmountPage = () => { cancelled = true; unmountHistory?.(); };
    const loadHistory = () => {
      shell.content.innerHTML = '<div class="app-page-notice" role="status">正在加载…</div>';
      void import('./history-page.js').then(({ mountHistoryPage }) => {
        if (cancelled) return;
        shell.content.replaceChildren();
        unmountHistory = mountHistoryPage(shell.content, { openConversation });
      }).catch(() => {
        if (cancelled) return;
        shell.content.innerHTML = '<div class="app-page-notice"><p>历史页加载失败</p><button type="button">重试</button></div>';
        shell.content.querySelector('button').onclick = loadHistory;
      });
    };
    loadHistory();
  }
}

async function start() {
  while (true) {
    try {
      const response = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      const health = await response.json();
      // 降级时后端已启动，仍需允许进入设置恢复数据目录。
      if ((response.ok && health.status === 'ok') || health.status === 'degraded') break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  await loadGeneralSettings();
  const url = new URL(location.href);
  if (!url.hash && !url.search && readSetting('startupPage') === 'recentCanvas') {
    try {
      const response = await fetch('/api/projects', { signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        const index = await response.json();
        if (index.projects?.some(project => project.id === index.activeProjectId) && location.href === url.href) {
          const target = '/canvas.html?' + new URLSearchParams({ projectId: index.activeProjectId, restoreRecent: '1' });
          await openCanvasUrl(target, (path) => location.replace(path));
          if (!window.zhenhuiDesktop) return;
        }
      }
    } catch (error) {
      console.warn('最近画布读取失败', error);
    }
  }
  shell = createAppShell(document.getElementById('app-home'));
  window.addEventListener('hashchange', route);
  route();
  document.documentElement.removeAttribute('data-startup-pending');
}

void start();

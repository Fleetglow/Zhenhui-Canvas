import { createAppShell, pages, renderPlaceholder } from './app-shell.js';
import { mountProjectHome } from './project-home.js';
import { mountConversationPage } from './conversation-page.js';
import { mountInspirationPage } from './inspiration-page.js';
import { migrateLegacyStorageKeys } from './utils.js';

migrateLegacyStorageKeys();

let shell;
let unmountPage;
let activePage;

function route() {
  const url = new URL(location.href);
  const requested = url.hash.slice(2);
  const page = pages.find((item) => item.id === requested)
    || pages.find((item) => item.id === (url.searchParams.get('home') === '1' ? 'projects' : 'inspiration'));
  if (url.hash !== `#/${page.id}` || url.searchParams.has('home')) {
    url.hash = `/${page.id}`;
    url.searchParams.delete('home');
    history.replaceState(null, '', url);
  }
  if (activePage === page.id) return;
  unmountPage?.();
  shell.content.replaceChildren();
  shell.selectPage(page);
  unmountPage = undefined;
  if (page.id === 'projects') unmountPage = mountProjectHome(shell.content);
  else if (page.id === 'chat') unmountPage = mountConversationPage(shell.content);
  else if (page.id === 'inspiration') unmountPage = mountInspirationPage(shell.content);
  else renderPlaceholder(shell.content, page);
  if (activePage) shell.content.focus({ preventScroll: true });
  activePage = page.id;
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
  shell = createAppShell(document.getElementById('app-home'));
  window.addEventListener('hashchange', route);
  route();
  document.documentElement.removeAttribute('data-startup-pending');
}

void start();

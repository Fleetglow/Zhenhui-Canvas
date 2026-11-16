import { createAppShell, pages, renderPlaceholder } from './app-shell.js';
import { mountProjectHome } from './project-home.js';
import { migrateLegacyStorageKeys } from './utils.js';

migrateLegacyStorageKeys();

const shell = createAppShell(document.getElementById('app-home'));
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
  else renderPlaceholder(shell.content, page);
  if (activePage) shell.content.focus({ preventScroll: true });
  activePage = page.id;
}

window.addEventListener('hashchange', route);
route();
document.documentElement.removeAttribute('data-startup-pending');

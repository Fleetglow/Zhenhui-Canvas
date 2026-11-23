import { icons } from './icons.js';
import { STORAGE_KEYS } from './storageKeys.js';
import { createSettingsPanelLoader } from './settings-panel-loader.js';
import { connectGeneralSettingsSync, loadGeneralSettings } from './settingsStore.js';
import { switchThemeWithReveal } from './theme-reveal.js';
import inspirationOutline from './assets/navigation/inspiration-outline.svg?raw';
import inspirationFilled from './assets/navigation/inspiration-filled.svg?raw';
import chatOutline from './assets/navigation/chat-outline.svg?raw';
import chatFilled from './assets/navigation/chat-filled.svg?raw';
import projectsOutline from './assets/navigation/projects-outline.svg?raw';
import projectsFilled from './assets/navigation/projects-filled.svg?raw';
import historyOutline from './assets/navigation/history-outline.svg?raw';
import historyFilled from './assets/navigation/history-filled.svg?raw';
import navigationLogo from './assets/navigation/logo.svg?raw';

const navigationIcons = {
  inspiration: { outline: inspirationOutline, filled: inspirationFilled },
  chat: { outline: chatOutline, filled: chatFilled },
  projects: { outline: projectsOutline, filled: projectsFilled },
  history: { outline: historyOutline, filled: historyFilled },
};
const navigationIcon = (id, selected = false) => navigationIcons[id][selected ? 'filled' : 'outline'].replaceAll('#1C2024', 'currentColor');

export const pages = [
  { id: 'inspiration', label: '灵感', icon: 'generate', description: '灵感内容即将上线，先从画布开始创作。' },
  { id: 'chat', label: '对话', icon: 'agent-new-chat', description: '独立对话即将上线，现有对话仍可在画布中使用。' },
  { id: 'projects', label: '画布', icon: 'grid' },
  { id: 'history', label: '历史', icon: 'folder', description: '历史图库即将上线，现有生成记录仍可在画布中查看。' },
];

const icon = (name) => String(icons[name] || '').replaceAll('#1C2024', 'currentColor').replaceAll('#1F2533', 'currentColor');

export function createAppShell(root) {
  root.innerHTML = `<aside class="app-sidebar" aria-label="应用导航">
    <a class="app-logo" href="#/inspiration" aria-label="甄绘画布首页">${navigationLogo}</a>
    <nav class="app-navigation" aria-label="主导航">${pages.map((page) => `<a class="app-nav-link" href="#/${page.id}" data-page="${page.id}"><span class="app-nav-icon" aria-hidden="true">${navigationIcon(page.id)}</span><span>${page.label}</span></a>`).join('')}</nav>
    <div class="app-sidebar-tools">
      <button class="app-tool-button" type="button" data-action="toggle-theme" title="暗色模式" aria-label="暗色模式" aria-pressed="false"><span aria-hidden="true">${icon('dark-mode')}</span></button>
      <button class="app-tool-button" type="button" data-action="open-settings" title="设置" aria-label="设置"><span aria-hidden="true">${icon('settings')}</span></button>
    </div>
  </aside><main id="app-content" class="app-content" tabindex="-1"></main>`;

  const content = root.querySelector('#app-content');
  const themeButton = root.querySelector('[data-action="toggle-theme"]');
  const onChange = (name, enabled) => window.dispatchEvent(new CustomEvent('general-setting-changed', { detail: { name, enabled } }));
  const settingsPanel = createSettingsPanelLoader({ icons, onChange,
    onApiSettingsChange: () => window.dispatchEvent(new Event('api-settings-changed')),
    onLoadError: (message) => window.alert(message),
  });
  void loadGeneralSettings();
  connectGeneralSettingsSync((settings) => {
    Object.entries(settings || {}).forEach(([name, value]) => onChange(name, Boolean(value)));
    settingsPanel.refreshGeneral();
  });

  const updateThemeButton = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeButton.setAttribute('aria-pressed', String(dark));
    themeButton.title = themeButton.ariaLabel = dark ? '亮色模式' : '暗色模式';
  };
  themeButton.addEventListener('click', () => switchThemeWithReveal(themeButton, (next) => {
    if (next === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    localStorage.setItem(STORAGE_KEYS.theme, next);
    updateThemeButton();
  }).catch((error) => console.error('主题切换失败', error)));
  root.querySelector('[data-action="open-settings"]').addEventListener('click', (event) => settingsPanel.open(event.currentTarget));
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEYS.theme && event.key !== null) return;
    if (localStorage.getItem(STORAGE_KEYS.theme) === 'dark') document.documentElement.dataset.theme = 'dark';
    else delete document.documentElement.dataset.theme;
    updateThemeButton();
  });
  updateThemeButton();

  return {
    content,
    selectPage(page) {
      root.querySelectorAll('[data-page]').forEach((link) => {
        link.querySelector('.app-nav-icon').innerHTML = navigationIcon(link.dataset.page, link.dataset.page === page.id);
        if (link.dataset.page === page.id) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
      });
      content.setAttribute('aria-label', page.label);
      document.title = `甄绘画布 - ${page.label}`;
    },
  };
}

export function renderPlaceholder(container, page) {
  container.innerHTML = `<section class="app-placeholder" aria-labelledby="page-title">
    ${page.id === 'inspiration' ? '<div class="app-greeting-eyes" aria-hidden="true"><i></i><i></i></div>' : `<span class="app-placeholder-icon" aria-hidden="true">${navigationIcon(page.id)}</span>`}
    <h1 id="page-title">${page.id === 'inspiration' ? '你好，今天想要创作什么？' : page.label}</h1>
    <p>${page.description}</p>
    <a class="app-primary-link" href="#/projects">前往画布<span aria-hidden="true">${icon('template-back')}</span></a>
  </section>`;
}

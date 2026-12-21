import './theme-reveal.css';
import { prefersReducedMotion } from './settingsStore.js';

let switching = false;

export async function switchThemeWithReveal(button, applyTheme) {
  if (switching) return;
  const root = document.documentElement;
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  const apply = () => {
    applyTheme(next);
    window.zhenhuiDesktop?.setTheme?.(next);
  };
  if (!button || !document.startViewTransition || document.hidden || prefersReducedMotion()) {
    apply();
    return;
  }

  const { left, top, width, height } = button.getBoundingClientRect();
  const x = left + width / 2;
  const y = top + height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 2;
  root.style.setProperty('--theme-reveal-origin', `${x}px ${y}px`);
  root.style.setProperty('--theme-reveal-radius', `${radius}px`);
  root.classList.add('theme-reveal');
  switching = true;
  try {
    const transition = document.startViewTransition(apply);
    transition.ready.catch(() => {}); // A skipped animation still applies the theme.
    await transition.finished;
  } finally {
    root.classList.remove('theme-reveal');
    root.style.removeProperty('--theme-reveal-origin');
    root.style.removeProperty('--theme-reveal-radius');
    switching = false;
  }
}

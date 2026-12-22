import './conversation-background.css';
import { createFlowBackground, FLOW_SCENES } from './flow-background.js';
import { prefersReducedMotion } from './settingsStore.js';
import { STORAGE_KEYS } from './storageKeys.js';

const PRESETS = ['original', ...Object.keys(FLOW_SCENES)];
let preference = 'original';

export const backgroundControls = `
  <div class="background-controls" hidden>
    <button type="button" class="background-next" aria-label="下一个背景" title="下一个背景">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 3.5 4.5 4.5L4 12.5M12 3.5v9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <span class="background-status" role="status"></span>
    <button type="button" class="background-pause" aria-label="暂停背景动画" title="暂停背景动画" hidden>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>
    </button>
  </div>`;

const PALETTES = {
  light: ['#a7f3d0', '#bae6fd', '#d9f99d', '#99f6e4'],
  dark: ['#143927', '#11275a', '#3a2e12', '#1c4a41'],
};

// 原背景先在 1/8 分辨率上画柔光，再放大；这里直接用 CSS 拉伸画布。
const SCALE = 8;
const SPEED = 0.0005;
const FOLLOW = 0.3;
const FLOW_START_TIME = 14;

export function mountConversationBackground(canvas, controls, signal, scrollRoot) {
  const ctx = canvas.getContext('2d');
  const flowCanvas = canvas.cloneNode();
  flowCanvas.classList.add('flow-background-canvas');
  flowCanvas.hidden = true;
  canvas.after(flowCanvas);

  const workspace = canvas.parentElement;
  const theme = document.documentElement;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const next = controls.querySelector('.background-next');
  const status = controls.querySelector('.background-status');
  const toggle = controls.querySelector('.background-pause');
  const glyph = toggle.querySelector('path');
  try { preference = localStorage.getItem(STORAGE_KEYS.welcomeBackground) || 'original'; } catch {}
  const blobs = PALETTES.light.map(() => ({
    x: Math.random(), y: Math.random(),
    phaseX: Math.random() * Math.PI * 2, phaseY: Math.random() * Math.PI * 2,
    speedX: 0.6 + Math.random() * 0.8, speedY: 0.6 + Math.random() * 0.8,
    offsetX: 0, offsetY: 0,
  }));
  let visible = true;
  let inView = !scrollRoot;
  let paused = false;
  let pointer;
  let frameId = 0;
  let last = 0;
  let time = 0;
  let flowTime = FLOW_START_TIME;
  let flow;
  let preset;
  let width = 0;
  let height = 0;

  function drawOriginal(dt, mode) {
    if (!ctx) return false;
    time += dt;
    const { width, height } = canvas;
    const colors = PALETTES[mode];
    ctx.clearRect(0, 0, width, height);
    for (const [i, b] of blobs.entries()) {
      const x = (b.x + Math.sin(time * SPEED * b.speedX + b.phaseX) * 0.35) * width;
      const y = (b.y + Math.cos(time * SPEED * b.speedY + b.phaseY) * 0.3) * height;
      const follow = pointer && i < 2 ? FOLLOW * (i ? 0.4 : 0.8) : 0;
      const ease = 1 - 0.96 ** (dt / 16.67);
      b.offsetX += ((pointer ? (pointer.x - x) * follow : 0) - b.offsetX) * ease;
      b.offsetY += ((pointer ? (pointer.y - y) * follow : 0) - b.offsetY) * ease;
      const radius = 0.55 * Math.max(width, height) * (0.8 + 0.2 * Math.sin(time * SPEED * 1.7 + b.phaseX));
      const cx = x + b.offsetX, cy = y + b.offsetY;
      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      gradient.addColorStop(0, `${colors[i]}cc`);
      gradient.addColorStop(0.5, `${colors[i]}5c`);
      gradient.addColorStop(1, `${colors[i]}00`);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    }
    return true;
  }

  function draw(dt = 0) {
    const mode = theme.dataset.theme === 'dark' ? 'dark' : 'light';
    if (preset === 'original') return drawOriginal(dt, mode);
    if (flow === undefined) flow = createFlowBackground(flowCanvas);
    flowTime += dt / 1000;
    return flow?.draw(preset, mode, flowTime, width, height) ?? false;
  }

  function tick(now) {
    if (preset !== 'original' && now - last < 32) {
      frameId = requestAnimationFrame(tick);
      return;
    }
    if (!draw(last ? Math.min(now - last, preset === 'original' ? 50 : 100) : 0)) {
      sync();
      return;
    }
    last = now;
    frameId = requestAnimationFrame(tick);
  }

  function sync() {
    const reduced = prefersReducedMotion();
    let drawn = false;
    if (visible && inView && !document.hidden && width && height) {
      drawn = draw();
      const isFlow = preset !== 'original';
      flowCanvas.hidden = !isFlow || !drawn;
      canvas.style.visibility = flowCanvas.hidden ? '' : 'hidden';
      canvas.style.removeProperty('background-image');
      if (isFlow && !drawn) {
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        const mode = theme.dataset.theme === 'dark' ? 'dark' : 'light';
        const [base, glow, , highlight] = FLOW_SCENES[preset][mode];
        canvas.style.backgroundImage = `radial-gradient(ellipse at 68% 32%, ${highlight}, transparent 65%), linear-gradient(155deg, ${glow}, ${base})`;
      }
    }
    if (!drawn || paused || reduced) {
      cancelAnimationFrame(frameId);
      frameId = last = 0;
    } else if (!frameId) {
      frameId = requestAnimationFrame(tick);
    }
    controls.hidden = !visible;
    toggle.hidden = !drawn || reduced;
  }

  function resize() {
    if (!visible) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const w = Math.max(2, Math.ceil(width / SCALE));
    const h = Math.max(2, Math.ceil(height / SCALE));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    sync();
  }

  function selectPreset(name) {
    preference = PRESETS.includes(name) ? name : 'original';
    if (preset !== preference) flowTime = FLOW_START_TIME;
    preset = preference;
    if (preset === 'original') delete workspace.dataset.flowBackground;
    else workspace.dataset.flowBackground = preset;
    const label = FLOW_SCENES[preset]?.label ?? '原版渐变';
    status.textContent = `当前背景：${label}`;
    next.title = `下一个背景（当前：${label}）`;
    pointer = null;
    sync();
  }

  next.addEventListener('click', () => {
    const index = PRESETS.indexOf(preset);
    selectPreset(PRESETS[(index + 1) % PRESETS.length]);
    try { localStorage.setItem(STORAGE_KEYS.welcomeBackground, preset); } catch {}
  }, { signal });
  window.addEventListener('storage', (event) => {
    if (event.storageArea === localStorage && (event.key === STORAGE_KEYS.welcomeBackground || event.key === null)) {
      selectPreset(event.newValue);
    }
  }, { signal });
  flowCanvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    sync();
  }, { signal });
  flowCanvas.addEventListener('webglcontextrestored', () => {
    flow = undefined;
    sync();
  }, { signal });

  workspace.addEventListener('pointermove', (event) => {
    if (!frameId || preset !== 'original' || event.pointerType === 'touch') return;
    const bounds = workspace.getBoundingClientRect();
    pointer = {
      x: (event.clientX - bounds.left) / bounds.width * canvas.width,
      y: (event.clientY - bounds.top) / bounds.height * canvas.height,
    };
  }, { signal, passive: true });
  workspace.addEventListener('pointerleave', () => { pointer = null; }, { signal });
  window.addEventListener('general-setting-changed', (event) => {
    if (event.detail?.name === 'reduceMotion') sync();
  }, { signal });
  toggle.addEventListener('click', () => {
    paused = !paused;
    pointer = null;
    const label = paused ? '播放背景动画' : '暂停背景动画';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    glyph.setAttribute('d', paused ? 'M5 3l8 5-8 5z' : 'M4 3h3v10H4zM9 3h3v10H9z');
    sync();
  }, { signal });
  document.addEventListener('visibilitychange', sync, { signal });
  motion.addEventListener('change', sync, { signal });

  const sizeObserver = new ResizeObserver(resize);
  const themeObserver = new MutationObserver(sync);
  const viewportObserver = scrollRoot ? new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    sync();
  }, { root: scrollRoot }) : null;
  sizeObserver.observe(canvas);
  themeObserver.observe(theme, { attributes: true, attributeFilter: ['data-theme'] });
  viewportObserver?.observe(canvas);
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frameId);
    sizeObserver.disconnect();
    themeObserver.disconnect();
    viewportObserver?.disconnect();
    flow?.dispose();
  }, { once: true });
  selectPreset(preference);
  resize();

  return (show) => {
    if (visible === show) return;
    visible = show;
    pointer = null;
    if (show) resize();
    else sync();
  };
}

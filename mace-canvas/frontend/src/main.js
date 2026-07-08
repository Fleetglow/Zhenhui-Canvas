// Mace Canvas - 主入口 (PixiJS v8)
// 只负责画布渲染：网格、节点图形、连线
// UI 层（工具栏、菜单等）由 HTML/CSS 实现

import * as PIXI from 'pixi.js';
import { NodeManager } from './NodeManager.js';
import { ConnectionManager } from './ConnectionManager.js';
import { icons as svgIcons } from './icons.js';

const GRID_SIZE = 24;
const GRID_DOT_RADIUS = 1;

// ===== 全局状态 =====
const state = {
  app: null,
  nodeManager: null,
  connectionManager: null,
  scale: 1,
  position: { x: 0, y: 0 },
  isPanning: false,
  isSpacePanning: false,
  isBoxSelecting: false,
  didPan: false,
  clearSelectionOnClick: false,
  dragStartPos: null,
  dragStartCanvasPos: null,
  boxSelectStart: null,
  boxSelectEnd: null,
  boxSelectEl: null,
  selectedNodeId: null,
  selectedNodeIds: new Set(),
  // 地图控件状态
  showMinimap: true,
  showGrid: true,
  snapEnabled: false,
  gridSize: 12,
  // 小地图变换缓存（由 updateMinimap 实时更新）
  _mm: null,
};

function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function parseCssPaint(value, fallbackColor = 0x000000, fallbackAlpha = 1) {
  if (!value) return { color: fallbackColor, alpha: fallbackAlpha };
  const color = value.trim();
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    if (hex.length === 3) {
      return {
        color: parseInt(hex.split('').map((c) => c + c).join(''), 16),
        alpha: 1,
      };
    }
    return { color: parseInt(hex.slice(0, 6), 16), alpha: 1 };
  }

  const rgb = color.match(/^rgba?\(([^)]+)\)$/i);
  if (!rgb) return { color: fallbackColor, alpha: fallbackAlpha };
  const [r, g, b, a] = rgb[1].split(',').map((part) => Number(part.trim()));
  return {
    color: (r << 16) + (g << 8) + b,
    alpha: Number.isFinite(a) ? a : 1,
  };
}

function readCanvasColors() {
  const background = parseCssPaint(cssVar('--Background-Canvas', '#F3F5F8'), 0xF3F5F8);
  const grid = parseCssPaint(cssVar('--Background-Grid', 'rgba(0, 9, 50, 0.1)'), 0x000932, 0.1);
  return {
    background,
    grid,
  };
}

function applyBoxSelectTheme() {
  if (!state.boxSelectEl) return;
  state.boxSelectEl.style.border = `1px solid ${cssVar('--Colors-Neutral-Neutral-Alpha-12', 'rgba(0, 5, 9, 0.8901960849761963)')}`;
  state.boxSelectEl.style.background = cssVar('--Colors-Neutral-Neutral-Alpha-3', 'rgba(0, 0, 51, 0.05882352963089943)');
}

function applyStoredTheme() {
  const storedTheme = localStorage.getItem('mace-canvas-theme');
  if (storedTheme === 'dark') {
    document.documentElement.dataset.theme = 'dark';
  } else {
    delete document.documentElement.dataset.theme;
  }
}

const neutralSvgColors = new Set([
  '#1C2024',
  '#1F2533',
  '#000830',
  '#000714',
  '#000509',
  '#00002D',
]);

function normalizeSvgColor(value) {
  return value.trim().toUpperCase();
}

function themeInlineSvg(svgText, tone) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName.toLowerCase() !== 'svg') return '';
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  if (tone === 'neutral') {
    svg.querySelectorAll('[fill], [stroke]').forEach((el) => {
      for (const attr of ['fill', 'stroke']) {
        const value = el.getAttribute(attr);
        if (!value) continue;
        if (neutralSvgColors.has(normalizeSvgColor(value))) {
          el.setAttribute(attr, 'currentColor');
        }
      }
    });
  }

  return svg.outerHTML;
}

function inlineSvgIcons() {
  const icons = Array.from(document.querySelectorAll('[data-icon]'));
  icons.forEach((el) => {
    const name = el.dataset.icon;
    const tone = el.dataset.iconTone || 'neutral';
    const svg = svgIcons[name];
    if (!svg) {
      el.hidden = true;
      return;
    }
    el.innerHTML = themeInlineSvg(svg, tone);
  });
}

// ===== 初始化 PixiJS =====
async function init() {
  applyStoredTheme();
  inlineSvgIcons();
  const container = document.getElementById('canvas-container');

  const canvasColors = readCanvasColors();

  // PixiJS v8: 先构造，再 init
  state.app = new PIXI.Application();
  await state.app.init({
    width: container.clientWidth,
    height: container.clientHeight,
    backgroundColor: canvasColors.background.color,
    antialias: true,
    resolution: window.devicePixelRatio || 1,
    autoDensity: true,
  });
  container.appendChild(state.app.canvas);
  state.app.canvas.style.position = 'absolute';
  state.app.canvas.style.top = '0';
  state.app.canvas.style.left = '0';
  state.app.renderer.events.cursorStyles.default = 'grab';
  state.app.canvas.style.cursor = 'grab';

  // 网格层
  state.grid = new PIXI.Graphics();
  state.app.stage.addChild(state.grid);

  // 主容器（所有画布内容）
  state.world = new PIXI.Container();
  state.app.stage.addChild(state.world);

  // 连线层
  state.connectionLayer = new PIXI.Container();
  state.world.addChild(state.connectionLayer);

  // 节点层
  state.nodeLayer = new PIXI.Container();
  state.world.addChild(state.nodeLayer);

  // 初始化管理器
  state.nodeManager = new NodeManager(state);
  state.connectionManager = new ConnectionManager(state);

  // 绘制网格
  drawGrid();

  // 事件
  bindEvents();

  // 初始变换
  updateTransform();
}

// ===== 绘制网格 =====
function drawGrid() {
  const g = state.grid;
  g.clear();
  if (!state.showGrid) return;
  const { grid } = readCanvasColors();

  const width = state.app.screen.width;
  const height = state.app.screen.height;
  const offsetX = ((state.position.x % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;
  const offsetY = ((state.position.y % GRID_SIZE) + GRID_SIZE) % GRID_SIZE;

  g.setFillStyle({ color: grid.color, alpha: grid.alpha });
  for (let x = offsetX; x <= width; x += GRID_SIZE) {
    for (let y = offsetY; y <= height; y += GRID_SIZE) {
      g.circle(x, y, GRID_DOT_RADIUS);
    }
  }
  g.fill();
}

function applyThemeToCanvas() {
  const colors = readCanvasColors();
  if (state.app?.renderer?.background) {
    state.app.renderer.background.color = colors.background.color;
  }
  if (state.app?.canvas) {
    state.app.canvas.style.backgroundColor = cssVar('--Background-Canvas', '#F3F5F8');
  }
  drawGrid();
  scheduleMinimapRender();
}

function updateThemeButton() {
  const button = document.querySelector('[data-action="toggle-theme"]');
  if (!button) return;
  const isDark = document.documentElement.dataset.theme === 'dark';
  button.setAttribute('aria-pressed', String(isDark));
  button.title = isDark ? '亮色模式' : '暗色模式';
}

function toggleTheme() {
  const nextTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  if (nextTheme === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    localStorage.setItem('mace-canvas-theme', 'dark');
  } else {
    delete document.documentElement.dataset.theme;
    localStorage.setItem('mace-canvas-theme', 'light');
  }
  updateThemeButton();
  state.nodeManager?.refreshTheme();
  applyThemeToCanvas();
}

// ===== 地图控件按钮 =====
function updateMapButtons() {
  const setBtn = (action, on) => {
    const btn = document.querySelector(`[data-action="${action}"]`);
    if (!btn) return;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  };
  setBtn('toggle-map', state.showMinimap);
  setBtn('toggle-grid', state.showGrid);
  setBtn('toggle-snap', state.snapEnabled);
}

function toggleMinimap() {
  state.showMinimap = !state.showMinimap;
  const minimap = document.getElementById('minimap');
  if (minimap) minimap.style.display = state.showMinimap ? '' : 'none';
  if (state.showMinimap) scheduleMinimapRender();
  updateMapButtons();
}

function toggleGrid() {
  state.showGrid = !state.showGrid;
  drawGrid();
  updateMapButtons();
}

function toggleSnap() {
  state.snapEnabled = !state.snapEnabled;
  updateMapButtons();
}

function openShortcuts() {
  const modal = document.getElementById('shortcuts-modal');
  if (modal) modal.classList.add('open');
}

function closeShortcuts() {
  const modal = document.getElementById('shortcuts-modal');
  if (modal) modal.classList.remove('open');
}

function resetViewTo100() {
  state.scale = 1;

  const nodeMap = state.nodeManager?.nodes;
  const nm = state.nodeManager;
  const selectedId = state.selectedNodeId
    || (state.selectedNodeIds?.size ? Array.from(state.selectedNodeIds).at(-1) : null);

  // 优先：当前选中节点；其次：上一次选中过的节点
  let targetId = null;
  if (selectedId && nodeMap?.has?.(selectedId)) {
    targetId = selectedId;
  } else if (nm?.lastSelectedId && nodeMap?.has?.(nm.lastSelectedId)) {
    targetId = nm.lastSelectedId;
  }

  let targetX, targetY;
  if (targetId) {
    const n = nodeMap.get(targetId);
    targetX = n.x + n.w / 2;
    targetY = n.y + n.h / 2;
  } else {
    // 无可用节点：原点居中
    targetX = 0;
    targetY = 0;
  }

  const rect = state.app.canvas.getBoundingClientRect();
  state.position.x = rect.width / 2 - targetX;
  state.position.y = rect.height / 2 - targetY;

  updateTransform();
}

// 聚焦到选中节点（100% 缩放）；无选中则适配所有节点
function focusSelection() {
  const nodeMap = state.nodeManager?.nodes;
  const rect = state.app.canvas.getBoundingClientRect();

  // 收集要聚焦的节点
  let focusNodes = [];
  if (state.selectedNodeIds?.size > 0) {
    for (const id of state.selectedNodeIds) {
      const n = nodeMap?.get(id);
      if (n) focusNodes.push(n);
    }
  } else if (state.selectedNodeId && nodeMap?.has?.(state.selectedNodeId)) {
    focusNodes.push(nodeMap.get(state.selectedNodeId));
  }

  // 没选中节点但有节点：聚焦所有节点
  if (focusNodes.length === 0 && nodeMap && nodeMap.size > 0) {
    focusNodes = Array.from(nodeMap.values());
  }

  // 无任何节点：原点居中，100% 缩放
  if (focusNodes.length === 0) {
    state.scale = 1;
    state.position = { x: rect.width / 2, y: rect.height / 2 };
    updateTransform();
    return;
  }

  // 计算包围盒
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of focusNodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  if (focusNodes.length === 1) {
    // 单个节点：固定 100% 缩放
    state.scale = 1;
  } else {
    // 多个节点：自适应缩放（带 padding），上限 200%，下限 10%
    const padding = 100;
    const w = Math.max(1, maxX - minX);
    const h = Math.max(1, maxY - minY);
    const scaleX = (rect.width - padding * 2) / w;
    const scaleY = (rect.height - padding * 2) / h;
    state.scale = Math.max(0.1, Math.min(scaleX, scaleY, 2));
  }

  state.position.x = rect.width / 2 - cx * state.scale;
  state.position.y = rect.height / 2 - cy * state.scale;
  updateTransform();
}

// ===== 小地图渲染 & 交互 =====
// 用 HTML div 渲染（参考 Infinite-Canvas 实现），性能更好
// 全局概览模式：显示所有节点的包围盒 + 当前视口

let minimapState = null;
let minimapRenderQueued = false;

// 获取节点的画布坐标包围盒
function getNodeRect(node) {
  const x = node.x;
  const y = node.y;
  return { x, y, w: 300, h: 200 };
}

// 获取当前视口在画布坐标系中的包围盒
function getCurrentViewRect() {
  const vpLeft   = -state.position.x / state.scale;
  const vpTop    = -state.position.y / state.scale;
  const vpWidth  = state.app.screen.width  / state.scale;
  const vpHeight = state.app.screen.height / state.scale;
  return { x: vpLeft, y: vpTop, w: vpWidth, h: vpHeight };
}

// 计算所有节点 + 当前视口的包围盒（用于小地图缩放适配）
function calcMinimapBounds() {
  const nodeMap = state.nodeManager?.nodes;
  if (!nodeMap || nodeMap.size === 0) {
    const r = getCurrentViewRect();
    return { x: r.x - 500, y: r.y - 500, w: r.w + 1000, h: r.h + 1000 };
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [id, node] of nodeMap.entries()) {
    const r = getNodeRect(node);
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  // 也把当前视口加进去
  const vr = getCurrentViewRect();
  minX = Math.min(minX, vr.x);
  minY = Math.min(minY, vr.y);
  maxX = Math.max(maxX, vr.x + vr.w);
  maxY = Math.max(maxY, vr.y + vr.h);

  const pad = Math.max(200, (maxX - minX) * 0.08);
  return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pad * 2, h: (maxY - minY) + pad * 2 };
}

function scheduleMinimapRender() {
  if (minimapRenderQueued) return;
  minimapRenderQueued = true;
  requestAnimationFrame(() => {
    minimapRenderQueued = false;
    renderMinimap();
  });
}

state.requestMinimapRender = scheduleMinimapRender;

function renderMinimap() {
  const content = document.getElementById('minimap-content');
  if (!content) return;

  const bounds = calcMinimapBounds();
  const cw = content.clientWidth  || 156;
  const ch = content.clientHeight || 108;
  const scale = Math.min(cw / bounds.w, ch / bounds.h);
  const mapW = bounds.w * scale;
  const mapH = bounds.h * scale;
  const ox = (cw - mapW) / 2;
  const oy = (ch - mapH) / 2;

  minimapState = { bounds, scale, ox, oy, cw, ch };

  const nodeMap = state.nodeManager?.nodes;
  let nodeHtml = '';
  if (nodeMap && nodeMap.size > 0) {
    nodeHtml = Array.from(nodeMap.entries()).map(([id, node]) => {
      const r = getNodeRect(node);
      const left   = ox + (r.x - bounds.x) * scale;
      const top    = oy + (r.y - bounds.y) * scale;
      const width  = Math.max(3, r.w * scale);
      const height = Math.max(3, r.h * scale);
      const isSelected = state.selectedNodeIds?.has?.(id) || state.selectedNodeId === id;
      return `<div class="minimap-node${isSelected ? ' selected' : ''}" style="left:${left}px;top:${top}px;width:${width}px;height:${height}px"></div>`;
    }).join('');
  }

  content.innerHTML = nodeHtml + '<div id="minimap-viewport"></div>';
  updateMinimapViewport();
}

function updateMinimapViewport() {
  const viewport = document.getElementById('minimap-viewport');
  if (!viewport || !minimapState) return;
  const r = getCurrentViewRect();
  const { bounds, scale, ox, oy } = minimapState;
  viewport.style.left   = `${ox + (r.x - bounds.x) * scale}px`;
  viewport.style.top    = `${oy + (r.y - bounds.y) * scale}px`;
  viewport.style.width  = `${Math.max(8, r.w * scale)}px`;
  viewport.style.height = `${Math.max(8, r.h * scale)}px`;
}

// 小地图坐标 → 画布坐标
function minimapToCanvas(mx, my) {
  if (!minimapState) renderMinimap();
  const s = minimapState;
  if (!s) return null;
  return {
    x: (mx - s.ox) / s.scale + s.bounds.x,
    y: (my - s.oy) / s.scale + s.bounds.y,
  };
}

function centerViewportOnWorldPoint(point) {
  const rect = state.app.canvas.getBoundingClientRect();
  state.position.x = rect.width  / 2 - point.x * state.scale;
  state.position.y = rect.height / 2 - point.y * state.scale;
  updateTransform();
}

// ===== 更新变换 =====
function updateTransform() {
  state.world.position.set(state.position.x, state.position.y);
  state.world.scale.set(state.scale);
  state.nodeManager?.updateTransform();
  drawGrid();
  // 更新缩放显示
  document.getElementById('zoom-display').textContent = Math.round(state.scale * 100) + '%';
  // 同步小地图（重绘节点 + 视口框，因为缩放改变了节点和视口的相对比例）
  scheduleMinimapRender();
}

function isTextEditingTarget(target) {
  const tagName = target?.tagName;
  return target?.isContentEditable ||
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT';
}

function getCanvasPointFromEvent(e) {
  const rect = state.app.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  return {
    sx,
    sy,
    wx: (sx - state.position.x) / state.scale,
    wy: (sy - state.position.y) / state.scale,
  };
}

function beginPan(e, clearSelectionOnClick = false) {
  e.preventDefault();
  state.isPanning = true;
  state.didPan = false;
  state.clearSelectionOnClick = clearSelectionOnClick;
  state.dragStartPos = { x: e.clientX, y: e.clientY };
  state.dragStartCanvasPos = { ...state.position };
  state.app.canvas.style.cursor = 'grabbing';
  state.app.canvas.setPointerCapture(e.pointerId);
}

function finishPan(e) {
  const wasPanning = state.isPanning;
  const didPan = state.didPan;
  const clearSelectionOnClick = state.clearSelectionOnClick;
  state.isPanning = false;
  state.didPan = false;
  state.clearSelectionOnClick = false;
  state.dragStartPos = null;
  state.dragStartCanvasPos = null;
  if (!state.isSpacePanning) state.app.canvas.style.cursor = 'grab';
  if (e?.pointerId != null && state.app.canvas.hasPointerCapture?.(e.pointerId)) {
    state.app.canvas.releasePointerCapture(e.pointerId);
  }
  if (wasPanning && clearSelectionOnClick && !didPan) {
    state.nodeManager?.deselectAll();
  }
  return { wasPanning, didPan };
}

function ensureBoxSelectElement() {
  if (state.boxSelectEl) return state.boxSelectEl;
  const el = document.createElement('div');
  el.id = 'box-select-rect';
  el.style.position = 'fixed';
  el.style.zIndex = '9';
  el.style.pointerEvents = 'none';
  el.style.borderRadius = '4px';
  el.style.display = 'none';
  document.body.appendChild(el);
  state.boxSelectEl = el;
  applyBoxSelectTheme();
  return el;
}

function beginBoxSelect(e) {
  e.preventDefault();
  state.isBoxSelecting = true;
  state.didPan = false;
  state.boxSelectStart = getCanvasPointFromEvent(e);
  state.boxSelectEnd = state.boxSelectStart;
  const el = ensureBoxSelectElement();
  applyBoxSelectTheme();
  el.style.display = 'block';
  updateBoxSelectElement();
  state.app.canvas.setPointerCapture(e.pointerId);
}

function updateBoxSelect(e) {
  if (!state.isBoxSelecting) return;
  state.boxSelectEnd = getCanvasPointFromEvent(e);
  const dx = state.boxSelectEnd.sx - state.boxSelectStart.sx;
  const dy = state.boxSelectEnd.sy - state.boxSelectStart.sy;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.didPan = true;
  updateBoxSelectElement();
}

function updateBoxSelectElement() {
  if (!state.boxSelectEl || !state.boxSelectStart || !state.boxSelectEnd) return;
  const rect = state.app.canvas.getBoundingClientRect();
  const left = rect.left + Math.min(state.boxSelectStart.sx, state.boxSelectEnd.sx);
  const top = rect.top + Math.min(state.boxSelectStart.sy, state.boxSelectEnd.sy);
  const width = Math.abs(state.boxSelectEnd.sx - state.boxSelectStart.sx);
  const height = Math.abs(state.boxSelectEnd.sy - state.boxSelectStart.sy);
  state.boxSelectEl.style.left = `${left}px`;
  state.boxSelectEl.style.top = `${top}px`;
  state.boxSelectEl.style.width = `${width}px`;
  state.boxSelectEl.style.height = `${height}px`;
}

function finishBoxSelect(e) {
  if (!state.isBoxSelecting) return false;
  const start = state.boxSelectStart;
  const end = state.boxSelectEnd || start;
  const didSelectBox = state.didPan;

  state.isBoxSelecting = false;
  state.didPan = false;
  state.boxSelectStart = null;
  state.boxSelectEnd = null;
  if (state.boxSelectEl) state.boxSelectEl.style.display = 'none';
  if (e?.pointerId != null && state.app.canvas.hasPointerCapture?.(e.pointerId)) {
    state.app.canvas.releasePointerCapture(e.pointerId);
  }

  if (!didSelectBox || !start || !end) return true;
  const rect = {
    x: Math.min(start.wx, end.wx),
    y: Math.min(start.wy, end.wy),
    w: Math.abs(end.wx - start.wx),
    h: Math.abs(end.wy - start.wy),
  };
  state.nodeManager.selectNodesInRect(rect, true);
  return true;
}

function isCanvasWheelTarget(target) {
  if (!target?.closest) return false;
  if (target.closest('#project-controls, #toolbar, #map-controls, #context-menu')) return false;
  return !!target.closest('.canvas-node, #canvas-container canvas');
}

function isCanvasPointerTarget(target) {
  if (!target?.closest) return false;
  if (target.closest('#project-controls, #toolbar, #map-controls, #context-menu')) return false;
  return !!target.closest('.canvas-node, #canvas-container canvas');
}

function handleCanvasWheel(e) {
  if (!isCanvasWheelTarget(e.target)) return;
  e.preventDefault();
  const zoomSpeed = 0.1;
  const oldScale = state.scale;
  if (e.deltaY < 0) {
    state.scale = Math.min(state.scale * (1 + zoomSpeed), 10);
  } else {
    state.scale = Math.max(state.scale / (1 + zoomSpeed), 0.02);
  }
  const rect = state.app.canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  state.position.x = mx - (mx - state.position.x) * (state.scale / oldScale);
  state.position.y = my - (my - state.position.y) * (state.scale / oldScale);
  updateTransform();
}

function handleDocumentPointerDown(e) {
  if (!isCanvasPointerTarget(e.target)) return;
  if (e.button === 1) {
    beginPan(e);
    e.stopPropagation();
    return;
  }
  if (e.button === 0 && state.isSpacePanning) {
    beginPan(e);
    e.stopPropagation();
  }
}

function handleDocumentPointerMove(e) {
  if (!state.isPanning || !state.dragStartPos) return;
  const dx = e.clientX - state.dragStartPos.x;
  const dy = e.clientY - state.dragStartPos.y;
  if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.didPan = true;
  state.position.x = state.dragStartCanvasPos.x + dx;
  state.position.y = state.dragStartCanvasPos.y + dy;
  updateTransform();
}

function handleDocumentPointerUp(e) {
  if (!state.isPanning) return;
  finishPan(e);
}

// ===== 事件绑定 =====
function bindEvents() {
  const canvas = state.app.canvas;

  // 滚轮缩放
  document.addEventListener('wheel', handleCanvasWheel, { passive: false, capture: true });
  document.addEventListener('pointerdown', handleDocumentPointerDown, { capture: true });
  document.addEventListener('pointermove', handleDocumentPointerMove, { capture: true });
  document.addEventListener('pointerup', handleDocumentPointerUp, { capture: true });
  document.addEventListener('pointercancel', handleDocumentPointerUp, { capture: true });

  // 中键/右键平移（用 pointerdown 判断按键）
  canvas.addEventListener('pointerdown', (e) => {
    if (state.isPanning) return;
    if (e.button === 1) {
      beginPan(e);
      return;
    }

    if (e.button === 0 && state.isSpacePanning) {
      beginPan(e);
      return;
    }

    if (e.button !== 0) return;

    const point = getCanvasPointFromEvent(e);
    const clickedNode = state.nodeManager.getNodeAt(point.wx, point.wy);
    if (clickedNode) return;

    if (e.shiftKey) {
      beginBoxSelect(e);
      return;
    }

    beginPan(e, true);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.isBoxSelecting) {
      updateBoxSelect(e);
      return;
    }

    if (state.isPanning && state.dragStartPos && !state.isSpacePanning) {
      const dx = e.clientX - state.dragStartPos.x;
      const dy = e.clientY - state.dragStartPos.y;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) state.didPan = true;
      state.position.x = state.dragStartCanvasPos.x + dx;
      state.position.y = state.dragStartCanvasPos.y + dy;
      updateTransform();
    }

    // 节点拖拽（DOM 事件，需手动转世界坐标）
    if (state.nodeManager?.dragging) {
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wx = (sx - state.position.x) / state.scale;
      const wy = (sy - state.position.y) / state.scale;
      state.nodeManager.updateDrag(wx, wy);
      updateMinimapViewport();
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (finishBoxSelect(e)) return;

    if (state.nodeManager?.dragging) {
      state.nodeManager.endDrag();
      scheduleMinimapRender();
    }

    const { wasPanning, didPan } = finishPan(e);
    if (wasPanning && !didPan && e.button === 0 && !e.shiftKey) return;
  });

  canvas.addEventListener('pointerupoutside', (e) => {
    if (finishBoxSelect(e)) return;

    if (state.nodeManager?.dragging) {
      state.nodeManager.endDrag();
      scheduleMinimapRender();
    }
    finishPan(e);
  });

  // 右键菜单（阻止浏览器默认，显示自定义菜单）
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const point = getCanvasPointFromEvent(e);
    const clickedNode = state.nodeManager.getNodeAt(point.wx, point.wy);
    if (clickedNode) return;
    showContextMenu(e.clientX, e.clientY);
  });

  // 双击空白处创建节点
  canvas.addEventListener('dblclick', (e) => {
    const point = getCanvasPointFromEvent(e);
    const clickedNode = state.nodeManager.getNodeAt(point.wx, point.wy);
    if (clickedNode) return;
    showContextMenu(e.clientX, e.clientY);
  });

  // 点击其他地方关闭菜单
  document.addEventListener('click', (e) => {
    const menu = document.getElementById('context-menu');
    if (!menu.contains(e.target)) {
      menu.style.display = 'none';
    }
  });

  // 菜单项点击
  document.addEventListener('keydown', (e) => {
    if (isTextEditingTarget(e.target)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      if (state.nodeManager?.selectAllNodes()) {
        e.preventDefault();
        scheduleMinimapRender();
      }
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      state.isSpacePanning = true;
      canvas.style.cursor = 'grab';
      return;
    }
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    if (state.nodeManager?.deleteSelectedNode()) {
      e.preventDefault();
      scheduleMinimapRender();
    }
  });

  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      state.isSpacePanning = false;
      if (!state.isPanning) canvas.style.cursor = 'grab';
    }
  });

  document.querySelectorAll('.menu-item').forEach(item => {
    item.addEventListener('click', () => {
      const type = item.dataset.nodeType;
      const menu = document.getElementById('context-menu');
      const x = parseInt(menu.dataset.x) || 0;
      const y = parseInt(menu.dataset.y) || 0;
      createNodeAt(type, x, y);
      menu.style.display = 'none';
    });
  });

  document.querySelector('[data-action="toggle-theme"]')?.addEventListener('click', toggleTheme);
  updateThemeButton();

  // ===== 地图控件按钮 =====
  document.querySelector('[data-action="toggle-map"]')?.addEventListener('click', toggleMinimap);
  document.querySelector('[data-action="toggle-grid"]')?.addEventListener('click', toggleGrid);
  document.querySelector('[data-action="toggle-snap"]')?.addEventListener('click', toggleSnap);
  document.querySelector('[data-action="shortcuts"]')?.addEventListener('click', openShortcuts);
  document.getElementById('zoom-display')?.addEventListener('click', resetViewTo100);
  updateMapButtons();

  // 快捷键弹窗关闭
  document.querySelector('#shortcuts-modal .shortcuts-close')?.addEventListener('click', closeShortcuts);
  document.querySelector('#shortcuts-modal .shortcuts-overlay')?.addEventListener('click', closeShortcuts);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeShortcuts();
      return;
    }
    if (isTextEditingTarget(e.target)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      focusSelection();
    }
  });

  // 窗口 resize
  window.addEventListener('resize', () => {
    const container = document.getElementById('canvas-container');
    state.app.renderer.resize(container.clientWidth, container.clientHeight);
    drawGrid();
    scheduleMinimapRender();
  });

  // ===== 小地图点击/拖动平移 =====
  const minimapContent = document.getElementById('minimap-content');
  let minimapDragging = false;

  function handleMinimapPointer(e) {
    e.preventDefault();
    e.stopPropagation();
    const rect = minimapContent.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const canvasPos = minimapToCanvas(mx, my);
    if (!canvasPos) return;
    centerViewportOnWorldPoint(canvasPos);
    // 重绘小地图节点（因为视口变了，bounds 可能变了）
    scheduleMinimapRender();
  }

  if (minimapContent) {
    minimapContent.style.cursor = 'crosshair';

    minimapContent.addEventListener('mousedown', (e) => {
      minimapDragging = true;
      handleMinimapPointer(e);
    });

    minimapContent.addEventListener('mousemove', (e) => {
      if (minimapDragging) {
        handleMinimapPointer(e);
      }
    });

    minimapContent.addEventListener('mouseup', () => {
      minimapDragging = false;
    });

    minimapContent.addEventListener('mouseleave', () => {
      minimapDragging = false;
    });
  }
}

// ===== 显示创建菜单 =====
function showContextMenu(x, y) {
  const menu = document.getElementById('context-menu');
  // 保存画布坐标（用于创建节点时转换）
  const rect = state.app.canvas.getBoundingClientRect();
  const sx = x - rect.left;
  const sy = y - rect.top;
  menu.dataset.x = Math.round((sx - state.position.x) / state.scale);
  menu.dataset.y = Math.round((sy - state.position.y) / state.scale);

  menu.style.display = 'block';
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';

  // 防止菜单超出视口
  requestAnimationFrame(() => {
    const r = menu.getBoundingClientRect();
    if (r.right > window.innerWidth) menu.style.left = (x - r.width) + 'px';
    if (r.bottom > window.innerHeight) menu.style.top = (y - r.height) + 'px';
  });
}

// ===== 在指定位置创建节点 =====
function createNodeAt(type, canvasX, canvasY) {
  state.nodeManager.createNode(type, canvasX, canvasY);
  scheduleMinimapRender();
}

// ===== 启动 =====
init().then(() => {
  // 初始化小地图
  setTimeout(() => scheduleMinimapRender(), 100);
}).catch(console.error);

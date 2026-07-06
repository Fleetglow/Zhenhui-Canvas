// Mace Canvas - 主入口 (PixiJS v8)
// 只负责画布渲染：网格、节点图形、连线
// UI 层（工具栏、菜单等）由 HTML/CSS 实现

import * as PIXI from 'pixi.js';
import { NodeManager } from './NodeManager.js';
import { ConnectionManager } from './ConnectionManager.js';

// ===== 全局状态 =====
const state = {
  app: null,
  nodeManager: null,
  connectionManager: null,
  scale: 1,
  position: { x: 0, y: 0 },
  isPanning: false,
  isSpacePanning: false,
  didPan: false,
  dragStartPos: null,
  dragStartCanvasPos: null,
  selectedNodeId: null,
  selectedNodeIds: new Set(),
  // 小地图变换缓存（由 updateMinimap 实时更新）
  _mm: null,
};

// ===== 初始化 PixiJS =====
async function init() {
  const container = document.getElementById('canvas-container');

  // 从 CSS Token 读取画布背景色
  const rootStyle = getComputedStyle(document.documentElement);
  const canvasBg = rootStyle.getPropertyValue('--canvas-bg').trim() || '#F3F5F8';
  const bgHex = canvasBg.startsWith('#') ? canvasBg : '#F3F5F8';

  // PixiJS v8: 先构造，再 init
  state.app = new PIXI.Application();
  await state.app.init({
    width: container.clientWidth,
    height: container.clientHeight,
    backgroundColor: parseInt(bgHex.replace('#', ''), 16),
    antialias: true,
    resolution: window.devicePixelRatio || 1,
    autoDensity: true,
  });
  container.appendChild(state.app.canvas);
  state.app.canvas.style.position = 'absolute';
  state.app.canvas.style.top = '0';
  state.app.canvas.style.left = '0';

  // 主容器（所有画布内容）
  state.world = new PIXI.Container();
  state.app.stage.addChild(state.world);

  // 网格层
  state.grid = new PIXI.Graphics();
  state.world.addChild(state.grid);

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
  const size = 40;
  const color = 0xE8ECF0;  // 淡灰网格线

  const viewW = state.app.screen.width / state.scale;
  const viewH = state.app.screen.height / state.scale;
  const startX = Math.floor(-state.position.x / size) * size;
  const startY = Math.floor(-state.position.y / size) * size;

  g.setStrokeStyle({ width: 1, color, alpha: 0.5 });
  for (let x = startX; x < startX + viewW + size; x += size) {
    g.moveTo(x, startY - size);
    g.lineTo(x, startY + viewH + size);
  }
  for (let y = startY; y < startY + viewH + size; y += size) {
    g.moveTo(startX - size, y);
    g.lineTo(startX + viewW + size, y);
  }
  g.stroke();
}

// ===== 小地图渲染 & 交互 =====
// 用 HTML div 渲染（参考 Infinite-Canvas 实现），性能更好
// 全局概览模式：显示所有节点的包围盒 + 当前视口

let minimapState = null;
let minimapRenderQueued = false;

// 获取节点的画布坐标包围盒
function getNodeRect(node) {
  const x = node.container.position.x;
  const y = node.container.position.y;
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

function beginPan(e) {
  e.preventDefault();
  state.isPanning = true;
  state.didPan = false;
  state.dragStartPos = { x: e.clientX, y: e.clientY };
  state.dragStartCanvasPos = { ...state.position };
  state.app.canvas.style.cursor = 'grabbing';
  state.app.canvas.setPointerCapture(e.pointerId);
}

function finishPan(e) {
  const wasPanning = state.isPanning;
  const didPan = state.didPan;
  state.isPanning = false;
  state.didPan = false;
  state.dragStartPos = null;
  state.dragStartCanvasPos = null;
  if (!state.isSpacePanning) state.app.canvas.style.cursor = '';
  if (e?.pointerId != null && state.app.canvas.hasPointerCapture?.(e.pointerId)) {
    state.app.canvas.releasePointerCapture(e.pointerId);
  }
  return { wasPanning, didPan };
}

// ===== 事件绑定 =====
function bindEvents() {
  const canvas = state.app.canvas;

  // 滚轮缩放
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const zoomSpeed = 0.1;
    const oldScale = state.scale;
    if (e.deltaY < 0) {
      state.scale = Math.min(state.scale * (1 + zoomSpeed), 10);
    } else {
      state.scale = Math.max(state.scale / (1 + zoomSpeed), 0.02);
    }
    // 以鼠标位置为中心缩放
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    state.position.x = mx - (mx - state.position.x) * (state.scale / oldScale);
    state.position.y = my - (my - state.position.y) * (state.scale / oldScale);
    updateTransform();
  }, { passive: false });

  // 中键/右键平移（用 pointerdown 判断按键）
  canvas.addEventListener('pointerdown', (e) => {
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

    beginPan(e);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.isPanning && state.dragStartPos) {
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
    if (state.nodeManager?.dragging) {
      state.nodeManager.endDrag();
      scheduleMinimapRender();
    }

    const { wasPanning, didPan } = finishPan(e);
    if (wasPanning && !didPan && e.button === 0 && !e.shiftKey) {
      state.nodeManager.deselectAll();
    }
  });

  canvas.addEventListener('pointerupoutside', (e) => {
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
      if (!state.isPanning) canvas.style.cursor = '';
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

  // 窗口 resize
  window.addEventListener('resize', () => {
    const container = document.getElementById('canvas-container');
    state.app.renderer.resize(container.clientWidth, container.clientHeight);
    drawGrid();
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

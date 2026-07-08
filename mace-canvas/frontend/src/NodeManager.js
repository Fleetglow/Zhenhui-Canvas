// Mace Canvas - DOM/SVG node manager
// Nodes are rendered as HTML and inline SVG so text/icons stay sharp at any zoom.

import { icons as svgIcons } from './icons.js';

function hexToNum(hex) {
  if (!hex || hex === 'transparent') return 0x000000;
  const h = hex.replace('#', '');
  return parseInt(h.length === 6 ? h : h + h.slice(1), 16);
}

function parseColorToken(value) {
  if (typeof value !== 'string') return { css: '#000000', color: 0x000000, alpha: 1 };
  const css = value.trim();
  const rgba = css.match(/^rgba\(([^)]+)\)$/i);
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1].split(',').map((part) => part.trim());
    return {
      css,
      color: (Number(r) << 16) + (Number(g) << 8) + Number(b),
      alpha: Number(a),
    };
  }
  return { css, color: hexToNum(css), alpha: 1 };
}

function colorToken(value) {
  return parseColorToken(value);
}

function numberToken(value) {
  return parseFloat(value) || 0;
}

function cssVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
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

function themeInlineSvg(svgText, tone = 'neutral') {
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
        if (value && neutralSvgColors.has(normalizeSvgColor(value))) {
          el.setAttribute(attr, 'currentColor');
        }
      }
    });
  }

  return svg.outerHTML;
}

function readThemeColors() {
  return {
    textMain:       colorToken(cssVar('--Text-Main', 'rgba(0, 5, 9, 0.8901960849761963)')),
    textSecond:     colorToken(cssVar('--Text-Second', 'rgba(0, 7, 20, 0.6235294342041016)')),
    textDisable:    colorToken(cssVar('--Text-Disable', 'rgba(0, 8, 48, 0.27450981736183167)')),
    panelSolid:     colorToken(cssVar('--Panel-solid', '#FFFFFF')),
    neutral1:       colorToken(cssVar('--Colors-Neutral-Neutral-1', '#FCFCFD')),
    neutral12:      colorToken(cssVar('--Colors-Neutral-Neutral-12', '#1C2024')),
    neutralAlpha3:  colorToken(cssVar('--Colors-Neutral-Neutral-Alpha-3', 'rgba(0, 0, 51, 0.05882352963089943)')),
    neutralAlpha4:  colorToken(cssVar('--Colors-Neutral-Neutral-Alpha-4', 'rgba(0, 0, 45, 0.09019608050584793)')),
    neutralAlpha10: colorToken(cssVar('--Colors-Neutral-Neutral-Alpha-10', 'rgba(0, 7, 27, 0.49803921580314636)')),
    neutralAlpha12: colorToken(cssVar('--Colors-Neutral-Neutral-Alpha-12', 'rgba(0, 5, 9, 0.8901960849761963)')),
    radius8:        numberToken(cssVar('--Radius-8', '8')),
    radius12:       numberToken(cssVar('--Radius-12', '12')),
    space4:         numberToken(cssVar('--Spacing-4', '4')),
    space8:         numberToken(cssVar('--Spacing-8', '8')),
    space12:        numberToken(cssVar('--Spacing-12', '12')),
    space16:        numberToken(cssVar('--Spacing-16', '16')),
  };
}

const NODE_W = 300;
const NODE_H = 200;

function readTextNodeStyle(theme) {
  return {
    radius: theme.radius12,
    contentPadding: theme.space16,
    toolbarPaddingX: theme.space12,
    toolbarPaddingY: theme.space8,
    toolbarHeight: 48,
    buttonHeight: 32,
    iconSize: 16,
    iconGap: theme.space4,
    actionGap: theme.space8,
  };
}

const NODE_CONFIG = {
  text:      { w: NODE_W, h: NODE_H, label: '文本', icon: 'text' },
  generation: { w: NODE_W, h: NODE_H, label: '生成', icon: 'generate' },
  image:     { w: NODE_W, h: NODE_H, label: '图像', icon: 'preview' },
  text2img:  { w: NODE_W, h: NODE_H, label: '文生图', icon: 'text2img' },
  img2img:   { w: NODE_W, h: NODE_H, label: '图生图', icon: 'img2img' },
  preview:   { w: NODE_W, h: NODE_H, label: '预览', icon: 'preview' },
};

export class NodeManager {
  constructor(state) {
    this.state = state;
    this.theme = readThemeColors();
    this.textNodeStyle = readTextNodeStyle(this.theme);
    this.layer = document.getElementById('node-layer');
    this.nodes = new Map();
    this.nextId = 1;
    this.selectedId = null;
    this.selectedIds = new Set();
    this.lastSelectedId = null;
    this.dragging = null;
    this.updateTransform();
  }

  readThemeColors() {
    return readThemeColors();
  }

  refreshTheme() {
    this.theme = this.readThemeColors();
    this.textNodeStyle = readTextNodeStyle(this.theme);
    this.refreshAllNodeVisuals();
  }

  inlineIcon(name, tone = 'neutral') {
    const svg = svgIcons[name];
    if (!svg) return '';
    return themeInlineSvg(svg, tone);
  }

  updateTransform() {
    if (!this.layer) return;
    this.layer.style.transform = `translate(${this.state.position.x}px, ${this.state.position.y}px) scale(${this.state.scale})`;
  }

  createNode(type, x, y) {
    const id = this.nextId++;
    const cfg = NODE_CONFIG[type] || NODE_CONFIG.text;
    const node = {
      id,
      type,
      x,
      y,
      w: cfg.w,
      h: cfg.h,
      data: { text: '', image: null, status: 'idle' },
      container: null,
    };
    node.container = this.createNodeElement(node);
    this.nodes.set(id, node);
    this.layer?.appendChild(node.container);
    this.selectNode(id);
    this.requestMinimapRender();
    return id;
  }

  createNodeElement(node) {
    const cfg = NODE_CONFIG[node.type] || NODE_CONFIG.text;
    const el = document.createElement('div');
    el.className = `canvas-node canvas-node-${node.type}`;
    el.dataset.nodeId = String(node.id);
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    el.style.width = `${node.w}px`;
    el.style.height = `${node.h}px`;

    el.innerHTML = `
      <div class="canvas-node-label">
        <span class="canvas-node-label-icon">${this.inlineIcon(cfg.icon || 'text')}</span>
        <span>${cfg.label || node.type}</span>
      </div>
      <div class="canvas-node-card">
        <button class="canvas-node-port canvas-node-port-in" type="button" aria-label="输入端口"></button>
        <button class="canvas-node-port canvas-node-port-out" type="button" aria-label="输出端口"></button>
        ${this.renderNodeBody(node)}
      </div>
    `;

    this.bindEvents(el, node.id);
    return el;
  }

  renderNodeBody(node) {
    if (node.type === 'text' || node.type === 'text2img') {
      return `
        <div class="canvas-node-content canvas-text-node-content">
          <div class="canvas-text-placeholder">双击输入文本，单击使用LLM生成</div>
          <div class="canvas-text-toolbar">
            <button class="canvas-text-action canvas-text-template" type="button">
              <span class="canvas-node-icon">${this.inlineIcon('template')}</span>
              <span>模板库</span>
            </button>
            <div class="canvas-text-tools">
              <button class="canvas-icon-action" type="button" aria-label="翻译">${this.inlineIcon('translate')}</button>
              <button class="canvas-icon-action" type="button" aria-label="优化">${this.inlineIcon('optimize')}</button>
            </div>
          </div>
        </div>
      `;
    }

    if (node.type === 'generation' || node.type === 'img2img') {
      return `
        <div class="canvas-node-content canvas-gen-node-content">
          <div class="canvas-upload-zone">
            <span class="canvas-upload-icon">${this.inlineIcon('generate')}</span>
            <span>双击可上传素材，可直接生成</span>
          </div>
          <button class="canvas-generate-button" type="button">
            <span>${this.inlineIcon('generate')}</span>
            <span>生成</span>
          </button>
        </div>
      `;
    }

    if (node.type === 'image') {
      return `
        <div class="canvas-node-content canvas-simple-node-content">
          <span class="canvas-upload-icon">${this.inlineIcon('preview')}</span>
          <span>双击上传图片</span>
        </div>
      `;
    }

    return `
      <div class="canvas-node-content canvas-simple-node-content">
        <span class="canvas-upload-icon">${this.inlineIcon('preview')}</span>
        <span>预览节点（拖入图像）</span>
      </div>
    `;
  }

  refreshAllNodeVisuals() {
    for (const [, node] of this.nodes) {
      const selected = this.selectedIds.has(node.id);
      const fresh = this.createNodeElement(node);
      fresh.classList.toggle('selected', selected);
      node.container.replaceWith(fresh);
      node.container = fresh;
    }
    this.requestMinimapRender();
  }

  selectNode(id, additive = false) {
    if (!this.nodes.has(id)) return;
    if (!additive) this.deselectAll(false);
    this.selectedIds.add(id);
    this.selectedId = id;
    this.state.selectedNodeId = id;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.setSelected(id, true);
    this.requestMinimapRender();
  }

  toggleNodeSelection(id) {
    if (!this.nodes.has(id)) return;
    if (this.selectedIds.has(id)) {
      this.selectedIds.delete(id);
      this.setSelected(id, false);
      this.selectedId = this.selectedIds.size ? Array.from(this.selectedIds).at(-1) : null;
    } else {
      this.selectedIds.add(id);
      this.selectedId = id;
      this.setSelected(id, true);
    }
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.requestMinimapRender();
  }

  selectAllNodes() {
    if (this.nodes.size === 0) return false;
    for (const id of this.nodes.keys()) {
      this.selectedIds.add(id);
      this.setSelected(id, true);
      this.selectedId = id;
    }
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.requestMinimapRender();
    return true;
  }

  selectNodesInRect(rect, additive = true) {
    if (!additive) this.deselectAll(false);
    let changed = false;
    for (const [id, node] of this.nodes) {
      const nodeRect = { x: node.x, y: node.y, w: node.w, h: node.h };
      if (!this.rectsIntersect(rect, nodeRect)) continue;
      this.selectedIds.add(id);
      this.setSelected(id, true);
      this.selectedId = id;
      changed = true;
    }
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    if (changed) this.requestMinimapRender();
    return changed;
  }

  rectsIntersect(a, b) {
    return a.x < b.x + b.w &&
      a.x + a.w > b.x &&
      a.y < b.y + b.h &&
      a.y + a.h > b.y;
  }

  setSelected(id, on) {
    const node = this.nodes.get(id);
    if (!node?.container) return;
    node.container.classList.toggle('selected', on);
    if (on) this.lastSelectedId = id;
  }

  deselectAll(refresh = true) {
    for (const id of this.selectedIds) {
      this.setSelected(id, false);
    }
    this.selectedIds.clear();
    this.selectedId = null;
    this.state.selectedNodeId = null;
    this.state.selectedNodeIds = new Set();
    if (refresh) this.requestMinimapRender();
  }

  deleteSelectedNode() {
    const ids = this.selectedIds.size ? Array.from(this.selectedIds) : (this.selectedId ? [this.selectedId] : []);
    if (!ids.length) return false;
    let deleted = false;
    for (const id of ids) {
      deleted = this.deleteNode(id, false) || deleted;
    }
    this.selectedId = this.selectedIds.size ? Array.from(this.selectedIds).at(-1) : null;
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.requestMinimapRender();
    return deleted;
  }

  deleteNode(id, refresh = true) {
    const node = this.nodes.get(id);
    if (!node) return false;

    this.state.connectionManager?.removeConnectionsForNode(id);
    if (this.dragging?.id === id) this.dragging = null;
    if (this.lastSelectedId === id) this.lastSelectedId = null;
    node.container?.remove();
    this.nodes.delete(id);

    this.selectedIds.delete(id);
    if (this.selectedId === id) this.selectedId = null;
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);

    if (refresh) this.requestMinimapRender();
    return true;
  }

  startDrag(id, nodeX, nodeY, pointerX, pointerY) {
    const node = this.nodes.get(id);
    if (!node) return;
    this.dragging = { id, nodeX, nodeY, pointerX, pointerY };
  }

  updateDrag(pointerX, pointerY) {
    if (!this.dragging) return;
    const { id, nodeX, nodeY, pointerX: px, pointerY: py } = this.dragging;
    const node = this.nodes.get(id);
    if (!node) return;
    let newX = nodeX + (pointerX - px);
    let newY = nodeY + (pointerY - py);
    if (this.state.snapEnabled) {
      const grid = this.state.gridSize || 24;
      newX = Math.round(newX / grid) * grid;
      newY = Math.round(newY / grid) * grid;
    }
    node.x = newX;
    node.y = newY;
    node.container.style.left = `${newX}px`;
    node.container.style.top = `${newY}px`;
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  endDrag() {
    this.requestMinimapRender();
    this.dragging = null;
  }

  requestMinimapRender() {
    if (typeof this.state.requestMinimapRender === 'function') {
      this.state.requestMinimapRender();
    }
  }

  clientToWorld(clientX, clientY) {
    const rect = this.state.app.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.state.position.x) / this.state.scale,
      y: (sy - this.state.position.y) / this.state.scale,
    };
  }

  bindEvents(container, id) {
    container.addEventListener('pointerdown', (e) => {
      if (this.state.isSpacePanning) return;
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.shiftKey) {
        this.toggleNodeSelection(id);
      } else if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) {
        this.selectNode(id);
      }

      const node = this.nodes.get(id);
      const point = this.clientToWorld(e.clientX, e.clientY);
      this.startDrag(id, node.x, node.y, point.x, point.y);
      container.classList.add('dragging');
      container.setPointerCapture?.(e.pointerId);
    });

    container.addEventListener('pointermove', (e) => {
      if (!this.dragging || this.dragging.id !== id) return;
      const point = this.clientToWorld(e.clientX, e.clientY);
      this.updateDrag(point.x, point.y);
    });

    const finish = (e) => {
      if (!this.dragging || this.dragging.id !== id) return;
      this.endDrag();
      container.classList.remove('dragging');
      if (container.hasPointerCapture?.(e.pointerId)) container.releasePointerCapture(e.pointerId);
    };

    container.addEventListener('pointerup', finish);
    container.addEventListener('pointercancel', finish);
    container.addEventListener('pointerenter', () => container.classList.add('hover'));
    container.addEventListener('pointerleave', () => container.classList.remove('hover'));
  }

  getNodeAt(wx, wy) {
    for (const [, node] of this.nodes) {
      if (wx >= node.x && wx <= node.x + node.w &&
          wy >= node.y && wy <= node.y + node.h) return node;
    }
    return null;
  }

  getInputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    return { x: node.x - 8, y: node.y + node.h / 2 };
  }

  getOutputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    return { x: node.x + node.w + 8, y: node.y + node.h / 2 };
  }
}

// Mace Canvas - DOM/SVG node manager
// Nodes are rendered as HTML and inline SVG so text/icons stay sharp at any zoom.

import { icons as svgIcons } from './icons.js';
import { alignGenerationDimension, calculateGenerationDimensions, resolveAutomaticRatio } from './generationRatioResolver.js';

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

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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
    panelDefault:   colorToken(cssVar('--Panel-default', 'rgba(255, 255, 255, 0.8)')),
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

const TEXT_DEFAULTS = {
  platform: 'APIQIK 主站',
  model: 'gpt-5.5',
};

const GENERATION_DEFAULTS = {
  platform: 'APIQIK 主站',
  model: 'gpt-image-2',
  count: 1,
  quality: '自动',
  resolution: '1K',
  ratio: '3:4',
  fitImage: false,
  customRatioWidth: 3,
  customRatioHeight: 4,
  automaticRatioWidth: 3,
  automaticRatioHeight: 4,
  customWidth: 1008,
  customHeight: 1344,
  alignTo16: true,
  elapsed: 0,
  results: [],
  error: '',
};

const GENERATION_SETTING_KEYS = ['platform', 'model', 'count', 'quality', 'resolution', 'ratio', 'fitImage', 'customRatioWidth', 'customRatioHeight', 'automaticRatioWidth', 'automaticRatioHeight', 'customWidth', 'customHeight', 'alignTo16'];

const GENERATION_PLATFORMS = ['APIQIK 主站', '柏拉图AI', 'Pixel API', '65535', 'APIMART', 'Tellme API'];
const GENERATION_MODELS = ['gpt-image-2', 'gpt-image-1', 'kling-omni-image'];
const TEXT_PLATFORMS = GENERATION_PLATFORMS;
const TEXT_MODELS = ['gpt-5.5', 'gpt-5.4', 'deepseek-v3.2'];
const GENERATION_RATIOS = ['自动', '1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21', '3:1', '1:3'];
const GENERATION_SIZE_MAP = {
  '1:1': { '1K': '1024x1024', '2K': '2048x2048', '4K': '4096x4096' },
  '1:3': { '1K': '512x1536', '2K': '688x2048', '4K': '1280x3840' },
  '2:3': { '1K': '1024x1536', '2K': '1360x2048', '4K': '2352x3520' },
  '3:4': { '1K': '1008x1344', '2K': '1536x2048', '4K': '2448x3264' },
  '4:3': { '1K': '1344x1008', '2K': '2048x1536', '4K': '3264x2448' },
  '3:2': { '1K': '1536x1024', '2K': '2048x1360', '4K': '3520x2352' },
  '3:1': { '1K': '1536x512', '2K': '2048x688', '4K': '3840x1280' },
  '9:16': { '1K': '720x1280', '2K': '1152x2048', '4K': '2160x3840' },
  '16:9': { '1K': '1280x720', '2K': '2048x1152', '4K': '3840x2160' },
};
const GENERATION_RESOLUTION_LIMITS = {
  '1K': { longSide: 1536, pixelLimit: 1572864 },
  '2K': { longSide: 2048, pixelLimit: 4194304 },
  '4K': { longSide: 3840, pixelLimit: 8294400 },
};

const PARAM_ICONS = {
  aiEdit: `<svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M27.2733 23.3909L31.5733 25.3336L27.2733 27.2749L25.3333 31.5736L23.392 27.2763L19.0933 25.3336L23.392 23.3923L25.3333 19.0936L27.2733 23.3909ZM29.8867 8.66694L11.0587 27.4936C10.6873 27.8655 10.2462 28.1605 9.76076 28.3618C9.27529 28.5631 8.7549 28.6668 8.22933 28.6669H2L2.00133 22.4376C2.00121 21.377 2.42229 20.3598 3.172 19.6096L22 0.780273L29.8867 8.66694ZM8.10267 3.89361L10.992 5.33361L8.10267 6.77094L6.66667 9.65894L5.22933 6.77094L2.34133 5.33361L5.22933 3.89361L6.66667 1.00827L8.10267 3.89361ZM4.66667 26.0003H8.22933C8.40451 26.0001 8.57792 25.9653 8.73967 25.8981C8.90142 25.8308 9.04833 25.7323 9.172 25.6083L11.448 23.3336L7.33333 19.2189L5.05867 21.4936C4.8086 21.7436 4.66808 22.0827 4.668 22.4363L4.66667 26.0003Z" fill="#00002D" fill-opacity="0.0901961"/></svg>`,
  platform: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="6.5" stroke="currentColor"/><path d="M1.75 8H14.25M8 1.5C9.55 3.25 10.25 5.4 10.25 8C10.25 10.6 9.55 12.75 8 14.5C6.45 12.75 5.75 10.6 5.75 8C5.75 5.4 6.45 3.25 8 1.5Z" stroke="currentColor"/></svg>`,
  model: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 1.5L9.15 5.35L13 6.5L9.15 7.65L8 11.5L6.85 7.65L3 6.5L6.85 5.35L8 1.5ZM12.5 10L13.1 11.9L15 12.5L13.1 13.1L12.5 15L11.9 13.1L10 12.5L11.9 11.9L12.5 10ZM3 9L3.75 11.25L6 12L3.75 12.75L3 15L2.25 12.75L0 12L2.25 11.25L3 9Z" fill="currentColor"/></svg>`,
  play: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 2.75C4 2.21 4.58 1.87 5.05 2.14L13.05 7.39C13.48 7.66 13.48 8.34 13.05 8.61L5.05 13.86C4.58 14.13 4 13.79 4 13.25V2.75Z" fill="currentColor"/></svg>`,

  textInput: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 3H14M2 8H10M2 13H12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  resolution: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="1.5" y="2" width="13" height="9" rx="1.5" stroke="currentColor"/><path d="M5 14H11M8 11V14" stroke="currentColor" stroke-linecap="round"/></svg>`,
  count: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="8" height="8" rx="1" stroke="currentColor"/><rect x="6" y="6" width="8" height="8" rx="1" stroke="currentColor"/></svg>`,
  close: `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="7" cy="7" r="6.5" stroke="currentColor"/><path d="M4.5 4.5L9.5 9.5M9.5 4.5L4.5 9.5" stroke="currentColor" stroke-linecap="round"/></svg>`,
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
    this.resizing = null;
    this.promptResizing = null;
    this.editingTextNodeId = null;
    this.generationTimers = new Map();
    this.openGenerationMenu = null;
    this.openTextMenu = null;
    this.lastTextSettings = { ...TEXT_DEFAULTS };
    this.lastGenerationSettings = this.getGenerationSettings(GENERATION_DEFAULTS);
    this.lastTextPointerDown = { id: null, time: 0 };
    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest('.generation-param-menu, .generation-param-trigger')) this.closeGenerationMenu();
      if (!event.target.closest('.text-node-param-menu, .text-node-param-btn')) this.closeTextMenu();
    }, true);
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
    const svg = PARAM_ICONS[name] || svgIcons[name];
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
    const isGeneration = type === 'generation' || type === 'img2img';
    const node = {
      id,
      type,
      x,
      y,
      w: cfg.w,
      h: cfg.h,
      minW: isGeneration ? 300 : cfg.w,
      minH: isGeneration ? 200 : cfg.h,
      data: {
        text: '', prompt: '', promptHeight: isGeneration ? 151 : 116, image: null, status: 'idle',
        ...(isGeneration ? this.lastGenerationSettings : this.lastTextSettings),
      },
      container: null,
    };
    if (isGeneration) this.ensureGenerationData(node);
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
        <button class="canvas-node-resize-handle" type="button" aria-label="调整节点尺寸"></button>
      </div>
    `;

    this.bindEvents(el, node.id);
    return el;
  }

  renderNodeBody(node) {
    if (node.type === 'text' || node.type === 'text2img') {
      const textEmptyClass = node.data.text?.trim() ? '' : ' is-empty';
      const promptEmptyClass = node.data.prompt?.trim() ? '' : ' is-empty';
      return `
        <div class="canvas-node-content canvas-text-node-content">
          <div class="canvas-text-editor${textEmptyClass}" contenteditable="false" data-placeholder="双击输入文本，单击使用LLM生成">${escapeHtml(node.data.text)}</div>
          <div class="canvas-text-toolbar">
            <button class="canvas-text-action canvas-text-template" type="button" aria-label="模板库" title="模板库">
              <span class="canvas-node-icon">${this.inlineIcon('template')}</span>
            </button>
            <div class="canvas-text-tools">
              <button class="canvas-icon-action" type="button" aria-label="翻译" title="翻译">${this.inlineIcon('translate')}</button>
              <button class="canvas-icon-action" type="button" aria-label="优化" title="优化">${this.inlineIcon('optimize')}</button>
            </div>
          </div>
          <div class="text-node-params-panel">
            <div class="text-node-prompt-box" style="height:${node.data.promptHeight || 116}px">
              <div class="text-node-prompt-editor${promptEmptyClass}" contenteditable="true" data-placeholder="输入给LLM的提示词，运行后会写入上方提示词">${escapeHtml(node.data.prompt)}</div>
              <button class="text-node-prompt-resize" type="button" aria-label="调整文本域高度"></button>
            </div>
            <div class="text-node-params-footer">
              <div class="text-node-param-actions">
                ${this.renderTextParamGroup(node, 'platform', node.data.platform)}
                ${this.renderTextParamGroup(node, 'model', node.data.model)}
              </div>
              <button class="text-node-run-btn primary-bubble-effect" type="button" aria-label="运行"><span>${this.inlineIcon('play')}</span></button>
            </div>
          </div>
        </div>
      `;
    }

    if (node.type === 'generation' || node.type === 'img2img') {
      return this.renderGenerationBody(node);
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

  ensureGenerationData(node) {
    node.data ||= {};
    Object.assign(node.data, { ...GENERATION_DEFAULTS, ...node.data });
    node.data.count = Number(node.data.count) || 1;
    node.data.results = Array.isArray(node.data.results) ? node.data.results : [];
    return node.data;
  }

  getGenerationRatio(node) {
    const data = this.ensureGenerationData(node);
    if (data.ratio === '自动') return data.automaticRatioWidth / data.automaticRatioHeight;
    if (data.ratio === '自定义') {
      const width = Math.max(1, Number(data.customRatioWidth) || 1);
      const height = Math.max(1, Number(data.customRatioHeight) || 1);
      return width / height;
    }
    const [width, height] = String(data.ratio).split(':').map(Number);
    return width > 0 && height > 0 ? width / height : 1;
  }

  ratioPartsFromDimensions(width, height) {
    const target = Math.max(1, Number(width)) / Math.max(1, Number(height));
    let best = { width: 1, height: 1, score: Infinity };
    for (let w = 1; w <= 21; w += 1) {
      for (let h = 1; h <= 21; h += 1) {
        const score = Math.abs(w / h - target) / target + Math.max(w, h) * 0.0008;
        if (score < best.score) best = { width: w, height: h, score };
      }
    }
    return best;
  }

  calculateGenerationSize(node) {
    const data = this.ensureGenerationData(node);
    const resolution = GENERATION_RESOLUTION_LIMITS[data.resolution] ? data.resolution : '1K';
    const fixedRatio = data.ratio === '自动' ? `${data.automaticRatioWidth}:${data.automaticRatioHeight}` : data.ratio;
    const fixedSize = !data.fitImage && GENERATION_SIZE_MAP[fixedRatio]?.[resolution];
    let width;
    let height;
    if (fixedSize) {
      [width, height] = fixedSize.split('x').map(Number);
    } else {
      const ratioParts = data.ratio === '自动'
        ? [data.automaticRatioWidth, data.automaticRatioHeight]
        : data.ratio === '自定义'
          ? [data.customRatioWidth, data.customRatioHeight]
          : String(data.ratio).split(':').map(Number);
      ({ width, height } = calculateGenerationDimensions(
        ratioParts[0],
        ratioParts[1],
        GENERATION_RESOLUTION_LIMITS[resolution].longSide,
        GENERATION_RESOLUTION_LIMITS[resolution].pixelLimit,
        data.alignTo16,
      ));
    }
    data.customWidth = width;
    data.customHeight = height;
    return { width, height };
  }

  fitGenerationRatioToFirstImage(id) {
    const node = this.nodes.get(id);
    const input = node && this.getGenerationInputs(node).find((item) => item.kind === 'image' && item.value);
    if (!node || !input) return Promise.resolve(false);
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => {
        const parts = this.ratioPartsFromDimensions(image.naturalWidth, image.naturalHeight);
        const data = this.ensureGenerationData(node);
        data.fitImage = true;
        data.ratio = '自定义';
        data.customRatioWidth = parts.width;
        data.customRatioHeight = parts.height;
        this.calculateGenerationSize(node);
        this.lastGenerationSettings = this.getGenerationSettings(data);
        this.refreshGenerationNode(node);
        resolve(true);
      };
      image.onerror = () => resolve(false);
      image.src = input.value;
    });
  }

  getGenerationLayout(node) {
    const container = node.container;
    const content = container?.querySelector(".canvas-gen-node-content");
    const children = Array.from(content?.children || []);
    const stage = children.find((child) => child.classList.contains("generation-stage"));
    const inputs = children.find((child) => child.classList.contains("generation-input-list"));
    const runButton = children.find((child) => child.classList.contains("generation-run-btn"));
    if (!container || !content || !stage || !inputs || !runButton) return { horizontalInset: 22, chromeHeight: 114 };

    const style = getComputedStyle(content);
    const px = (value) => parseFloat(value) || 0;
    return {
      horizontalInset: container.offsetWidth - stage.offsetWidth,
      chromeHeight: container.offsetHeight - content.clientHeight
        + px(style.paddingTop) + px(style.paddingBottom)
        + inputs.offsetHeight + runButton.offsetHeight + px(style.rowGap) * 2,
    };
  }

  getGenerationHeight(node, width, ratio, layout) {
    if (node.data.results.length > 1) {
      const tileWidth = (width - 32) / 2;
      const rows = node.data.results.length > 2 ? 2 : 1;
      return Math.max(200, 24 + rows * (tileWidth / ratio) + (rows - 1) * 8);
    }
    return Math.max(200, 24 + (width - 24) / ratio);
  }

  applyGenerationRatio(node) {
    if (!node || (node.type !== 'generation' && node.type !== 'img2img')) return;
    const data = this.ensureGenerationData(node);
    const ratio = this.getGenerationRatio(node);
    const targetWidth = data.results.length > 1 ? 512 : 300;
    node.w = targetWidth;
    node.h = this.getGenerationHeight(node, targetWidth, ratio);
    if (node.container) {
      node.container.style.width = `${node.w}px`;
      node.container.style.height = `${node.h}px`;
    }
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  getGenerationInputs(node) {
    const connections = this.state.connectionManager?.connections || [];
    let textIndex = 0;
    let imageIndex = 0;
    return connections
      .filter((connection) => connection.toNodeId === node.id)
      .map((connection) => this.nodes.get(connection.fromNodeId))
      .filter(Boolean)
      .map((source) => {
        const kind = source.type === 'text' || source.type === 'text2img' ? 'text' : 'image';
        const input = {
          id: source.id,
          kind,
          index: kind === 'text' ? ++textIndex : ++imageIndex,
          value: kind === 'text' ? source.data.text || source.data.prompt || '' : source.data.image || '',
        };
        input.label = `${input.kind === 'text' ? '文本' : '图片'}${input.index}`;
        return input;
      });
  }

  getGenerationPrompt(node) {
    const inputs = this.getGenerationInputs(node);
    return [...inputs.filter((input) => input.kind === 'text').map((input) => input.value), node.data.prompt]
      .filter((value) => String(value || '').trim())
      .join('\n');
  }

  loadGenerationImageDimensions(node) {
    const inputs = this.getGenerationInputs(node).filter((input) => input.kind === 'image' && input.value);
    return Promise.all(inputs.map((input) => new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve({ index: input.index, width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve(null);
      image.src = input.value;
    }))).then((images) => images.filter(Boolean));
  }

  async resolveAutomaticGenerationRatio(node) {
    const data = this.ensureGenerationData(node);
    if (data.ratio !== '自动') return;
    const images = await this.loadGenerationImageDimensions(node);
    const ratio = resolveAutomaticRatio(this.getGenerationPrompt(node), images);
    data.automaticRatioWidth = ratio.width;
    data.automaticRatioHeight = ratio.height;
    this.calculateGenerationSize(node);
  }

  renderTextParamGroup(node, menu, label) {
    const isOpen = this.openTextMenu === `${node.id}:${menu}`;
    const values = menu === 'platform' ? TEXT_PLATFORMS : TEXT_MODELS;
    return `
      <div class="text-node-param-group">
        <button class="text-node-param-btn" type="button" data-text-menu="${menu}" aria-expanded="${isOpen}"><span class="canvas-node-icon">${this.inlineIcon(menu)}</span><span>${escapeHtml(label)}</span></button>
        ${isOpen ? `<div class="text-node-param-menu">${values.map((value) => `<button class="text-node-param-option${node.data[menu] === value ? ' is-selected' : ''}" type="button" data-text-key="${menu}" data-text-value="${escapeHtml(value)}"><span>${escapeHtml(value)}</span><span class="generation-option-dot${node.data[menu] === value ? ' is-visible' : ''}"></span></button>`).join('')}</div>` : ''}
      </div>
    `;
  }

  closeTextMenu() {
    if (!this.openTextMenu) return;
    this.openTextMenu = null;
    this.layer?.querySelectorAll('.text-node-param-menu').forEach((menu) => menu.remove());
  }

  toggleTextMenu(id, menu) {
    this.openTextMenu = this.openTextMenu === `${id}:${menu}` ? null : `${id}:${menu}`;
    const node = this.nodes.get(id);
    if (node) this.refreshNode(node);
  }

  setTextOption(id, key, value) {
    const node = this.nodes.get(id);
    if (!node) return;
    node.data[key] = value;
    this.lastTextSettings[key] = value;
    this.openTextMenu = null;
    this.refreshNode(node);
  }

  getGenerationSettings(data) {
    return Object.fromEntries(GENERATION_SETTING_KEYS.map((key) => [key, data[key]]));
  }

  renderGenerationInputs(node) {
    const inputs = this.getGenerationInputs(node);
    if (!inputs.length) return '<span class="generation-input-empty">连接文本或图片节点作为输入来源</span>';
    return inputs.map((input) => `
      <div class="generation-input-item" data-source-id="${input.id}" title="${escapeHtml(input.label)}">
        <div class="generation-input-preview generation-input-${input.kind}">
          ${input.kind === 'text'
            ? this.inlineIcon('textInput')
            : input.value
              ? `<img src="${escapeHtml(input.value)}" alt="">`
              : this.inlineIcon('preview')}
        </div>
        <span class="generation-input-badge">
          <span class="generation-input-index">${input.index}</span>
          <button class="generation-input-remove" type="button" data-source-id="${input.id}" aria-label="删除${escapeHtml(input.label)}">${this.inlineIcon('close')}</button>
        </span>
        <span class="generation-input-label">${escapeHtml(input.label)}</span>
      </div>
    `).join('');
  }

  renderGenerationMenu(node, menu) {
    const data = this.ensureGenerationData(node);
    const hasImageInput = this.getGenerationInputs(node).some((input) => input.kind === 'image' && input.value);
    const option = (key, value, label = value) => {
      const selected = String(data[key]) === String(value);
      return `
        <button class="generation-param-option${selected ? ' is-selected' : ''}" type="button" data-key="${key}" data-value="${escapeHtml(value)}" title="${escapeHtml(label)}">
          <span class="generation-option-label">${escapeHtml(label)}</span><span class="generation-option-dot${selected ? ' is-visible' : ''}"></span>
        </button>
      `;
    };

    if (menu === 'platform') return GENERATION_PLATFORMS.map((value) => option('platform', value)).join('');
    if (menu === 'model') return GENERATION_MODELS.map((value) => option('model', value)).join('');
    if (menu === 'count') return [1, 2, 4].map((value) => option('count', value, `${value}张`)).join('');
    if (menu !== 'resolution') return '';

    const ratioOption = (value) => {
      const [width, height] = value === '自动' ? [1, 1] : value.split(':').map(Number);
      return `
        <button class="generation-param-option generation-ratio-option${data.ratio === value && !data.fitImage ? ' is-selected' : ''}" type="button" data-key="ratio" data-value="${value}">
          <span class="generation-ratio-icon" style="--ratio-value:${width}/${height}"><span class="generation-ratio-shape"></span></span>
          <span>${value}</span>
        </button>
      `;
    };

    return `
      <div class="generation-menu-section">
        <span class="generation-menu-title">质量</span>
        <div class="generation-menu-segment">${['自动', '低', '中', '高'].map((value) => option('quality', value)).join('')}</div>
      </div>
      <div class="generation-menu-section">
        <span class="generation-menu-title">清晰度</span>
        <div class="generation-menu-segment">${['1K', '2K', '4K'].map((value) => option('resolution', value)).join('')}</div>
      </div>
      <div class="generation-menu-section">
        <span class="generation-menu-title">比例</span>
        <div class="generation-ratio-grid">${GENERATION_RATIOS.map(ratioOption).join('')}</div>
        <div class="generation-ratio-custom-row">
          <button class="generation-fit-image${data.fitImage ? ' is-selected' : ''}" type="button" ${hasImageInput ? '' : 'disabled title="请先连接图片节点"'}>适配图片</button>
          <div class="generation-custom-ratio" aria-label="自定义比例">
            <input class="generation-param-input" type="number" min="1" data-key="customRatioWidth" value="${data.customRatioWidth}">
            <span>:</span>
            <input class="generation-param-input" type="number" min="1" data-key="customRatioHeight" value="${data.customRatioHeight}">
          </div>
        </div>
      </div>
      <div class="generation-custom-size-heading">
        <span>自定义尺寸</span>
        <span class="generation-align-control">16倍数对齐 <button class="generation-param-toggle${data.alignTo16 ? ' is-on' : ''}" type="button" data-key="alignTo16" data-value="${!data.alignTo16}" aria-pressed="${data.alignTo16}"><span></span></button></span>
      </div>
      <div class="generation-custom-size">
        <label><span>W</span><input class="generation-param-input" type="number" min="16" step="${data.alignTo16 ? 16 : 1}" data-key="customWidth" value="${data.customWidth}"></label>
        <label><span>H</span><input class="generation-param-input" type="number" min="16" step="${data.alignTo16 ? 16 : 1}" data-key="customHeight" value="${data.customHeight}"></label>
      </div>
    `;
  }

  renderGenerationParamGroup(node, menu, icon, label) {
    const isOpen = this.openGenerationMenu === `${node.id}:${menu}`;
    return `
      <div class="generation-param-group">
        <button class="generation-param-trigger" type="button" data-menu="${menu}" aria-expanded="${isOpen}">
          <span class="canvas-node-icon">${this.inlineIcon(icon)}</span><span>${escapeHtml(label)}</span>
        </button>
        ${isOpen ? `<div class="generation-param-menu generation-param-menu-${menu}">${this.renderGenerationMenu(node, menu)}</div>` : ''}
      </div>
    `;
  }

  formatGenerationElapsed(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    return minutes ? `${minutes}m ${rest}s` : `${rest}s`;
  }

  renderGenerationTile(result, fallbackStatus, elapsed) {
    const status = result?.status || fallbackStatus;
    const time = this.formatGenerationElapsed(result?.elapsed ?? elapsed);
    const badge = `<span class="generation-time-badge ${status === 'generating' ? 'is-generating' : 'is-complete'}">${time}</span>`;
    if (status === 'generating') {
      return `<div class="generation-result-tile generation-tile-generating">${badge}<span class="generation-spinner"></span><span class="generation-progress-label">图片生成中</span></div>`;
    }
    if (status === 'success') {
      const image = result?.url ? `<img src="${escapeHtml(result.url)}" alt="生成结果">` : '<span class="generation-result-placeholder"></span>';
      return `<div class="generation-result-tile generation-tile-success">${image}${badge}</div>`;
    }
    return `<div class="generation-result-tile generation-tile-error">${badge}<span>${escapeHtml(result?.error || '上游生图接口错误，请重试')}</span></div>`;
  }

  renderGenerationBody(node) {
    const data = this.ensureGenerationData(node);
    const promptEmptyClass = data.prompt?.trim() ? '' : ' is-empty';
    let stage;
    if (data.status === 'idle') {
      stage = `<div class="generation-idle-shell"><div class="generation-idle-inner"><span class="generation-idle-icon">${this.inlineIcon('aiEdit')}</span><span>双击可上传素材，可直接生成</span></div></div>`;
    } else if (data.results.length > 1) {
      const results = Array.from({ length: data.results.length }, (_, index) => data.results[index] || null);
      stage = `<div class="generation-multi-grid">${results.map((result) => this.renderGenerationTile(result, data.status, data.elapsed)).join('')}</div>`;
    } else {
      stage = `<div class="generation-single-state">${this.renderGenerationTile(data.results[0], data.status, data.elapsed)}</div>`;
    }

    return `
      <div class="canvas-node-content canvas-gen-node-content">
        ${stage}
        <div class="generation-node-params-panel">
          <div class="generation-input-list">${this.renderGenerationInputs(node)}</div>
          <div class="generation-prompt-box" style="height:${data.promptHeight || 151}px">
            <div class="generation-prompt-editor${promptEmptyClass}" contenteditable="true" data-placeholder="可直接文字生图，或由上游节点提供">${escapeHtml(data.prompt)}</div>
            <button class="generation-prompt-resize" type="button" aria-label="调整提示词高度"></button>
          </div>
          <div class="generation-params-footer">
            <div class="generation-param-actions">
              ${this.renderGenerationParamGroup(node, 'platform', 'platform', data.platform)}
              ${this.renderGenerationParamGroup(node, 'model', 'model', data.model)}
              ${this.renderGenerationParamGroup(node, 'resolution', 'resolution', `${data.quality}·${data.resolution}·${data.ratio}`)}
              ${this.renderGenerationParamGroup(node, 'count', 'count', `${data.count}张`)}
            </div>
            <div class="generation-param-utilities">
              <button class="generation-param-icon-button" type="button" aria-label="翻译" title="翻译">${this.inlineIcon('translate')}</button>
              <button class="generation-param-icon-button" type="button" aria-label="优化" title="优化">${this.inlineIcon('optimize')}</button>
              <button class="generation-run-btn generation-panel-run primary-bubble-effect" type="button" aria-label="生成"><span>${this.inlineIcon('play')}</span></button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  refreshNode(node) {
    this.refreshGenerationNode(node);
  }

  refreshGenerationNode(node) {
    if (!node?.container) return;
    const selected = this.selectedIds.has(node.id);
    const fresh = this.createNodeElement(node);
    fresh.classList.toggle('selected', selected);
    fresh.classList.toggle('params-open', selected && this.selectedIds.size === 1);
    node.container.replaceWith(fresh);
    node.container = fresh;
    this.updateParamPanels();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  updateGenerationElapsed(node) {
    node.container?.querySelectorAll('.generation-time-badge.is-generating').forEach((element) => {
      element.textContent = this.formatGenerationElapsed(node.data.elapsed);
    });
  }

  clearGenerationTimer(id) {
    const timers = this.generationTimers.get(id);
    if (!timers) return;
    clearInterval(timers.interval);
    clearTimeout(timers.timeout);
    this.generationTimers.delete(id);
  }

  async runGeneration(id) {
    const node = this.nodes.get(id);
    if (!node || (node.type !== 'generation' && node.type !== 'img2img')) return;
    this.clearGenerationTimer(id);
    const data = this.ensureGenerationData(node);
    await this.resolveAutomaticGenerationRatio(node);
    if (!this.nodes.has(id)) return;
    data.status = 'generating';
    this.applyGenerationRatio(node);
    data.elapsed = 0;
    data.results = [];
    data.error = '';
    this.refreshGenerationNode(node);

    const startedAt = performance.now();
    const interval = setInterval(() => {
      data.elapsed = (performance.now() - startedAt) / 1000;
      this.updateGenerationElapsed(node);
    }, 100);
    const timeout = setTimeout(() => {
      clearInterval(interval);
      this.generationTimers.delete(id);
      if (!this.nodes.has(id)) return;
      data.elapsed = (performance.now() - startedAt) / 1000;
      data.status = 'success';
      data.results = Array.from({ length: data.count }, (_, index) => ({
        id: `${id}-${Date.now()}-${index}`,
        index,
        status: 'success',
        elapsed: data.elapsed,
      }));
      this.refreshGenerationNode(node);
    }, 1200);
    this.generationTimers.set(id, { interval, timeout });
  }

  closeGenerationMenu() {
    if (!this.openGenerationMenu) return;
    this.openGenerationMenu = null;
    this.layer?.querySelectorAll('.generation-param-menu').forEach((menu) => menu.remove());
    this.layer?.querySelectorAll('.generation-param-trigger[aria-expanded="true"]').forEach((trigger) => trigger.setAttribute('aria-expanded', 'false'));
  }

  toggleGenerationMenu(id, menu) {
    const key = `${id}:${menu}`;
    if (this.openGenerationMenu === key) {
      this.closeGenerationMenu();
      return;
    }
    this.openGenerationMenu = key;
    const node = this.nodes.get(id);
    if (node) this.refreshGenerationNode(node);
  }

  setGenerationOption(id, key, value) {
    const node = this.nodes.get(id);
    if (!node) return;
    const data = this.ensureGenerationData(node);
    if (['count', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight'].includes(key)) value = Number(value);
    if (value === 'true' || value === 'false') value = value === 'true';
    if (['customWidth', 'customHeight'].includes(key) && data.alignTo16) value = alignGenerationDimension(value);
    data[key] = value;
    if (key === 'alignTo16' && value) {
      data.customWidth = alignGenerationDimension(data.customWidth);
      data.customHeight = alignGenerationDimension(data.customHeight);
    }
    if (key === 'ratio') {
      data.fitImage = false;
      const [width, height] = value === '自动' ? [3, 4] : String(value).split(':').map(Number);
      data.customRatioWidth = width;
      data.customRatioHeight = height;
      if (value === '自动') {
        data.automaticRatioWidth = width;
        data.automaticRatioHeight = height;
      }
    }
    if (key === 'customRatioWidth' || key === 'customRatioHeight') {
      data.fitImage = false;
      if (data.customRatioWidth > 0 && data.customRatioHeight > 0) data.ratio = '自定义';
    }
    if (['ratio', 'resolution', 'customRatioWidth', 'customRatioHeight'].includes(key)) {
      this.calculateGenerationSize(node);
    }
    this.lastGenerationSettings = this.getGenerationSettings(data);
    const keepOpen = this.openGenerationMenu === `${id}:resolution`;
    if (!keepOpen) this.openGenerationMenu = null;
    this.refreshGenerationNode(node);
  }

  refreshAllNodeVisuals() {
    for (const [, node] of this.nodes) {
      const selected = this.selectedIds.has(node.id);
      const fresh = this.createNodeElement(node);
      fresh.classList.toggle('selected', selected);
      node.container.replaceWith(fresh);
      node.container = fresh;
    }
    this.updateParamPanels();
    this.requestMinimapRender();
  }

  selectNode(id, additive = false) {
    if (!this.nodes.has(id)) return;
    if (this.editingTextNodeId && this.editingTextNodeId !== id) this.finishTextEditing();
    if (!additive) this.deselectAll(false);
    this.selectedIds.add(id);
    this.selectedId = id;
    this.state.selectedNodeId = id;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.setSelected(id, true);
    this.updateParamPanels();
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
    this.updateParamPanels();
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
    this.updateParamPanels();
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
    this.updateParamPanels();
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

  updateParamPanels() {
    const activeId = this.selectedIds.size === 1 ? Array.from(this.selectedIds)[0] : null;
    if (this.openGenerationMenu && Number(this.openGenerationMenu.split(':')[0]) !== activeId) this.closeGenerationMenu();
    for (const [, node] of this.nodes) {
      const isTextNode = node.type === 'text' || node.type === 'text2img';
      const isGenerationNode = node.type === 'generation' || node.type === 'img2img';
      const isEditing = this.editingTextNodeId === node.id;
      node.container?.classList.toggle('params-open', Boolean(node.id === activeId && ((isTextNode && !isEditing) || isGenerationNode)));
      if (isGenerationNode) {
        node.container?.querySelectorAll('.generation-input-list').forEach((list) => {
          list.innerHTML = this.renderGenerationInputs(node);
        });
      }
    }
  }

  deselectAll(refresh = true) {
    for (const id of this.selectedIds) {
      this.setSelected(id, false);
    }
    this.selectedIds.clear();
    this.selectedId = null;
    this.state.selectedNodeId = null;
    this.state.selectedNodeIds = new Set();
    this.updateParamPanels();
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
    this.updateParamPanels();
    this.requestMinimapRender();
    return deleted;
  }

  deleteNode(id, refresh = true) {
    const node = this.nodes.get(id);
    if (!node) return false;

    this.clearGenerationTimer(id);
    if (this.openGenerationMenu?.startsWith(`${id}:`)) this.closeGenerationMenu();
    this.state.connectionManager?.removeConnectionsForNode(id);
    if (this.dragging?.id === id) this.dragging = null;
    if (this.lastSelectedId === id) this.lastSelectedId = null;
    node.container?.remove();
    this.nodes.delete(id);

    this.selectedIds.delete(id);
    if (this.selectedId === id) this.selectedId = null;
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.updateParamPanels();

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
      const grid = this.state.gridSize;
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

  startResize(id, nodeW, nodeH, pointerX, pointerY) {
    const node = this.nodes.get(id);
    if (!node) return;
    const isGeneration = (node.type === "generation" || node.type === "img2img") && ['generating', 'success'].includes(node.data.status);
    const ratio = isGeneration ? this.getGenerationRatio(node) : null;
    const layout = isGeneration ? this.getGenerationLayout(node) : null;
    this.resizing = { id, nodeW, nodeH, pointerX, pointerY, ratio, ...(layout || {}) };
  }

  updateResize(pointerX, pointerY) {
    if (!this.resizing) return;
    const { id, nodeW, nodeH, pointerX: px, pointerY: py } = this.resizing;
    const node = this.nodes.get(id);
    if (!node) return;
    let newW;
    let newH;
    if (this.resizing.ratio) {
      const ratio = this.resizing.ratio;
      newW = Math.max(node.minW || 300, nodeW + (pointerX - px));
      newH = this.getGenerationHeight(node, newW, ratio, this.resizing);
    } else {
      newW = Math.max(node.minW || NODE_W, nodeW + (pointerX - px));
      newH = Math.max(node.minH || NODE_H, nodeH + (pointerY - py));
    }
    node.w = newW;
    node.h = newH;
    node.container.style.width = `${newW}px`;
    node.container.style.height = `${newH}px`;
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  endResize() {
    this.requestMinimapRender();
    this.resizing = null;
  }

  startPromptResize(id, promptBox, pointerY) {
    const node = this.nodes.get(id);
    if (!node || !promptBox) return;
    this.promptResizing = {
      id,
      promptBox,
      startY: pointerY,
      startHeight: node.data.promptHeight || promptBox.offsetHeight,
    };
  }

  updatePromptResize(pointerY) {
    if (!this.promptResizing) return;
    const { id, promptBox, startY, startHeight } = this.promptResizing;
    const node = this.nodes.get(id);
    if (!node) return;
    const nextHeight = Math.max(80, startHeight + (pointerY - startY) / this.state.scale);
    node.data.promptHeight = nextHeight;
    promptBox.style.height = `${nextHeight}px`;
  }

  endPromptResize() {
    this.promptResizing = null;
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

  startTextEditing(id) {
    const node = this.nodes.get(id);
    if (!node || (node.type !== 'text' && node.type !== 'text2img')) return;
    if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) this.selectNode(id);
    if (this.editingTextNodeId && this.editingTextNodeId !== id) this.finishTextEditing();
    this.editingTextNodeId = id;
    node.container.classList.add('text-editing');
    this.updateParamPanels();
    const editor = node.container.querySelector('.canvas-text-editor');
    if (!editor) return;
    editor.contentEditable = 'true';
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  finishTextEditing() {
    if (!this.editingTextNodeId) return;
    const node = this.nodes.get(this.editingTextNodeId);
    if (node?.container) {
      const editor = node.container.querySelector('.canvas-text-editor');
      if (editor) {
        node.data.text = editor.textContent;
        editor.contentEditable = 'false';
        editor.classList.toggle('is-empty', !editor.textContent.trim());
      }
      node.container.classList.remove('text-editing');
    }
    this.editingTextNodeId = null;
    this.updateParamPanels();
  }

  getNodeText(id) {
    return this.nodes.get(Number(id))?.data.text ?? '';
  }

  setNodeText(id, value) {
    const node = this.nodes.get(Number(id));
    if (!node?.container) return false;
    const text = String(value ?? '');
    node.data.text = text;
    const editor = node.container.querySelector('.canvas-text-editor');
    if (editor) {
      editor.textContent = text;
      editor.classList.toggle('is-empty', !text.trim());
    }
    return true;
  }

  getNodePrompt(id) {
    return this.nodes.get(Number(id))?.data.prompt ?? '';
  }

  setNodePrompt(id, value) {
    const node = this.nodes.get(Number(id));
    if (!node?.container) return false;
    const prompt = String(value ?? '');
    node.data.prompt = prompt;
    const editor = node.container.querySelector('.text-node-prompt-editor, .generation-prompt-editor');
    if (editor) {
      editor.textContent = prompt;
      editor.classList.toggle('is-empty', !prompt.trim());
    }
    return true;
  }

  bindEvents(container, id) {
    const resizeHandle = container.querySelector('.canvas-node-resize-handle');
    const textEditor = container.querySelector('.canvas-text-editor');
    const paramsPanel = container.querySelector('.text-node-params-panel');
    const promptEditor = container.querySelector('.text-node-prompt-editor');
    const promptBox = container.querySelector('.text-node-prompt-box');
    const promptResize = container.querySelector('.text-node-prompt-resize');
    const generationPanel = container.querySelector('.generation-node-params-panel');
    const generationPromptEditor = container.querySelector('.generation-prompt-editor');
    const generationPromptBox = container.querySelector('.generation-prompt-box');
    const generationPromptResize = container.querySelector('.generation-prompt-resize');
    const inputPort = container.querySelector('.canvas-node-port-in');
    const outputPort = container.querySelector('.canvas-node-port-out');

    outputPort?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.startDrawConnection(id);
    });

    inputPort?.addEventListener('pointerup', (e) => {
      const connectionManager = this.state.connectionManager;
      if (!connectionManager?.drawingConnection) return;
      e.preventDefault();
      e.stopPropagation();
      connectionManager.finishDrawConnection(id);
    });

    textEditor?.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.startTextEditing(id);
    });

    textEditor?.addEventListener('input', () => {
      const node = this.nodes.get(id);
      if (node) node.data.text = textEditor.textContent;
      textEditor.classList.toggle('is-empty', !textEditor.textContent.trim());
    });

    promptEditor?.addEventListener('input', () => {
      const node = this.nodes.get(id);
      if (node) node.data.prompt = promptEditor.textContent;
      promptEditor.classList.toggle('is-empty', !promptEditor.textContent.trim());
    });

    generationPromptEditor?.addEventListener('input', () => {
      const node = this.nodes.get(id);
      if (node) node.data.prompt = generationPromptEditor.textContent;
      generationPromptEditor.classList.toggle('is-empty', !generationPromptEditor.textContent.trim());
    });

    paramsPanel?.addEventListener('pointerdown', (e) => e.stopPropagation());
    generationPanel?.addEventListener('pointerdown', (e) => e.stopPropagation());
    generationPanel?.addEventListener('click', (event) => {
      const button = event.target.closest('.generation-input-remove');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      this.state.connectionManager?.removeConnection(Number(button.dataset.sourceId), id);
    });

    promptResize?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const node = this.nodes.get(id);
      if (!node || !promptBox) return;
      this.startPromptResize(id, promptBox, e.clientY);
      promptResize.setPointerCapture?.(e.pointerId);
      const move = (ev) => {
        this.updatePromptResize(ev.clientY);
      };
      const done = (ev) => {
        this.endPromptResize();
        promptResize.removeEventListener('pointermove', move);
        promptResize.removeEventListener('pointerup', done);
        promptResize.removeEventListener('pointercancel', done);
        if (promptResize.hasPointerCapture?.(ev.pointerId)) promptResize.releasePointerCapture(ev.pointerId);
      };
      promptResize.addEventListener('pointermove', move);
      promptResize.addEventListener('pointerup', done);
      promptResize.addEventListener('pointercancel', done);
    });

    generationPromptResize?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const node = this.nodes.get(id);
      if (!node || !generationPromptBox) return;
      this.startPromptResize(id, generationPromptBox, e.clientY);
      generationPromptResize.setPointerCapture?.(e.pointerId);
      const move = (event) => this.updatePromptResize(event.clientY);
      const done = (event) => {
        this.endPromptResize();
        generationPromptResize.removeEventListener('pointermove', move);
        generationPromptResize.removeEventListener('pointerup', done);
        generationPromptResize.removeEventListener('pointercancel', done);
        if (generationPromptResize.hasPointerCapture?.(event.pointerId)) generationPromptResize.releasePointerCapture(event.pointerId);
      };
      generationPromptResize.addEventListener('pointermove', move);
      generationPromptResize.addEventListener('pointerup', done);
      generationPromptResize.addEventListener('pointercancel', done);
    });

    container.querySelectorAll('.text-node-param-btn').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.toggleTextMenu(id, button.dataset.textMenu);
      });
    });

    container.querySelectorAll('.text-node-param-option').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.setTextOption(id, button.dataset.textKey, button.dataset.textValue);
      });
    });

    container.querySelectorAll('.generation-run-btn').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.runGeneration(id);
      });
    });

    container.querySelectorAll('.generation-param-trigger').forEach((button) => {
      button.addEventListener('pointerdown', (event) => event.stopPropagation());
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.toggleGenerationMenu(id, button.dataset.menu);
      });
    });

    container.querySelectorAll('.generation-param-option, .generation-param-toggle').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.setGenerationOption(id, button.dataset.key, button.dataset.value);
      });
    });

    container.querySelectorAll('.generation-param-input').forEach((input) => {
      input.addEventListener('change', (event) => {
        event.stopPropagation();
        this.setGenerationOption(id, input.dataset.key, input.value);
      });
    });

    container.querySelector('.generation-fit-image')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.fitGenerationRatioToFirstImage(id);
    });

    resizeHandle?.addEventListener('pointerdown', (e) => {
      if (this.state.isSpacePanning) return;
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) {
        this.selectNode(id);
      }

      const node = this.nodes.get(id);
      const point = this.clientToWorld(e.clientX, e.clientY);
      this.startResize(id, node.w, node.h, point.x, point.y);
      container.classList.add('resizing');
      resizeHandle.setPointerCapture?.(e.pointerId);
    });

    resizeHandle?.addEventListener('pointermove', (e) => {
      if (!this.resizing || this.resizing.id !== id) return;
      const point = this.clientToWorld(e.clientX, e.clientY);
      this.updateResize(point.x, point.y);
    });

    const finishResize = (e) => {
      if (!this.resizing || this.resizing.id !== id) return;
      this.endResize();
      container.classList.remove('resizing');
      if (resizeHandle.hasPointerCapture?.(e.pointerId)) resizeHandle.releasePointerCapture(e.pointerId);
    };

    resizeHandle?.addEventListener('pointerup', finishResize);
    resizeHandle?.addEventListener('pointercancel', finishResize);

    container.addEventListener('pointerdown', (e) => {
      if (this.state.isSpacePanning) return;
      if (e.button !== 0) return;
      if (e.target.closest('.canvas-text-template, .generation-node-params-panel, .generation-run-btn')) {
        e.stopPropagation();
        return;
      }
      const isTextEditorTarget = Boolean(e.target.closest('.canvas-text-editor'));
      if (isTextEditorTarget && !container.classList.contains('text-editing')) {
        const now = performance.now();
        const isDoubleClick = this.lastTextPointerDown.id === id && now - this.lastTextPointerDown.time <= 360;
        this.lastTextPointerDown = { id, time: now };
        if (isDoubleClick) {
          e.preventDefault();
          e.stopPropagation();
          this.startTextEditing(id);
          return;
        }
      }
      if (container.classList.contains('text-editing') && isTextEditorTarget) {
        e.stopPropagation();
        return;
      }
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

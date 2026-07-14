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

const PARAM_ICONS = {
  platform: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.20443 6.84028C4.60149 6.83402 4.90959 7.00855 5.14096 7.1938C5.35155 7.36242 5.56751 7.60143 5.71517 7.74946L6.7806 8.81392L7.43978 9.48188C7.65394 9.69629 7.85804 9.89905 8.03939 10.0786C8.21439 10.2518 8.37491 10.4094 8.50228 10.5366L8.76791 10.811L8.76889 10.812C9.01198 11.09 9.18248 11.4475 9.15658 11.8588C9.13097 12.2635 8.92002 12.6292 8.58627 12.9438L8.58724 12.9448C8.44281 13.0898 8.22928 13.3351 7.79037 13.6909C6.92222 14.3937 4.86332 15.0795 3.03549 13.6713L1.68685 15.02C1.49162 15.215 1.17503 15.215 0.979823 15.02C0.784679 14.8247 0.784762 14.5082 0.979823 14.3129L2.33041 12.9624C1.72061 12.162 1.29555 11.0389 1.64486 9.56587C1.78976 8.93999 2.18401 8.28357 2.69467 7.7729C2.86985 7.59772 3.08607 7.36202 3.30013 7.19185C3.52518 7.01297 3.81887 6.84412 4.19174 6.84028H4.20443ZM4.20443 7.84028C4.14483 7.84034 4.06409 7.86308 3.92318 7.97505C3.76846 8.09803 3.62581 8.25582 3.4017 8.47993C2.99606 8.88559 2.71294 9.38306 2.61849 9.79341L2.61752 9.79634C2.30765 11.1031 2.77575 12.0114 3.36361 12.6381C4.7989 13.9951 6.49334 13.4535 7.16049 12.9135L7.41049 12.7016C7.62573 12.5091 7.74763 12.3709 7.87826 12.2397L7.8851 12.2319L7.89291 12.226C8.10848 12.0259 8.15327 11.8783 8.15853 11.7963C8.16366 11.7154 8.13538 11.6067 8.01596 11.4702C7.95547 11.402 7.70859 11.1571 7.33627 10.7885C6.97456 10.4305 6.51733 9.97665 6.06869 9.51606L5.014 8.46333C4.79715 8.24687 4.6731 8.0999 4.51596 7.97407C4.37931 7.86469 4.29275 7.83839 4.21713 7.84028H4.20443ZM14.3128 0.979931C14.508 0.784599 14.8245 0.784769 15.0199 0.979931C15.2151 1.17505 15.2158 1.49161 15.0208 1.68696L13.6693 3.03853C14.2802 3.84035 14.7106 4.97119 14.3626 6.44478L14.3636 6.44575C14.2187 7.07214 13.8242 7.73048 13.3128 8.24263C13.1379 8.41753 12.9206 8.65342 12.7064 8.82368C12.4812 9.00265 12.1872 9.17076 11.8138 9.17427L11.8148 9.17524C11.8116 9.17532 11.8082 9.17421 11.805 9.17427L11.8021 9.17524C11.4241 9.18154 11.136 9.0414 10.9056 8.86177C10.8375 8.80869 10.7695 8.74556 10.7025 8.6811L10.0169 9.35103C9.81931 9.54351 9.50267 9.53968 9.3099 9.34224C9.11711 9.14468 9.12124 8.82809 9.31869 8.6352L9.9974 7.97114L9.22592 7.19966C8.81161 6.77377 8.38783 6.3541 8.03842 6.00825L7.36264 6.68892C7.16804 6.88464 6.85146 6.88624 6.6556 6.69185C6.45977 6.49715 6.45896 6.17967 6.65365 5.98384L7.33334 5.29927C7.29255 5.25724 7.25726 5.2255 7.23568 5.20063C6.99313 4.92293 6.82324 4.56523 6.84896 4.15474C6.8748 3.74407 7.08995 3.37207 7.43197 3.05415C7.57547 2.90895 7.78937 2.66733 8.21615 2.32173C9.08137 1.62001 11.135 0.920103 12.9642 2.32856L14.3128 0.979931ZM12.637 3.36372C11.2028 2.00658 9.51485 2.55567 8.84603 3.0981C8.45975 3.41088 8.30255 3.59761 8.12631 3.77388L8.11947 3.78071L8.11264 3.78657C7.89668 3.98731 7.85119 4.13524 7.84603 4.21724C7.84224 4.2779 7.85818 4.35385 7.91635 4.44575L7.98959 4.54341L7.99154 4.54536C8.02807 4.58744 8.16153 4.71996 8.38998 4.9477C8.77461 5.32836 9.36362 5.90739 9.93783 6.49751L11.056 7.61567L11.4271 7.97407L11.4173 7.98286C11.4513 8.01492 11.4847 8.04454 11.5208 8.0727C11.6231 8.15243 11.6948 8.1776 11.7894 8.17524H11.8021C11.8616 8.17522 11.943 8.15285 12.0843 8.04048C12.2391 7.91742 12.3811 7.75931 12.6048 7.5356C13.0105 7.12927 13.2939 6.63183 13.389 6.22114V6.21821C13.6987 4.91123 13.2255 3.99129 12.637 3.36372Z" fill="currentColor"/></svg>`,
  model: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M8 0.832031C8.27216 0.832096 8.53672 0.927675 8.74609 1.10156C8.95508 1.27541 9.09749 1.51695 9.14746 1.78418L9.84766 5.48828C9.87886 5.65264 9.95885 5.80553 10.0771 5.92383C10.1956 6.04205 10.3473 6.12226 10.5117 6.15332L14.2168 6.85352C14.4843 6.90356 14.7255 7.04552 14.8994 7.25488C15.0731 7.4642 15.1689 7.72797 15.1689 8C15.1689 8.27216 15.0733 8.53672 14.8994 8.74609C14.7255 8.95534 14.4833 9.09746 14.2158 9.14746L14.2148 9.14648L10.5117 9.84766C10.3471 9.87877 10.1956 9.95868 10.0771 10.0771C9.95868 10.1956 9.87877 10.3471 9.84766 10.5117L9.14648 14.2148L9.14746 14.2158C9.09746 14.4833 8.95534 14.7255 8.74609 14.8994C8.53672 15.0733 8.27216 15.1689 8 15.1689C7.72797 15.1689 7.4642 15.0731 7.25488 14.8994C7.0457 14.7257 6.90367 14.484 6.85352 14.2168L6.15332 10.5117C6.12226 10.3473 6.04205 10.1956 5.92383 10.0771C5.80553 9.95885 5.65361 9.87886 5.48926 9.84766L1.78418 9.14648C1.51702 9.09648 1.27537 8.95503 1.10156 8.74609C0.927675 8.53672 0.832096 8.27216 0.832031 8C0.8321 7.72786 0.927694 7.46425 1.10156 7.25488C1.27522 7.04587 1.51616 6.9037 1.7832 6.85352L5.48828 6.15332C5.6527 6.12214 5.80549 6.04217 5.92383 5.92383C6.04217 5.80549 6.12214 5.65368 6.15332 5.48926L6.85352 1.7832C6.9037 1.51616 7.04587 1.27522 7.25488 1.10156C7.46425 0.927694 7.72786 0.8321 8 0.832031ZM8 1.83203C7.96124 1.8321 7.92339 1.84536 7.89355 1.87012C7.86374 1.89488 7.84412 1.9297 7.83691 1.96777L7.83594 1.96875L7.13574 5.6748C7.06724 6.03681 6.89139 6.37033 6.63086 6.63086C6.37033 6.89139 6.03681 7.06724 5.6748 7.13574L1.96875 7.83594L1.96777 7.83691C1.9297 7.84412 1.89488 7.86374 1.87012 7.89355C1.84536 7.92339 1.8321 7.96124 1.83203 8C1.83209 8.03863 1.84552 8.07666 1.87012 8.10645C1.89488 8.13612 1.9298 8.15689 1.96777 8.16406L5.6748 8.86523C6.03675 8.93376 6.37037 9.10963 6.63086 9.37012C6.89126 9.6307 7.06736 9.96417 7.13574 10.3262L7.83594 14.0312L7.83691 14.0322C7.84408 14.0702 7.86386 14.1051 7.89355 14.1299C7.92335 14.1545 7.96134 14.1689 8 14.1689C8.03876 14.1689 8.07661 14.1546 8.10645 14.1299C8.1363 14.1051 8.15689 14.0704 8.16406 14.0322L8.86523 10.3262C8.93366 9.96396 9.10947 9.63077 9.37012 9.37012C9.63077 9.10947 9.96396 8.93366 10.3262 8.86523L14.0312 8.16406C14.0694 8.15689 14.1051 8.1363 14.1299 8.10645C14.1546 8.07661 14.1689 8.03876 14.1689 8C14.1689 7.96134 14.1545 7.92335 14.1299 7.89355C14.1051 7.86386 14.0702 7.84408 14.0322 7.83691L14.0312 7.83594L10.3262 7.13574C9.96417 7.06736 9.6307 6.89126 9.37012 6.63086C9.10963 6.37037 8.93376 6.03675 8.86523 5.6748L8.16406 1.96875C8.15689 1.93077 8.13612 1.89488 8.10645 1.87012C8.07666 1.84552 8.03863 1.83209 8 1.83203Z" fill="currentColor"/><path fill-rule="evenodd" clip-rule="evenodd" d="M2.66602 11.5C3.67843 11.5 4.49982 12.3206 4.5 13.333C4.5 14.3455 3.67854 15.167 2.66602 15.167C1.6538 15.1666 0.833008 14.3453 0.833008 13.333C0.833184 12.3209 1.65391 11.5004 2.66602 11.5ZM2.66602 12.5C2.20619 12.5004 1.83318 12.8731 1.83301 13.333C1.83301 13.793 2.20608 14.1666 2.66602 14.167C3.12625 14.167 3.5 13.7932 3.5 13.333C3.49982 12.8729 3.12614 12.5 2.66602 12.5Z" fill="currentColor"/><path d="M13.333 0.833008C13.609 0.833008 13.8328 1.05702 13.833 1.33301V2.16699H14.667C14.943 2.16717 15.167 2.39096 15.167 2.66699C15.1668 2.94287 14.9429 3.16682 14.667 3.16699H13.833V4C13.8328 4.27599 13.609 4.5 13.333 4.5C13.0571 4.49982 12.8332 4.27588 12.833 4V3.16699H12C11.724 3.16699 11.5002 2.94298 11.5 2.66699C11.5 2.39085 11.7239 2.16699 12 2.16699H12.833V1.33301C12.8332 1.05713 13.0571 0.833189 13.333 0.833008Z" fill="currentColor"/></svg>`,
  play: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9.29334 4.22471C10.382 4.84317 11.2375 5.32917 11.8469 5.77436C12.4605 6.22261 12.9144 6.69113 13.0769 7.3088C13.1961 7.7618 13.1961 8.23827 13.0769 8.69127C12.9144 9.30893 12.4605 9.77747 11.8469 10.2257C11.2375 10.6709 10.382 11.1569 9.29341 11.7753C8.24181 12.3728 7.35501 12.8766 6.68181 13.1629C6.00321 13.4516 5.38453 13.5979 4.78325 13.4275C4.34135 13.3023 3.93928 13.0646 3.61538 12.7378C3.1758 12.2943 2.99935 11.6813 2.91587 10.9436C2.83299 10.2113 2.833 9.25267 2.83301 8.03347V7.96667C2.833 6.7474 2.83299 5.78877 2.91587 5.05647C2.99935 4.31877 3.1758 3.70578 3.61538 3.26227C3.93928 2.93549 4.34135 2.69781 4.78325 2.5726C5.38453 2.40221 6.00321 2.5485 6.68181 2.83714C7.35501 3.12348 8.24181 3.62727 9.29334 4.22471Z" fill="currentColor"/></svg>`,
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
    this.lastTextPointerDown = { id: null, time: 0 };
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
    const node = {
      id,
      type,
      x,
      y,
      w: cfg.w,
      h: cfg.h,
      minW: cfg.w,
      minH: cfg.h,
      data: { text: '', prompt: '', promptHeight: 116, image: null, status: 'idle' },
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
                <button class="text-node-param-btn" type="button"><span class="canvas-node-icon">${this.inlineIcon('platform')}</span><span>平台名称</span></button>
                <button class="text-node-param-btn" type="button"><span class="canvas-node-icon">${this.inlineIcon('model')}</span><span>gpt-5.5</span></button>
              </div>
              <button class="text-node-run-btn primary-bubble-effect" type="button" aria-label="运行"><span>${this.inlineIcon('play')}</span></button>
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
    for (const [, node] of this.nodes) {
      const isTextNode = node.type === 'text' || node.type === 'text2img';
      const isEditing = this.editingTextNodeId === node.id;
      node.container?.classList.toggle('params-open', Boolean(isTextNode && node.id === activeId && !isEditing));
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
    this.resizing = { id, nodeW, nodeH, pointerX, pointerY };
  }

  updateResize(pointerX, pointerY) {
    if (!this.resizing) return;
    const { id, nodeW, nodeH, pointerX: px, pointerY: py } = this.resizing;
    const node = this.nodes.get(id);
    if (!node) return;
    const newW = Math.max(node.minW || NODE_W, nodeW + (pointerX - px));
    const newH = Math.max(node.minH || NODE_H, nodeH + (pointerY - py));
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
    const editor = node.container.querySelector('.text-node-prompt-editor');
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

    paramsPanel?.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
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
      if (e.target.closest('.canvas-text-template')) {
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

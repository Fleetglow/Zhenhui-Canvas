import { isGenerationNode, COLLECTION_COLORS } from './constants.js';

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

// [P1-4.4b] inlineIcon 结果缓存：图标 SVG 静态，按 svgText::tone::theme 复用，避免高频
// createNodeElement / refreshNode 每次都新建 DOMParser 并 parseFromString。
// [审查修正] 缓存 key 加主题指纹：tone='neutral' 时用 currentColor（依赖 CSS 变量），
// 切换主题后必须失效缓存。用 --Text-Main 作为主题指纹（亮暗主题下该变量值不同）。
const inlineIconCache = new Map();

export function themeInlineSvg(svgText, tone = 'neutral') {
  const themeFingerprint = tone === 'neutral'
    ? cssVar('--Text-Main', 'light')
    : 'static';
  const cacheKey = svgText + '::' + tone + '::' + themeFingerprint;
  const cached = inlineIconCache.get(cacheKey);
  if (cached !== undefined) return cached;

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

  const result = svg.outerHTML;
  inlineIconCache.set(cacheKey, result);
  return result;
}

export class NodeRenderer {
  constructor(nodeManager) {
    this.nm = nodeManager;
  }

  createNodeElement(node) {
    const el = document.createElement('div');
    this.paintNodeElement(el, node);
    return el;
  }

  paintNodeElement(el, node) {
    const kept = ['dragging', 'resizing', 'hover'].filter((name) => el.classList.contains(name));
    el.className = `canvas-node canvas-node-${node.type}`;
    kept.forEach((name) => el.classList.add(name));
    el.classList.toggle('is-collapsed', node.type === 'collection' && node.data?.collapsed === true);
    if (node.type === 'collection') el.classList.add(`canvas-collection-color-${COLLECTION_COLORS.includes(node.data?.color) ? node.data.color : 'neutral'}`);
    el.classList.toggle('has-image-data', isGenerationNode(node) && Boolean(node.data?.image || node.data?.results?.some((result) => result?.url && result.status !== 'error')));
    el.classList.toggle('has-multiple-images', isGenerationNode(node) && node.data?.results?.filter((result) => result?.url && result.status !== 'error').length > 1);
    el.dataset.nodeId = String(node.id);
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    el.style.width = `${node.w}px`;
    el.style.height = `${node.h}px`;

    const inputPort = node.type === 'group' ? '' : '<button class="canvas-node-port canvas-node-port-in" type="button" aria-label="输入端口"></button>';
    el.innerHTML = `
      <div class="canvas-node-card">
        ${inputPort}
        <button class="canvas-node-port canvas-node-port-out" type="button" aria-label="输出端口"></button>
        ${this.nm.renderNodeBody(node)}
        ${node.type === 'junction' || node.type === 'group' || (node.type === 'collection' && node.data?.collapsed) ? '' : '<button class="canvas-node-resize-handle" type="button" aria-label="调整节点尺寸"></button>'}
      </div>
    `;
    if (node.type === 'collection') {
      const count = Array.isArray(node.data?.memberIds) ? node.data.memberIds.length : 0;
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', `${node.data?.label || '收纳'}，${count} 个节点，${node.data?.collapsed ? '已折叠' : '已展开'}`);
    }
    if (node.type === 'group') {
      const count = Array.isArray(node.data?.memberIds) ? node.data.memberIds.length : 0;
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', `${node.data?.label || '群组'}，${count} 个节点`);
    }
    this.nm.syncNodeCanvasVisibility(node, el);
    this.nm.bindEvents(el, node.id);
    this.nm.canvasImages?.rebind(el);
    return el;
  }

  refreshNode(node) {
    if (!node?.container) return;
    const selected = this.nm.isSelected(node.id);
    const oldContainer = node.container;
    const oldPanelRoot = this.nm.getGenerationPanelRoot(node);
    const active = document.activeElement;
    const focusedEditor = this.nm.generationFullscreen?.node === node
      && oldPanelRoot?.contains(active) && active.matches('.generation-prompt-editor');
    let editorSelection = null;
    if (focusedEditor) {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (range && active.contains(range.commonAncestorContainer)) {
        const prefix = range.cloneRange();
        prefix.selectNodeContents(active);
        prefix.setEnd(range.startContainer, range.startOffset);
        editorSelection = { start: prefix.toString().length, length: range.toString().length };
      }
    }
    const focusedControl = oldPanelRoot?.contains(active)
      ? active.matches('.generation-panel-expand') ? '.generation-panel-expand'
        : active.matches('.generation-param-input') ? `.generation-param-input[data-key="${active.dataset.key}"]` : null
      : null;
    const transientButtons = [...oldPanelRoot.querySelectorAll('[data-translation-action]')].map((button) => ({
      action: button.dataset.translationAction,
      loading: button.classList.contains('is-loading'),
      disabled: button.disabled,
    }));
    const oldTextRunButton = oldContainer.querySelector('.text-node-run-btn');
    const textRunState = oldTextRunButton && {
      loading: oldTextRunButton.classList.contains('is-loading'),
      stopReady: oldTextRunButton.hasAttribute('data-stop-ready'),
      busy: oldTextRunButton.getAttribute('aria-busy'),
      label: oldTextRunButton.getAttribute('aria-label'),
    };
    this.nm.restoreGenerationPanelForRender(node);
    const fresh = this.paintNodeElement(oldContainer, node);
    fresh.classList.toggle('selected', selected);
    fresh.classList.toggle('params-open', selected && this.nm.getSelectedIds().size === 1);
    transientButtons.forEach(({ action, loading, disabled }) => {
      const button = fresh.querySelector(`[data-translation-action="${action}"]`);
      if (!button) return;
      button.classList.toggle('is-loading', loading);
      button.disabled = disabled;
    });
    const textRunButton = fresh.querySelector('.text-node-run-btn');
    if (textRunButton && textRunState?.loading && this.nm.hasTextGeneration(node.id)) {
      const showStop = textRunState.stopReady && fresh.matches(':hover');
      textRunButton.classList.toggle('is-loading', textRunState.loading);
      textRunButton.classList.toggle('is-stop', showStop);
      textRunButton.innerHTML = showStop
        ? `<span>${this.nm.inlineIcon('stop')}</span>`
        : '<span class="text-node-loading-icon" aria-hidden="true"></span>';
      textRunButton.disabled = false;
      if (textRunState.stopReady) textRunButton.setAttribute('data-stop-ready', 'true');
      if (textRunState.busy) textRunButton.setAttribute('aria-busy', textRunState.busy);
      textRunButton.setAttribute('aria-label', showStop ? '停止' : textRunState.loading ? '取消' : '运行');
    }
    this.nm.portalGenerationPanel(node);
    this.nm.updateParamPanels();
    const panelRoot = this.nm.getGenerationPanelRoot(node);
    if (focusedEditor) {
      const editor = panelRoot?.querySelector('.generation-prompt-editor');
      editor?.focus({ preventScroll: true });
      if (editor) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        if (editorSelection) {
          const positionAt = (offset) => {
            const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
            let text;
            while ((text = walker.nextNode())) {
              if (offset <= text.length) return [text, offset];
              offset -= text.length;
            }
            return [editor, editor.childNodes.length];
          };
          range.setStart(...positionAt(editorSelection.start));
          range.setEnd(...positionAt(editorSelection.start + editorSelection.length));
        }
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    } else if (focusedControl) {
      panelRoot?.querySelector(focusedControl)?.focus({ preventScroll: true });
    }
    this.nm.state.connectionManager?.redraw();
    this.nm.requestMinimapRender();
  }
}

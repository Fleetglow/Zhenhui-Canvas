// DOM/SVG node manager
// Nodes are rendered as HTML and inline SVG so text/icons stay sharp at any zoom.

import { icons as svgIcons } from './icons.js';
import { clearMarkdownFormatting, createMarkdownEditor, readMarkdownSource, renderMarkdownReadonly, supportsMarkdownWysiwyg, toggleMarkdownHeading, toggleMarkdownList } from './MarkdownEditor.js';
import { NodeEventHandler } from './NodeEventHandler.js';
import { deriveGroupRows, groupRows, groupRowGeometry, groupDrop } from './groupLayout.js';
import { GroupDragPreview } from './GroupDragPreview.js';
import { NodeRenderer, themeInlineSvg } from './NodeRenderer.js';
import { NodeSerializer, cloneSerializable, numericAttr, clampPromptHeight, PROMPT_HEIGHT_MIN } from './NodeSerializer.js';
import { PlatformResolver } from './PlatformResolver.js';
import { LayerSplitController, imageNodeHasSource } from './LayerSplitController.js';
import { ClipboardController } from './ClipboardController.js';
import { NodePreview } from './NodePreview.js';
import { CanvasImageManager, canvasImageAttributes } from './CanvasImageManager.js';
import { GenerationResultManager } from './GenerationResultManager.js';
import { escapeHtml } from './utils.js';
import { readSetting } from './settingsStore.js';
import { STORAGE_KEYS } from './storageKeys.js';
import { trapFocus } from './focusTrap.js';
import { alignGenerationDimension, calculateGenerationDimensions, normalizeRatio, resolveAutomaticRatio } from './generationRatioResolver.js';
import { generationCountMenu, generationParamOption, generationResolutionMenu } from './generation-param-menu.js';
import { apiErrorMessage, errorHandler, localizeGenerationError, responseErrorMessage } from './ErrorHandler.js';
import { createZipArchive } from './zip-archive.js';
import { downloadDesktopImages, imageDownloadExtension } from './imageDownload.js';
import { playToss } from './click-sfx.js';
import { NODE_W, NODE_H, IMAGE_GENERATION_TYPE, LAYER_SPLIT_TYPE, GENERATION_MIN_LONG_SIDE, GENERATION_MIN_SHORT_SIDE, GENERATION_MULTI_COLUMNS, GENERATION_MULTI_GRID_HORIZONTAL_SPACE, PREVIEW_COLUMNS, GROUP_DEFAULT_COLUMNS, COLLECTION_COLORS, PREVIEW_MIN_COLUMNS, PREVIEW_TILE_SIZE, PREVIEW_GAP, PREVIEW_PADDING, MAX_REFERENCE_IMAGES, isGenerationNode, isPreviewNode, isTextNode, isCollectionNode, isGroupNode, isFreeLayoutGroup, isAutoLayoutGroup, isContainerNode, COLLECTION_TYPE, GROUP_TYPE, NODE_CONFIG, TEXT_DEFAULTS, GENERATION_DEFAULTS, storedNodeType, memberIdsOf } from './constants.js';

const ALIGN_SNAP_PX = 6;
const ALIGN_GUIDE_OVERHANG_PX = 12;
const GROUP_MULTI_DRAG_THRESHOLD_PX = 5;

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

// `data-source-id="${input.id}"` 是属性插值位置，允许集收敛为「有限数字」或 `local:<数字>`。
// 目前 node id 由 restoreNodes 的 Number 守卫保证是数字，但那是**加载期不变式**——一旦该守卫
// 被放宽（或新增别的节点注入路径），这一行会立刻变成属性注入链。所以在数据出口显式收敛允许集，
// 模板字面量本身保持 `${input.id}` 不变。
const GENERATION_INPUT_ID_PATTERN = /^local:\d+$/;
function isSafeGenerationInputId(id) {
  if (typeof id === 'number') return Number.isFinite(id);
  return typeof id === 'string' && GENERATION_INPUT_ID_PATTERN.test(id);
}

function escapeHtmlWithBreaks(value) {
  return escapeHtml(value).replace(/\n/g, '<br>');
}

function renderTextTokens(value) {
  // 渲染 Markdown 并保留 {{var}} 高亮
  return renderMarkdownReadonly(value || '');
}

function textEditorValue(editor) {
  const copy = editor.cloneNode(true);
  copy.querySelectorAll('.canvas-variable-token').forEach((token) => token.replaceWith(`{{${token.textContent}}}`));
  copy.querySelectorAll('br').forEach((item) => item.replaceWith('\n'));
  copy.querySelectorAll('div, p').forEach((item) => item.before('\n'));
  return (copy.textContent || '').replace(/^\n|\n$/g, '');
}

function cssVar(name, fallback) {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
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


const LOCAL_REDRAW_PROMPT = `对输入图像进行局部重绘。第一张参考图是原图，第二张参考图是白色与透明组成的遮罩：透明区域需要重绘，不透明白色区域必须保持原图不变。
重绘时保持原图的透视、光线、材质、镜头语言和整体风格一致，不要添加边框、水印或无关文字。
用户重绘要求：请根据遮罩区域自然补全并优化画面。`;

const EXPAND_PROMPT = '保持原图内容不变，扩展并填充白色空白区域';

const GENERATION_SETTING_KEYS = ['platformId', 'platform', 'model', 'count', 'quality', 'background', 'resolution', 'ratio', 'fitImage', 'customRatioWidth', 'customRatioHeight', 'automaticRatioWidth', 'automaticRatioHeight', 'customWidth', 'customHeight', 'alignTo16'];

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

const LAYOUT_ARRANGE_COLUMN_GAP = 60;
const LAYOUT_ARRANGE_ROW_GAP = 30;
const LAYOUT_ARRANGE_GROUP_GAP = 80;

const PARAM_ICONS = {
  background: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8.40652 1.47318C8.29043 1.38235 8.14726 1.33301 7.99986 1.33301C7.85245 1.33301 7.70929 1.38235 7.59319 1.47318C6.32653 2.43985 2.58653 5.59318 2.60653 9.26651C2.60653 12.2398 5.02653 14.6665 8.00653 14.6665C10.9865 14.6665 13.4065 12.2465 13.4065 9.27318C13.4132 5.65318 9.66652 2.44651 8.40652 1.47318Z" stroke-miterlimit="10" stroke-linecap="round" stroke-linejoin="round" stroke="#1C2024"/><path d="M10.9839 9.31348C10.9176 9.94354 10.6536 10.5365 10.2297 11.0073C9.8058 11.4781 9.24372 11.8026 8.62402 11.9343" stroke-linecap="round" stroke="#1C2024"/></svg>`,
  aiEdit: `<svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M27.2733 23.3909L31.5733 25.3336L27.2733 27.2749L25.3333 31.5736L23.392 27.2763L19.0933 25.3336L23.392 23.3923L25.3333 19.0936L27.2733 23.3909ZM29.8867 8.66694L11.0587 27.4936C10.6873 27.8655 10.2462 28.1605 9.76076 28.3618C9.27529 28.5631 8.7549 28.6668 8.22933 28.6669H2L2.00133 22.4376C2.00121 21.377 2.42229 20.3598 3.172 19.6096L22 0.780273L29.8867 8.66694ZM8.10267 3.89361L10.992 5.33361L8.10267 6.77094L6.66667 9.65894L5.22933 6.77094L2.34133 5.33361L5.22933 3.89361L6.66667 1.00827L8.10267 3.89361ZM4.66667 26.0003H8.22933C8.40451 26.0001 8.57792 25.9653 8.73967 25.8981C8.90142 25.8308 9.04833 25.7323 9.172 25.6083L11.448 23.3336L7.33333 19.2189L5.05867 21.4936C4.8086 21.7436 4.66808 22.0827 4.668 22.4363L4.66667 26.0003Z" fill="var(--Colors-Neutral-Neutral-Alpha-4)" fill-opacity="1"/></svg>`,
  play: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9.29334 4.22471C10.382 4.84317 11.2375 5.32917 11.8469 5.77436C12.4605 6.22261 12.9144 6.69113 13.0769 7.3088C13.1961 7.7618 13.1961 8.23827 13.0769 8.69127C12.9144 9.30893 12.4605 9.77747 11.8469 10.2257C11.2375 10.6709 10.382 11.1569 9.29341 11.7753C8.24181 12.3728 7.35501 12.8766 6.68181 13.1629C6.00321 13.4516 5.38453 13.5979 4.78325 13.4275C4.34135 13.3023 3.93928 13.0646 3.61538 12.7378C3.1758 12.2943 2.99935 11.6813 2.91587 10.9436C2.83299 10.2113 2.833 9.25267 2.83301 8.03347V7.96667C2.833 6.7474 2.83299 5.78877 2.91587 5.05647C2.99935 4.31877 3.1758 3.70578 3.61538 3.26227C3.93928 2.93549 4.34135 2.69781 4.78325 2.5726C5.38453 2.40221 6.00321 2.5485 6.68181 2.83714C7.35501 3.12348 8.24181 3.62727 9.29334 4.22471Z" fill="currentColor"/></svg>`,

  stop: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor"/></svg>`,
  textInput: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 3H14M2 8H10M2 13H12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  close: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="8" fill="var(--Colors-Neutral-Neutral-1, #FCFCFD)"/><circle cx="8" cy="8" r="7.5" stroke="var(--Colors-Neutral-Neutral-Alpha-4, rgba(0, 0, 45, 0.0902))" stroke-opacity="1"/><path d="M10.6464 4.64644C10.8417 4.45118 11.1582 4.45119 11.3535 4.64644C11.5487 4.84169 11.5487 5.1582 11.3535 5.35347L8.70601 7.99995L11.3525 10.6464C11.5477 10.8417 11.5478 11.1582 11.3525 11.3535C11.1572 11.5486 10.8407 11.5487 10.6455 11.3535L7.99995 8.70698L5.35444 11.3535C5.15924 11.5487 4.8427 11.5486 4.64741 11.3535C4.45214 11.1582 4.45216 10.8417 4.64741 10.6464L7.29292 7.99995L4.64644 5.35347C4.45119 5.1582 4.45118 4.84169 4.64644 4.64644C4.8417 4.45119 5.15822 4.45118 5.35347 4.64644L7.99995 7.29292L10.6464 4.64644Z" fill="var(--Colors-Neutral-Neutral-12, #1C2024)"/></svg>`,
  foldUp: `<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.33787 12.2499C4.13431 12.4365 3.81802 12.4228 3.63143 12.2192C3.44483 12.0156 3.45858 11.6994 3.66214 11.5128L7.22752 8.2445C7.32032 8.15936 7.42188 8.06618 7.51867 7.9981C7.63271 7.91788 7.79233 7.83353 8 7.83353C8.20767 7.83353 8.36729 7.91788 8.48134 7.9981C8.57812 8.06618 8.67968 8.15936 8.77249 8.2445L12.3379 11.5128C12.5414 11.6994 12.5552 12.0156 12.3686 12.2192C12.182 12.4228 11.8657 12.4365 11.6621 12.2499L8.11262 8.9962C8.06785 8.95515 8.03168 8.92203 8 8.89388C7.96832 8.92203 7.93216 8.95515 7.88738 8.9962L4.33787 12.2499Z" fill="#1C2024"/><path d="M4.33787 7.91655C4.13431 8.10314 3.81802 8.08939 3.63143 7.88583C3.44483 7.68227 3.45858 7.36599 3.66214 7.17939L7.22752 3.91112C7.32032 3.82599 7.42189 3.73281 7.51867 3.66473C7.63271 3.58451 7.79233 3.50016 8 3.50016C8.20767 3.50016 8.36729 3.5845 8.48134 3.66473C8.57812 3.73281 8.67968 3.82598 8.77248 3.91111L12.3379 7.17939C12.5414 7.36599 12.5552 7.68227 12.3686 7.88583C12.182 8.08939 11.8657 8.10314 11.6621 7.91655L8.11262 4.66282C8.06785 4.62178 8.03168 4.58866 8 4.56051C7.96832 4.58866 7.93216 4.62178 7.88738 4.66282L4.33787 7.91655Z" fill="#1C2024"/></svg>`,
  unfoldDown: `<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.33787 3.63143C4.13431 3.44483 3.81802 3.45858 3.63143 3.66214C3.44483 3.8657 3.45858 4.18198 3.66214 4.36858L7.22752 7.63685C7.32032 7.72199 7.42188 7.81516 7.51867 7.88325C7.63271 7.96347 7.79233 8.04781 8 8.04781C8.20767 8.04781 8.36729 7.96347 8.48134 7.88325C8.57812 7.81516 8.67968 7.72199 8.77249 7.63685L12.3379 4.36858C12.5414 4.18198 12.5552 3.8657 12.3686 3.66214C12.182 3.45858 11.8657 3.44483 11.6621 3.63143L8.11262 6.88515C8.06785 6.92619 8.03168 6.95932 8 6.98747C7.96832 6.95932 7.93216 6.92619 7.88738 6.88515L4.33787 3.63143Z" fill="#1C2024"/><path d="M4.33787 7.9648C4.13431 7.7782 3.81802 7.79195 3.63143 7.99551C3.44483 8.19907 3.45858 8.51536 3.66214 8.70195L7.22752 11.9702C7.32032 12.0554 7.42189 12.1485 7.51867 12.2166C7.63271 12.2968 7.79233 12.3812 8 12.3812C8.20767 12.3812 8.36729 12.2968 8.48134 12.2166C8.57812 12.1485 8.67968 12.0554 8.77248 11.9702L12.3379 8.70195C12.5414 8.51536 12.5552 8.19907 12.3686 7.99551C12.182 7.79195 11.8657 7.7782 11.6621 7.9648L8.11262 11.2185C8.06785 11.2596 8.03168 11.2927 8 11.3208C7.96832 11.2927 7.93216 11.2596 7.88738 11.2185L4.33787 7.9648Z" fill="#1C2024"/></svg>`,
};

export class NodeManager {
  constructor(state) {
    this.state = state;
    this.renderer = new NodeRenderer(this);
    this.serializer = new NodeSerializer(this);
    this.platforms = new PlatformResolver(this);
    this.layerSplit = new LayerSplitController(this);
    this.clipboardController = new ClipboardController(this);
    this.preview = new NodePreview(this);
    this.results = new GenerationResultManager(this);
    this.generationController = null;
    this.theme = readThemeColors();
    this.textNodeStyle = readTextNodeStyle(this.theme);
    this.layer = document.getElementById('node-layer');
    this.canvasImages = new CanvasImageManager(this.layer, {
      onMetadata: (image, url) => this.bindCanvasImageMetadata(image, url),
    });
    this.layer?.addEventListener('pointerdown', (event) => {
      const cornerHandle = event.target.closest('[data-multi-selection-corner]');
      const edgeHandle = cornerHandle ? null : event.target.closest('[data-multi-selection-edge]');
      if ((cornerHandle || edgeHandle) && event.button === 0 && !this.state.isSpacePanning) {
        event.preventDefault();
        event.stopPropagation();
        this.startMultiSelectionResize(
          Number((cornerHandle || edgeHandle).dataset[cornerHandle ? 'multiSelectionCorner' : 'multiSelectionEdge']),
          event,
          cornerHandle ? 'corner' : 'edge',
        );
        return;
      }
      const button = event.target.closest('[data-translation-action], .canvas-text-tools .canvas-icon-action');
      if (!button || button.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      this.runTranslationOptimization(button);
    }, true);
    this.nodes = new Map();
    this.nextId = 1;
    this.selectedId = null;
    this.selectedIds = new Set();
    this.lastSelectedId = null;
    this.dragging = null;
    this.resizing = null;
    this.multiSelectionResizing = null;
    this.promptResizing = null;
    this.editingTextNodeId = null;
    this.textGenerationControllers = new Map();
    this.textGenerationTimers = new Map();
    this.openGenerationMenu = null;
    this.generationFullscreen = null;
    this.fullscreenEditorZoom = 100;
    try {
      const saved = Number(localStorage.getItem(STORAGE_KEYS.fullscreenEditorZoom));
      if (Number.isInteger(saved) && saved >= 50 && saved <= 200) this.fullscreenEditorZoom = saved;
    } catch {
      // 本地存储不可用时，仍可在当前页面记忆缩放。
    }
    this.openGenerationParamsNodeId = null;
    this.forceOpenGenerationParams = false;
    this.openTextMenu = null;
    this.openTextParamsNodeId = null;
    // 画布可能先于平台配置恢复，首次 updateApiSettings 会用实际配置替换整个对象。
    this.apiSettings = { pending: true, activePlatformId: '', platforms: [] };
    this.translationConfigured = false;
    this.modelPreferences = { image: { rememberSelection: true }, text: { rememberSelection: true } };
    this.optimizationStates = new WeakMap();
    this.translationNotice = null;
    this.translationNoticeTimer = null;
    this.inputTextPreview = null;
    this.lastTextPointerDown = { id: null, time: 0 };
    this.lastGenerationResultPointerDown = { id: null, index: -1, time: 0 };
    this.clipboard = { nodes: [], connections: [] };
    this.eventHandler = new NodeEventHandler(this, this.state);
    document.addEventListener('pointerdown', (event) => {
      if (this.state.settingsPanel?.isOpen || event.target.closest('.settings-root, [data-action="open-settings"]')) return;
      if (!event.target.closest('.floating-toolbar')) this.closeFloatingMenus();
      if (!event.target.closest('.generation-param-menu, .generation-param-trigger')) this.closeGenerationMenu();
      if (!event.target.closest('.text-node-param-menu, .text-node-param-btn')) this.closeTextMenu();
      const clickedToolbarOrTile = event.target.closest('.generation-result-tile.generation-tile-success, .floating-toolbar');
      if (!clickedToolbarOrTile) this.clearGenerationResultSelection();
      // 必须使用捕获阶段：节点内 pointerdown 处理器普遍调用 stopPropagation，冒泡阶段会被拦截
    }, true);
    document.addEventListener('keydown', (event) => {
      if (!this.generationFullscreen || event.key !== 'Escape') return;
      if (this.state.promptTemplateLibrary?.isOpen || this.generationFullscreen.overlay.closest('[inert]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeGenerationFullscreen();
    }, true);
    this.floatingToolbar = this.createFloatingToolbar();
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
    if (!svg) {
      console.warn('[inlineIcon] 图标不存在:', name);
      return '';
    }
    const result = themeInlineSvg(svg, tone);
    return result;
  }

  updateApiSettings(settings = {}) {
    this.apiSettings = {
      activePlatformId: String(settings.activePlatformId || ''),
      platforms: (settings.platforms || []).map((platform) => ({
        id: String(platform.id || `platform-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`),
        name: String(platform.name || platform.id || '新API'),
        modelNames: platform.modelNames || {},
        imageCapabilities: platform.imageCapabilities || {},
        imageModels: [...new Set((platform.imageModels || []).map(String).filter(Boolean))],
        textModels: [...new Set((platform.textModels || []).map(String).filter(Boolean))],
      })).filter((platform) => platform.id),
    };
    this.translationConfigured = Boolean(settings.translationConfigured);
    this.modelPreferences = settings.modelPreferences || this.modelPreferences;
    for (const node of this.nodes.values()) this.reconcileNodePlatform(node);
    this.refreshAllNodeVisuals();
  }

  translationConfigError() {
    return this.translationConfigured ? '' : '请先在设置的“供应商”中添加可用的文本模型';
  }

  showTranslationConfigNotice(trigger, message = this.translationConfigError()) {
    if (!message) return;
    this.translationNotice?.remove();
    clearTimeout(this.translationNoticeTimer);
    const notice = document.createElement("div");
    notice.className = "translation-config-notice";
    notice.textContent = message;
    document.body.appendChild(notice);
    const rect = trigger.getBoundingClientRect();
    notice.style.left = `${Math.min(window.innerWidth - notice.offsetWidth - 8, Math.max(8, rect.left + rect.width / 2 - notice.offsetWidth / 2))}px`;
    notice.style.top = `${rect.bottom + 8}px`;
    this.translationNotice = notice;
    this.translationNoticeTimer = setTimeout(() => {
      notice.remove();
      if (this.translationNotice === notice) this.translationNotice = null;
    }, 3000);
  }

  showInputTextPreview(item) {
    const source = this.nodes.get(Number(item?.dataset.sourceId));
    const text = String(source?.data?.text || source?.data?.prompt || '').trim();
    if (!text) return this.hideInputTextPreview();
    this.hideInputTextPreview();
    const preview = document.createElement('div');
    preview.className = 'generation-input-text-preview';
    const content = document.createElement('div');
    content.className = 'generation-input-text-preview-content';
    content.textContent = text;
    preview.appendChild(content);
    document.body.appendChild(preview);
    const rect = item.getBoundingClientRect();
    const center = rect.left + rect.width / 2;
    const left = Math.min(window.innerWidth - preview.offsetWidth - 8, Math.max(8, center - preview.offsetWidth / 2));
    const showBelow = rect.top - preview.offsetHeight - 10 < 8;
    preview.classList.toggle('is-below', showBelow);
    preview.style.left = `${left}px`;
    preview.style.top = `${showBelow ? rect.bottom + 10 : rect.top - preview.offsetHeight - 10}px`;
    preview.style.setProperty('--preview-arrow-left', `${Math.min(preview.offsetWidth - 12, Math.max(12, center - left))}px`);
    this.inputTextPreview = preview;
  }

  hideInputTextPreview() {
    this.inputTextPreview?.remove();
    this.inputTextPreview = null;
  }

  getOptimizationState(node) {
    const text = String((node.type === 'text' ? node.data.text : node.data.prompt) ?? '');
    let state = this.optimizationStates.get(node);
    if (!state || state.text !== text) {
      if (state?.request) {
        clearTimeout(state.request.timer);
        state.request.controller.abort();
        state.request = null;
      }
      state = { text, original: null, request: null };
      this.optimizationStates.set(node, state);
    }
    return state;
  }

  renderOptimizationButton(node, className, disabled = false) {
    const state = this.getOptimizationState(node);
    const loading = Boolean(state.request);
    const stopReady = loading && Date.now() >= state.request.stopAt;
    const returning = state.original !== null;
    const label = loading ? '正在优化' : returning ? '恢复原文' : '优化';
    return `<button class="${className}${loading ? ' is-loading' : ''}" type="button" data-translation-action="optimize" aria-label="${label}" title="${label}"${stopReady ? ' data-stop-ready="true"' : ''}${disabled || (loading && !stopReady) ? ' disabled' : ''}>${this.inlineIcon(returning ? 'undo' : 'optimize')}</button>`;
  }

  syncOptimizationButton(node, hovered) {
    const state = this.getOptimizationState(node);
    const loading = Boolean(state.request);
    const stopReady = loading && Date.now() >= state.request.stopAt;
    const returning = state.original !== null;
    const blocked = isGenerationNode(node) && this.hasConnectedTextInput(node);
    this.getGenerationPanelRoot(node)?.querySelectorAll('[data-translation-action]').forEach((button) => {
      const action = button.dataset.translationAction;
      const active = loading && state.request.action === action;
      const showStop = active && stopReady && !blocked && (hovered ?? button.matches(':hover'));
      const label = showStop ? '停止' : active ? '正在优化' : action === 'optimize' ? returning ? '恢复原文' : '优化' : '翻译';
      button.classList.toggle('is-loading', active);
      button.classList.toggle('is-stop', showStop);
      button.toggleAttribute('data-stop-ready', active && stopReady);
      button.disabled = blocked || (loading && !(active && stopReady));
      if (button.getAttribute('aria-label') === label) return;
      button.setAttribute('aria-label', label);
      button.title = label;
      button.innerHTML = this.inlineIcon(showStop ? 'stop' : action === 'optimize' && returning ? 'undo' : action);
    });
  }

  async runTranslationOptimization(button) {
    const owner = button.closest('[data-generation-node-id], .canvas-node');
    const id = Number(owner?.dataset.generationNodeId ?? owner?.dataset.nodeId);
    const node = this.nodes.get(id);
    const action = button.dataset.translationAction;
    if (!node || !['translate', 'optimize'].includes(action)) return;
    if (isGenerationNode(node) && this.hasConnectedTextInput(node)) return;
    const optimization = this.getOptimizationState(node);
    if (optimization.request) {
      const request = optimization.request;
      if (request.action !== action || Date.now() < request.stopAt) return;
      clearTimeout(request.timer);
      optimization.request = null;
      request.controller.abort();
      this.syncOptimizationButton(node);
      return;
    }
    if (action === 'optimize' && optimization.original !== null) {
      if (node.type === 'text') this.setNodeText(id, optimization.original);
      else this.setNodePrompt(id, optimization.original);
      optimization.original = null;
      this.syncOptimizationButton(node);
      return;
    }
    const configError = this.translationConfigError();
    if (configError) return this.showTranslationConfigNotice(button, configError);
    const text = optimization.text.trim();
    if (!text) return this.showTranslationConfigNotice(button, node.type === 'text' ? '请输入要优化的文本' : '请输入要优化的提示词');
    const request = { controller: new AbortController(), stopAt: Date.now() + 15000, action, timer: null };
    optimization.request = request;
    request.timer = setTimeout(() => {
      if (this.nodes.get(id) === node && this.getOptimizationState(node).request === request) {
        this.syncOptimizationButton(node);
      }
    }, 15000);
    this.syncOptimizationButton(node);
    try {
      const response = await fetch('/api/translate-optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, text }),
        signal: request.controller.signal,
      });
      if (!response.ok) throw new Error(await responseErrorMessage(response, '优化请求失败'));
      const payload = await response.json().catch(() => ({}));
      if (typeof payload.text !== 'string') throw new Error('优化响应无效');
      if (request.controller.signal.aborted || this.nodes.get(id) !== node || this.getOptimizationState(node).request !== request
        || (isGenerationNode(node) && this.hasConnectedTextInput(node))) return;
      clearTimeout(request.timer);
      optimization.request = null;
      const applied = node.type === 'text'
        ? this.setNodeText(id, payload.text)
        : this.setNodePrompt(id, payload.text);
      if (!applied) return;
      if (action === 'optimize') this.getOptimizationState(node).original = optimization.text;
      this.syncOptimizationButton(node);
      
      // 触发成功音效
      if (typeof window.playSuccessSound === 'function') {
        window.playSuccessSound();
      }
    } catch (error) {
      if (!request.controller.signal.aborted && this.nodes.get(id) === node
        && this.getOptimizationState(node).request === request) {
        const currentButton = this.getGenerationPanelRoot(node)?.querySelector(`[data-translation-action="${action}"]`);
        if (currentButton?.isConnected) this.showTranslationConfigNotice(currentButton, error?.message || '优化请求失败');
      }
    } finally {
      clearTimeout(request.timer);
      if (this.nodes.get(id) === node && this.getOptimizationState(node).request === request) {
        optimization.request = null;
        this.syncOptimizationButton(node);
      }
    }
  }

  platformById(id) {
    return this.platforms.platformById(id);
  }

  platformModels(platformId, kind) {
    return this.platforms.platformModels(platformId, kind);
  }

  platformsForKind(kind) {
    return this.platforms.platformsForKind(kind);
  }

  fallbackPlatform(kind) {
    return this.platforms.fallbackPlatform(kind);
  }

  defaultPlatformSettings(kind) {
    return this.platforms.defaultPlatformSettings(kind);
  }

  reconcilePlatformData(data, kind) {
    return this.platforms.reconcilePlatformData(data, kind);
  }

  reconcileNodePlatform(node) {
    return this.platforms.reconcileNodePlatform(node);
  }

  platformLabel(data) {
    return this.platforms.platformLabel(data);
  }

  modelLabel(data, kind) {
    return this.platforms.modelLabel(data, kind);
  }

  generationConfigError(data) {
    return this.platforms.generationConfigError(data);
  }

  textConfigError(data) {
    return this.platforms.textConfigError(data);
  }

  toolbarImage(node) {
    const selected = node.data.results?.[node.data.selectedResultIndex];
    return selected?.status === 'success' && selected.url
      ? selected
      : node.data.results?.find((result) => result?.status === 'success' && result.url);
  }

  annotationSource(node) {
    if (!isGenerationNode(node)) return null;
    const data = this.ensureGenerationData(node);
    const successIndexes = data.results
      .map((result, index) => result?.status === 'success' && result.url ? index : -1)
      .filter((index) => index >= 0);
    const selectedIndex = Number.isInteger(data.selectedResultIndex) && successIndexes.includes(data.selectedResultIndex)
      ? data.selectedResultIndex
      : successIndexes[0];
    if (selectedIndex != null) {
      return {
        kind: 'result',
        resultIndex: selectedIndex,
        successCount: successIndexes.length,
        result: data.results[selectedIndex],
        url: data.results[selectedIndex].url,
      };
    }
    return data.image ? { kind: 'upload', successCount: 0, url: data.image } : null;
  }

  async openImageEditMode(nodeId, mode) {
    if (!['annotation', 'local-redraw', 'crop', 'expand'].includes(mode)) return false;
    const node = this.nodes.get(nodeId);
    const source = this.annotationSource(node);
    if (!source) return false;
    let editor = this.imageAnnotationEditor;
    if (!editor) {
      const request = this.imageEditRequest = {};
      const pending = this.imageEditorImport ||= import('./ImageAnnotationEditor.js');
      try {
        const { ImageAnnotationEditor } = await pending;
        if (this.imageEditRequest !== request || this.nodes.get(nodeId) !== node || this.selectedId !== nodeId
          || this.annotationSource(node)?.url !== source.url || this.floatingToolbar.closest('[inert]')) return false;
        editor = this.imageAnnotationEditor = new ImageAnnotationEditor({ icon: (name) => this.inlineIcon(name) });
      } catch (error) {
        if (this.imageEditRequest === request) {
          console.error('图片编辑器加载失败', error);
          errorHandler.show('图片编辑器加载失败，请稍后重试');
        }
        return false;
      } finally {
        if (this.imageEditorImport === pending) this.imageEditorImport = null;
      }
    }
    if (editor.opened && mode !== 'annotation') {
      editor.setMode(mode);
      return true;
    }
    this.hideFloatingToolbar();
    return editor.open({
      mode,
      url: source.url,
      onApplyAnnotation: (output) => this.applyImageAnnotation(nodeId, source, output),
      onApplyLocalRedraw: (output) => this.applyLocalRedraw(nodeId, source, output),
      onApplyCrop: (output) => this.applyImageCrop(nodeId, source, output),
      onApplyExpand: (output) => this.applyImageExpand(nodeId, source, output),
      onModeChange: (mode) => this.openImageEditMode(nodeId, mode),
      onClose: () => this.updateFloatingToolbar(),
    });
  }

  async applyImageCrop(nodeId, source, { dataUrl, width, height, mode }) {
    if (mode !== 'crop') return false;
    const persistedUrl = await this.state.persistAsset?.(dataUrl, 'output', `crop-${Date.now()}.png`);
    if (!persistedUrl) throw new Error('裁剪图片保存失败，请重试');
    const node = this.nodes.get(nodeId);
    if (!node || !isGenerationNode(node)) throw new Error('原图片节点已不存在');
    this.state.beginHistoryBatch?.();
    try {
      const derivedId = await this.createPreviewDerivedNode({ ...source.result, id: `crop-${globalThis.crypto?.randomUUID?.() || Date.now()}`, url: persistedUrl, width, height }, 'split', { sourceNodeId: nodeId });
      if (!this.state.connectionManager?.createConnection(nodeId, derivedId, false)) throw new Error('裁剪图片连接失败，请重试');
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }
  async applyImageExpand(nodeId, source, { dataUrl, width, height, mode }) {
    if (mode !== 'expand') return false;
    const persistedUrl = await this.state.persistAsset?.(dataUrl, 'input', `expand-${Date.now()}.png`);
    if (!persistedUrl) throw new Error('扩图图片保存失败，请重试');
    const node = this.nodes.get(nodeId);
    if (!node || !isGenerationNode(node)) throw new Error('原图片节点已不存在');

    this.state.beginHistoryBatch?.();
    try {
      let sourceId = nodeId;
      if (source.kind === 'result' && source.successCount > 1) {
        sourceId = await this.splitGenerationResult(nodeId, source.resultIndex);
        if (!sourceId) throw new Error('原图节点创建失败，请重试');
      }
      const sourceNode = this.nodes.get(sourceId);
      if (!sourceNode) throw new Error('原图片节点已不存在');
      const size = this.getIdleGenerationSize(width, height, width > height ? undefined : sourceNode.w);
      const inputId = this.createNode(IMAGE_GENERATION_TYPE, sourceNode.x + sourceNode.w + 80, sourceNode.y);
      const inputNode = this.nodes.get(inputId);
      const inputData = this.ensureGenerationData(inputNode);
      Object.assign(inputData, {
        image: persistedUrl,
        idleImageWidth: width,
        idleImageHeight: height,
        idleImageRatio: size.ratio,
        status: 'idle',
        results: [],
        prompt: '',
      });
      this.clearGenerationParameters(inputData);
      inputNode.w = size.width;
      inputNode.h = size.height;
      this.refreshGenerationNode(inputNode);

      const targetId = this.createNode(IMAGE_GENERATION_TYPE, inputNode.x + inputNode.w + 80, inputNode.y);
      const target = this.nodes.get(targetId);
      const targetData = this.ensureGenerationData(target);
      const sourceMeta = source.result?.meta?.request;
      Object.assign(targetData, this.getGenerationSettings({
        ...GENERATION_DEFAULTS,
        ...(sourceMeta || this.getGenerationSettings(this.ensureGenerationData(sourceNode))),
      }));
      const ratio = this.ratioPartsFromDimensions(width, height);
      targetData.count = 1;
      targetData.prompt = EXPAND_PROMPT;
      targetData.fitImage = true;
      targetData.ratio = '自定义';
      targetData.customRatioWidth = ratio.width;
      targetData.customRatioHeight = ratio.height;
      targetData.automaticRatioWidth = ratio.width;
      targetData.automaticRatioHeight = ratio.height;
      this.calculateGenerationSize(target);
      this.reconcilePlatformData(targetData, 'image');
      this.refreshGenerationNode(target);

      if (!this.state.connectionManager?.createConnection(sourceId, inputId, false)
        || !this.state.connectionManager.createConnection(inputId, targetId, false)) throw new Error('扩图节点连接失败，请重试');
      this.inheritCollectionMembership(sourceId, [inputId, targetId]);
      this.selectNode(targetId);
      this.state.focusSelection?.();
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  async applyLocalRedraw(nodeId, source, { dataUrl, width, height, mode }) {
    if (mode !== 'local-redraw') return false;
    const maskUrl = await this.state.persistAsset?.(dataUrl, 'input', `redraw-mask-${Date.now()}.png`);
    if (!maskUrl) throw new Error('遮罩图片保存失败，请重试');
    const node = this.nodes.get(nodeId);
    if (!node || !isGenerationNode(node)) throw new Error('原图片节点已不存在');

    this.state.beginHistoryBatch?.();
    try {
      let sourceId = nodeId;
      if (source.kind === 'result' && source.successCount > 1) {
        sourceId = await this.splitGenerationResult(nodeId, source.resultIndex);
        if (!sourceId) throw new Error('原图节点创建失败，请重试');
      }
      const sourceNode = this.nodes.get(sourceId);
      if (!sourceNode) throw new Error('原图节点已不存在');
      const sourceSize = this.getIdleGenerationSize(width, height, width > height ? undefined : sourceNode.w);
      const maskNodeId = this.createNode(IMAGE_GENERATION_TYPE, sourceNode.x + sourceNode.w + 80, sourceNode.y);
      const maskNode = this.nodes.get(maskNodeId);
      const maskData = this.ensureGenerationData(maskNode);
      Object.assign(maskData, {
        image: maskUrl,
        idleImageWidth: width,
        idleImageHeight: height,
        idleImageRatio: sourceSize.ratio,
        status: 'idle',
        results: [],
        prompt: '',
      });
      this.clearGenerationParameters(maskData);
      maskNode.w = sourceSize.width;
      maskNode.h = sourceSize.height;
      this.refreshGenerationNode(maskNode);

      const targetId = this.createNode(IMAGE_GENERATION_TYPE, maskNode.x + maskNode.w + 80, maskNode.y);
      const target = this.nodes.get(targetId);
      const targetData = this.ensureGenerationData(target);
      const ratio = this.ratioPartsFromDimensions(width, height);
      targetData.count = 1;
      targetData.prompt = LOCAL_REDRAW_PROMPT;
      targetData.localRedraw = { sourceUrl: source.url, maskUrl };
      targetData.fitImage = true;
      targetData.ratio = '自定义';
      targetData.customRatioWidth = ratio.width;
      targetData.customRatioHeight = ratio.height;
      targetData.automaticRatioWidth = ratio.width;
      targetData.automaticRatioHeight = ratio.height;
      this.calculateGenerationSize(target);
      this.reconcilePlatformData(targetData, 'image');
      this.refreshGenerationNode(target);

      const connections = this.state.connectionManager;
      if (!connections?.createConnection(sourceId, targetId, false) || !connections.createConnection(maskNodeId, targetId, false)) {
        throw new Error('局部重绘节点连接失败，请重试');
      }
      this.inheritCollectionMembership(sourceId, [maskNodeId, targetId]);
      this.selectNode(targetId);
      this.state.focusSelection?.();
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  async applyImageAnnotation(nodeId, source, { dataUrl, width, height }) {
    const persistedUrl = await this.state.persistAsset?.(dataUrl, 'output', `annotation-${Date.now()}.png`);
    if (!persistedUrl) throw new Error('标注图片保存失败，请重试');
    const node = this.nodes.get(nodeId);
    if (!node || !isGenerationNode(node)) throw new Error('原图片节点已不存在');

    this.state.beginHistoryBatch?.();
    try {
      const derivedId = await this.createPreviewDerivedNode({
        ...source.result,
        id: `annotation-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
        url: persistedUrl,
        width,
        height,
      }, 'split', { sourceNodeId: nodeId });
      if (!this.state.connectionManager?.createConnection(nodeId, derivedId, false)) throw new Error('标注图片连接失败，请重试');
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  async downloadImages(items, filename = `images-${Date.now()}.zip`) {
    // items: string[] 或 {url, nodeId?, index?}[]
    if (!items.length) return false;
    
    // 标准化为对象数组
    const urlItems = items.map((item, i) => 
      typeof item === 'string' ? { url: item, nodeId: null, index: i } : item
    );
    
    // URL去重
    const seen = new Set();
    const uniqueItems = [];
    for (const item of urlItems) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        uniqueItems.push(item);
      }
    }
    
    if (uniqueItems.length === 0) return false;
    
    // 单张下载原始 Blob，按实际格式命名
    if (uniqueItems.length === 1) {
      const item = uniqueItems[0];
      try {
        const response = await fetch(item.url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const ext = await imageDownloadExtension(blob, item.url);
        const suffix = ext ? `.${ext}` : '';
        const name = item.nodeId
          ? `node-${item.nodeId}-${item.index || 0}${suffix}`
          : `image-${Date.now()}${suffix}`;
        const link = document.createElement('a');
        const objectUrl = URL.createObjectURL(blob);
        try {
          link.href = objectUrl;
          link.download = name;
          link.click();
        } finally {
          setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        }
        return true;
      } catch (error) {
        console.error('下载图片失败', error);
        errorHandler.show('图片下载失败，请检查网络后重试', 6000);
        return false;
      }
    }
    
    const desktop = globalThis.window?.zhenhuiDesktop;
    const getFileStem = (item, index) => {
      const nodeStem = item.nodeId ? `node-${item.nodeId}-${item.index ?? 0}` : '';
      // 旧项目的节点编号可能有负号、小数点或指数，桌面端用批次序号命名。
      return nodeStem && (!desktop || /^node-\d+-\d+$/.test(nodeStem))
        ? nodeStem
        : `image-${index + 1}`;
    };
    if (desktop) {
      try {
        return await downloadDesktopImages(uniqueItems, getFileStem);
      } catch (error) {
        errorHandler.show(error.message || '图片下载失败，请重试', 6000);
        return false;
      }
    }

    // 网页端并发获取图片，再打包下载。
    const concurrency = 4;
    const files = {};
    let successCount = 0;
    let failCount = 0;
    
    const fetchImage = async (item, globalIndex) => {
      try {
        const response = await fetch(item.url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const ext = await imageDownloadExtension(blob, item.url);
        const suffix = ext ? `.${ext}` : '';
        const fileName = `${getFileStem(item, globalIndex)}${suffix}`;
        files[fileName] = new Uint8Array(await blob.arrayBuffer());
        successCount++;
      } catch (error) {
        console.warn(`下载图片失败 ${item.url}:`, error.message);
        failCount++;
      }
    };
    
    // 分批下载
    for (let i = 0; i < uniqueItems.length; i += concurrency) {
      const batch = uniqueItems.slice(i, i + concurrency);
      await Promise.all(batch.map((item, j) => fetchImage(item, i + j)));
    }
    
    if (successCount === 0) {
      errorHandler.show('所有图片下载失败，请检查网络', 6000);
      return false;
    }
    
    try {
      const archive = await createZipArchive(files);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      
      if (failCount > 0) {
        errorHandler.show(`下载完成：${successCount}张成功，${failCount}张失败`, 6000);
      }
      return true;
    } catch (error) {
      console.error('打包失败', error);
      errorHandler.show('打包失败，请稍后重试', 6000);
      return false;
    }
  }

  createFloatingToolbar() {
    const toolbar = document.createElement('div');
    toolbar.className = 'floating-toolbar';
    
    // 创建所有可能的按钮（用 data-button-type 标记）
    const allButtons = [
      { action: 'send-to-agent', icon: 'agent-new-chat', title: '发送到对话', types: ['text', 'empty', 'uploaded', 'generated', 'preview', 'multiple'], multiFixed: true, minCount: 2 },
      { separatorFor: 'text-fullscreen' },
      { action: 'text-fullscreen', icon: 'fullscreen', title: '全屏编辑', types: ['text'] },
      { action: 'group-selection', icon: 'folder', title: '群组', types: ['multiple'], multiFixed: true, minCount: 2 },
      { action: 'collect-selection', icon: 'collection-outline', title: '收纳', types: ['multiple'], multiFixed: true, minCount: 2 },
      { action: 'toggle-collection', icon: 'foldUp', title: '收起', types: ['collection'] },
      { action: 'collection-color-menu', icon: 'color-settings', title: '颜色', types: ['collection'] },
      { action: 'dissolve-collection', icon: 'dissolve', title: '解散', types: ['collection'] },
      { action: 'group-layout-menu', icon: 'group-auto-layout', title: '自动布局', types: ['group'], dropdown: true },
      { action: 'dissolve-group', icon: 'dissolve', title: '解散', types: ['group'] },
      { separatorFor: 'batch-download' },
      { action: 'batch-download', icon: 'preview-download', title: '批量下载', types: ['multiple', 'collection', 'group'], batchDownload: true },
      { separatorFor: 'batch-run' },
      { action: 'batch-run', icon: 'play', title: '批量运行', types: ['multiple'], batchRun: true },
      null,
      { action: 'edit', icon: 'annotation', title: '编辑', types: ['uploaded', 'generated'] },
      { action: 'generate', icon: 'generate', title: '生成', types: ['uploaded'] },
      { action: 'regenerate', icon: 'generate', title: '重新生成', types: ['generated'] },
      { action: 'map', icon: 'img2img', title: '用做参考图', types: ['uploaded', 'generated'] },
      null,
      { action: 'upload', icon: 'upload', title: '上传', types: ['uploaded', 'generated'] },
      { action: 'download', icon: 'preview-download', title: '下载', types: ['uploaded', 'generated'] },
      null,
      { action: 'quick-run', icon: 'play', title: '运行', types: ['empty', 'uploaded', 'generated'] },
    ];
    
    allButtons.forEach((config) => {
      if (!config || config.separatorFor) {
        const separator = document.createElement('span');
        separator.className = 'floating-toolbar-separator';
        if (config?.separatorFor) separator.dataset.separatorFor = config.separatorFor;
        toolbar.appendChild(separator);
        return;
      }
      const { action, icon, title, types } = config;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'floating-toolbar-btn';
      button.dataset.action = action;
      button.dataset.buttonTypes = types.join(',');
      button.dataset.label = title;
      button.title = title;
      if (config.multiFixed) button.dataset.multiFixed = '1';
      if (config.minCount) button.dataset.minCount = String(config.minCount);
      if (config.available === false) button.dataset.available = '0';
      if (config.batchRun) button.dataset.batchRun = '1';
      if (config.batchDownload) button.dataset.batchDownload = '1';
      if (action === 'edit' || action === 'collection-color-menu' || action === 'group-layout-menu') {
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
      }
      
      const iconEl = document.createElement('span');
      iconEl.className = 'floating-toolbar-icon';
      if (icon) iconEl.innerHTML = this.inlineIcon(icon);
      button.appendChild(iconEl);
      
      const labelEl = document.createElement('span');
      labelEl.className = 'floating-toolbar-label';
      labelEl.textContent = title;
      button.appendChild(labelEl);

      if (config.dropdown) {
        const caretEl = document.createElement('span');
        caretEl.className = 'floating-toolbar-icon floating-toolbar-caret';
        caretEl.innerHTML = this.inlineIcon('arrow-down');
        button.appendChild(caretEl);
      }
      
      toolbar.appendChild(button);
    });

    const editMenu = document.createElement('div');
    editMenu.className = 'floating-edit-menu';
    editMenu.setAttribute('role', 'menu');
    [
      { action: 'annotation', title: '标注', iconName: 'annotation' },
      { action: 'local-redraw', title: '局部重绘', icon: '/edit-menu-icons/local-redraw.svg' },
      { action: 'crop', title: '裁剪', icon: '/edit-menu-icons/crop.svg' },
      { action: 'expand', title: '扩图', icon: '/edit-menu-icons/expand.svg' },
      { action: 'layer-split', title: '拆分图层', iconName: NODE_CONFIG[LAYER_SPLIT_TYPE].icon },
    ].forEach(({ action, title, icon, iconName }) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'floating-edit-menu-item';
      item.dataset.action = action;
      item.setAttribute('role', 'menuitem');

      const iconEl = document.createElement('span');
      if (iconName) {
        iconEl.className = 'floating-toolbar-icon';
        iconEl.innerHTML = this.inlineIcon(iconName);
      } else {
        iconEl.className = 'floating-edit-menu-icon';
        iconEl.style.setProperty('--edit-menu-icon', `url("${icon}")`);
      }
      item.appendChild(iconEl);

      const labelEl = document.createElement('span');
      labelEl.textContent = title;
      item.appendChild(labelEl);
      editMenu.appendChild(item);
    });
    toolbar.appendChild(editMenu);
    const colorMenu = document.createElement('div');
    colorMenu.className = 'floating-edit-menu floating-color-menu';
    colorMenu.setAttribute('role', 'menu');
    colorMenu.setAttribute('aria-label', '收纳颜色');
    COLLECTION_COLORS.forEach((color, index) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `floating-edit-menu-item floating-color-menu-item canvas-collection-color-${color}`;
      item.dataset.action = 'set-collection-color';
      item.dataset.color = color;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', 'false');
      item.setAttribute('aria-label', ['中性', '蓝', '绿', '黄', '红'][index]);
      item.title = item.getAttribute('aria-label');
      item.innerHTML = '<span class="floating-color-swatch" aria-hidden="true"></span>';
      colorMenu.appendChild(item);
    });
    toolbar.appendChild(colorMenu);
    const layoutMenu = document.createElement('div');
    layoutMenu.className = 'floating-edit-menu floating-layout-menu';
    layoutMenu.setAttribute('role', 'menu');
    layoutMenu.setAttribute('aria-label', '群组布局');
    [
      { mode: 'auto', title: '自动布局', iconName: 'group-auto-layout' },
      { mode: 'free', title: '自由布局', iconName: 'group-free-layout' },
    ].forEach(({ mode, title, iconName }) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'floating-edit-menu-item floating-layout-menu-item';
      item.tabIndex = -1;
      item.dataset.action = 'set-group-layout';
      item.dataset.layoutMode = mode;
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', 'false');
      const iconEl = document.createElement('span');
      iconEl.className = 'floating-toolbar-icon';
      iconEl.innerHTML = this.inlineIcon(iconName);
      const labelEl = document.createElement('span');
      labelEl.textContent = title;
      const checkEl = document.createElement('span');
      checkEl.className = 'floating-toolbar-icon floating-layout-menu-check';
      checkEl.innerHTML = this.inlineIcon('template-check');
      item.append(iconEl, labelEl, checkEl);
      layoutMenu.appendChild(item);
    });
    layoutMenu.addEventListener('keydown', (e) => {
      const items = [...layoutMenu.querySelectorAll('.floating-layout-menu-item')];
      const current = items.indexOf(document.activeElement);
      if (e.key === 'Escape' || e.key === 'Tab') {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
        }
        toolbar.querySelector('[data-action="group-layout-menu"]')?.focus();
        this.closeFloatingMenus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        items[(current + delta + items.length) % items.length]?.focus();
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
      }
    });
    toolbar.appendChild(layoutMenu);

    let closeMenuTimer = null;

    const scheduleClose = () => {
      if (closeMenuTimer) clearTimeout(closeMenuTimer);
      closeMenuTimer = setTimeout(() => {
        this.closeFloatingMenus();
        closeMenuTimer = null;
      }, 150);
    };

    const cancelClose = () => {
      if (closeMenuTimer) {
        clearTimeout(closeMenuTimer);
        closeMenuTimer = null;
      }
    };

    // 绑定hover事件监听器用于edit按钮
    toolbar.addEventListener('mouseenter', (e) => {
      const button = e.target.closest('.floating-toolbar-btn');
      if (!button) return;
      const action = button.dataset.action;
      
      cancelClose();
      
      // 如果hover到非edit按钮，关闭edit菜单
      if (action !== 'edit' && toolbar.classList.contains('is-edit-menu-open')) {
        this.closeFloatingMenus();
        return;
      }
      
      if (action !== 'edit') return;
      if (button.disabled) return;
      
      // hover时打开菜单（如果还没打开）
      if (!toolbar.classList.contains('is-edit-menu-open')) {
        this.closeFloatingMenus();
        toolbar.classList.add('is-edit-menu-open');
        editMenu.style.left = `${button.offsetLeft}px`;
        button.setAttribute('aria-expanded', 'true');
      }
    }, true);

    toolbar.addEventListener('mouseleave', (e) => {
      if (e.relatedTarget && toolbar.contains(e.relatedTarget)) return;
      // 只在edit菜单打开时才延迟关闭，不影响颜色菜单
      if (toolbar.classList.contains('is-edit-menu-open')) scheduleClose();
    });

    editMenu.addEventListener('mouseenter', () => {
      cancelClose();
    });

    editMenu.addEventListener('mouseleave', (e) => {
      if (e.relatedTarget && toolbar.contains(e.relatedTarget)) return;
      if (toolbar.classList.contains('is-edit-menu-open')) scheduleClose();
    });

    colorMenu.addEventListener('mouseenter', () => {
      cancelClose();
    });

    layoutMenu.addEventListener('mouseenter', () => {
      cancelClose();
    });

    // 绑定事件监听器
    toolbar.addEventListener('click', async (e) => {
      const menuItem = e.target.closest('.floating-edit-menu-item');
      const button = e.target.closest('.floating-toolbar-btn');
      if (!menuItem && !button) return;
      
      const action = menuItem?.dataset.action || button.dataset.action;
      if (button?.disabled) return;
      const nodeId = this.selectedId;
      if (!nodeId) return;
      
      const node = this.nodes.get(nodeId);
      if (!node) return;
      
      e.preventDefault();
      e.stopPropagation();

      if (action === 'edit' || action === 'collection-color-menu' || action === 'group-layout-menu') {
        const menu = action === 'collection-color-menu' ? colorMenu : action === 'group-layout-menu' ? layoutMenu : editMenu;
        const className = action === 'collection-color-menu' ? 'is-color-menu-open' : action === 'group-layout-menu' ? 'is-layout-menu-open' : 'is-edit-menu-open';
        const wasOpen = toolbar.classList.contains(className);
        
        // edit按钮：已打开时点击不关闭，未打开时才打开
        if (action === 'edit' && wasOpen) return;
        
        this.closeFloatingMenus();
        toolbar.classList.toggle(className, !wasOpen);
        menu.style.left = `${button.offsetLeft}px`;
        button.setAttribute('aria-expanded', String(!wasOpen));
        if (!wasOpen && action === 'group-layout-menu') {
          (layoutMenu.querySelector('[aria-checked="true"]') || layoutMenu.querySelector('.floating-layout-menu-item'))?.focus();
        }
        return;
      }
      if (action !== 'set-collection-color' && action !== 'edit') this.closeFloatingMenus();
      
      switch (action) {
        case 'text-fullscreen':
          this.toggleGenerationFullscreen(this.selectedId);
          break;
        case 'send-to-agent':
          this.state.agentPanel?.attachNodes([...this.selectedIds]);
          break;
        case 'quick-run':
          playToss();
          void this.runGeneration(nodeId);
          break;
        case 'batch-download': {
          const container = this.selectedIds.size === 1 ? node : null;
          const items = [];
          for (const id of this.batchDownloadIds(container)) {
            const member = this.nodes.get(id);
            const { image, images, results } = member.data;
            if (isPreviewNode(member)) {
              (Array.isArray(images) ? images : []).forEach((item, index) => {
                if (item?.url) items.push({ url: item.url, nodeId: id, index });
              });
              continue;
            }
            let uploadIndex = 0;
            if (Array.isArray(results)) results.forEach((result, index) => {
              if (result?.status === 'success' && result.url) {
                items.push({ url: result.url, nodeId: id, index });
                if (index === 0 && result.url !== image) uploadIndex = results.length;
              }
            });
            if (image) items.push({ url: image, nodeId: id, index: uploadIndex });
          }
          await this.downloadImages(items);
          break;
        }
        case 'batch-run': {
          playToss();
          for (const id of this.batchImageIds()) void this.runGeneration(id);
          break;
        }
        case 'group-selection':
          this.createGroupFromSelection();
          break;
        case 'collect-selection':
          this.createCollectionFromSelection();
          break;
        case 'toggle-collection':
          this.toggleCollection(nodeId);
          break;
        case 'set-collection-color':
          if (isCollectionNode(node) && COLLECTION_COLORS.includes(menuItem?.dataset.color)) {
            node.data.color = menuItem.dataset.color;
            this.refreshNode(node);
            this.scheduleHistory();
            this.updateFloatingToolbar();
          }
          break;
        case 'dissolve-collection':
          this.dissolveCollection(nodeId);
          break;
        case 'set-group-layout':
          if (isGroupNode(node)) {
            this.setGroupLayoutMode(nodeId, menuItem?.dataset.layoutMode);
            if (e.detail === 0) toolbar.querySelector('[data-action="group-layout-menu"]')?.focus();
          }
          break;
        case 'dissolve-group':
          this.dissolveGroup(nodeId);
          break;
        case 'crop':
        case 'annotation':
        case 'local-redraw':
        case 'expand':
          await this.openImageEditMode(nodeId, action);
          break;
        case 'layer-split': {
          const source = this.annotationSource(node);
          if (source) await this.layerSplit.open(node, source, toolbar.querySelector('[data-action="edit"]'));
          break;
        }
        case 'generate':
          this.openGenerationParams(nodeId);
          break;
        case 'regenerate':
          this.openGenerationParams(nodeId);
          break;
        case 'map': {
          const selected = this.annotationSource(node);
          if (!selected) break;
          let sourceId = nodeId;
          if (selected.successCount > 1) {
            sourceId = await this.splitGenerationResult(nodeId, selected.resultIndex);
            if (!sourceId) break;
          }
          const source = this.nodes.get(sourceId);
          const reference = this.annotationSource(source);
          if (!reference) break;
          const measured = await this.measureImageSize(reference.url,
            reference.result?.width || source.data.idleImageWidth,
            reference.result?.height || source.data.idleImageHeight, true);
          if (this.nodes.get(sourceId) !== source || this.annotationSource(source)?.url !== reference.url) break;
          this.state.beginHistoryBatch?.();
          try {
            const generationId = this.createNode(IMAGE_GENERATION_TYPE, source.x + source.w + 80, source.y, { history: false });
            this.applyReferenceImageSettings(this.nodes.get(generationId), measured);
            this.state.connectionManager?.createConnection(sourceId, generationId, false);
            this.inheritCollectionMembership(sourceId, [generationId]);
            this.selectNode(generationId);
            this.state.focusSelection?.();
            this.scheduleHistory();
          } finally {
            this.state.endHistoryBatch?.();
          }
          break;
        }
        case 'upload': {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = 'image/*';
          input.addEventListener('change', async () => {
            const [file] = input.files || [];
            if (file) await this.setGenerationNodeImageFromFile(nodeId, file, true);
          }, { once: true });
          input.click();
          break;
        }
        case 'download': {
          const items = [];
          if (node.data.results) {
            node.data.results.forEach((result, idx) => {
              if (result?.status === 'success' && result.url) {
                items.push({ url: result.url, nodeId, index: idx });
              }
            });
          }
          if (node.data.image && !items.some((item) => item.url === node.data.image)) {
            items.push({ url: node.data.image, nodeId, index: 0 });
          }
          await this.downloadImages(items);
          break;
        }
      }
    }, true); // 使用捕获阶段确保能捕获到事件
    
    document.body.appendChild(toolbar);
    return toolbar;
  }

  closeFloatingMenus() {
    if (!this.floatingToolbar) return;
    this.floatingToolbar.classList.remove('is-edit-menu-open', 'is-color-menu-open', 'is-layout-menu-open');
    this.floatingToolbar.querySelectorAll('[aria-haspopup="menu"]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  }

  hideFloatingToolbar() {
    if (!this.floatingToolbar) return;
    this.closeFloatingMenus();
    this.floatingToolbar.classList.remove('is-visible');
  }

  clearGenerationResultSelection() {
    for (const node of this.nodes.values()) {
      if (node.data?.selectedResultIndex < 0 || node.data?.selectedResultIndex == null) continue;
      node.data.selectedResultIndex = -1;
      node.container?.querySelector('.generation-result-tile.is-selected')?.classList.remove('is-selected');
      this.scheduleHistory();
    }
  }

  batchImageIds(nodes = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean), test = (id) => this.hasGenerationContent(id)) {
    const content = nodes.filter((node) => node.type !== 'junction');
    if (!content.length || content.some((node) => !isGenerationNode(node))) return [];
    return content.map((node) => node.id).filter(test);
  }

  batchDownloadIds(container, selected) {
    const hasImage = (id) => {
      const node = this.nodes.get(id);
      const { image, images, results } = node?.data || {};
      if (isPreviewNode(node)) return Array.isArray(images) && images.some((item) => item?.url);
      return Boolean(image || (Array.isArray(results) && results.some((result) => result?.status === 'success' && result.url)));
    };
    return isContainerNode(container)
      ? this.containerDescendants(container.id).filter(hasImage)
      : this.batchImageIds(selected, hasImage);
  }

  updateFloatingToolbar() {
    if (!this.floatingToolbar) return;
    if (this.state.isPanning || this.dragging || this.resizing || this.multiSelectionResizing || !this.selectedIds.size) {
      this.hideFloatingToolbar();
      return;
    }

    const selected = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (!selected.length) return this.hideFloatingToolbar();
    const node = selected.length === 1 ? selected[0] : null;
    if (node?.type === 'junction' || node?.type === LAYER_SPLIT_TYPE) return this.hideFloatingToolbar();
    if (node && this.openGenerationMenu === `${node.id}:resolution`) {
      this.hideFloatingToolbar();
      return;
    }

    let buttonType = 'multiple';
    if (node?.type === 'collection') buttonType = 'collection';
    else if (node?.type === 'group') buttonType = 'group';
    else if (node?.type === 'text') buttonType = 'text';
    else if (node?.type === 'preview') buttonType = 'preview';
    else if (node && isGenerationNode(node)) {
      const hasImage = Boolean(node.data.image);
      const hasResult = node.data.results?.some((result) => result?.status === 'success' && result.url);
      // 生成中且没有任何完成的图片时不显示工具条
      if (node.data.status === 'generating' && !hasResult) {
        this.hideFloatingToolbar();
        return;
      }
      buttonType = hasResult ? 'generated' : hasImage ? 'uploaded' : 'empty';
    }
    const batchIds = this.batchImageIds(selected);
    const showBatchRun = buttonType === 'multiple' && batchIds.some((id) => this.nodes.get(id)?.data.status !== 'generating' && !this.generationController?.timers.has(id));
    const showBatchDownload = (buttonType === 'multiple' || isContainerNode(node)) && this.batchDownloadIds(node, selected).length > 0;
    if (isCollectionNode(node)) this.floatingToolbar.querySelectorAll('.floating-color-menu-item').forEach((item) => {
      item.setAttribute('aria-checked', String(item.dataset.color === node.data.color));
    });
    const groupLayoutMode = isFreeLayoutGroup(node) ? 'free' : 'auto';
    if (isGroupNode(node)) this.floatingToolbar.querySelectorAll('.floating-layout-menu-item').forEach((item) => {
      item.setAttribute('aria-checked', String(item.dataset.layoutMode === groupLayoutMode));
    });
    this.floatingToolbar.querySelectorAll('.floating-toolbar-btn').forEach((button) => {
      const matches = button.dataset.buttonTypes.split(',').includes(buttonType);
      let show = matches;
      if (button.dataset.action === 'toggle-collection' && isCollectionNode(node)) {
        const collapsed = node.data.collapsed === true;
        const label = collapsed ? '展开' : '收起';
        button.dataset.label = label;
        button.title = label;
        button.setAttribute('aria-pressed', String(collapsed));
        if (button.dataset.collapsed !== String(collapsed)) {
          button.dataset.collapsed = String(collapsed);
          const iconEl = button.querySelector('.floating-toolbar-icon');
          const labelEl = button.querySelector('.floating-toolbar-label');
          if (iconEl) iconEl.innerHTML = this.inlineIcon(collapsed ? 'unfoldDown' : 'foldUp');
          if (labelEl) labelEl.textContent = label;
        }
      }
      if (button.dataset.action === 'group-layout-menu' && isGroupNode(node)) {
        const label = groupLayoutMode === 'free' ? '自由布局' : '自动布局';
        button.dataset.label = label;
        button.title = label;
        if (button.dataset.currentMode !== groupLayoutMode) {
          button.dataset.currentMode = groupLayoutMode;
          const iconEl = button.querySelector('.floating-toolbar-icon:not(.floating-toolbar-caret)');
          const labelEl = button.querySelector('.floating-toolbar-label');
          if (iconEl) iconEl.innerHTML = this.inlineIcon(groupLayoutMode === 'free' ? 'group-free-layout' : 'group-auto-layout');
          if (labelEl) labelEl.textContent = label;
        }
      }
      if (button.dataset.batchRun === '1') {
        show = showBatchRun;
        if (show && button.dataset.action === 'batch-run') {
          const hasContent = selected.some((id) => this.hasGenerationContent(id));
          button.disabled = !hasContent;
        }
      }
      if (button.dataset.batchDownload === '1') show = showBatchDownload;
      button.style.display = show ? '' : 'none';
      if (button.dataset.available === '0') {
        button.disabled = true;
        button.title = '尚未开放';
        return;
      }
      if (button.dataset.action === 'collect-selection' || button.dataset.action === 'group-selection') {
        const reason = button.dataset.action === 'collect-selection' ? this.collectBlockReason(selected) : this.groupBlockReason(selected);
        button.disabled = Boolean(reason);
        button.title = reason || button.dataset.label;
        return;
      }
      if (button.dataset.action === 'quick-run') {
        button.disabled = node?.data.status === 'generating' || this.generationController?.timers.has(node?.id) || !this.hasGenerationContent(node?.id);
        return;
      }
      if (buttonType === 'multiple' && button.dataset.multiFixed === '1') {
        const minCount = Number(button.dataset.minCount || 0);
        const tooFew = minCount > 0 && selected.length < minCount;
        button.disabled = tooFew;
        button.title = tooFew ? '至少选择两个节点' : button.dataset.label;
        return;
      }
      if (button.dataset.multiFixed === '1' || button.dataset.batchRun === '1' || button.dataset.batchDownload === '1') {
        button.disabled = false;
        button.title = button.dataset.label;
      }
    });
    this.floatingToolbar.querySelectorAll('.floating-toolbar-separator').forEach((separator) => {
      let show = ['uploaded', 'generated'].includes(buttonType);
      if (separator.dataset.separatorFor === 'text-fullscreen') show = buttonType === 'text';
      if (separator.dataset.separatorFor === 'batch-run') show = showBatchRun;
      if (separator.dataset.separatorFor === 'batch-download') show = showBatchDownload;
      separator.style.display = show ? '' : 'none';
    });

    const left = Math.min(...selected.map((item) => item.x));
    const top = Math.min(...selected.map((item) => item.y));
    const right = Math.max(...selected.map((item) => item.x + item.w));
    this.floatingToolbar.classList.add('is-visible');
    const topOffset = selected.some((item) => isCollectionNode(item) && item.y === top) ? 44 : 10;
    requestAnimationFrame(() => {
      const x = (left + right) / 2 * this.state.scale + this.state.position.x - this.floatingToolbar.offsetWidth / 2;
      const y = top * this.state.scale + this.state.position.y - this.floatingToolbar.offsetHeight - topOffset;
      this.floatingToolbar.style.left = `${x}px`;
      this.floatingToolbar.style.top = `${y}px`;
    });
  }

  bindCanvasImageMetadata(image, url) {
    const node = this.nodes.get(Number(image.closest('[data-node-id]')?.dataset.nodeId));
    if (!node) return null;
    const data = node.data;
    const key = image.dataset.canvasKey;
    let target, collection, widthKey = 'width', heightKey = 'height';
    if (key?.startsWith('result:')) {
      collection = 'results';
      target = data.results?.find((item) => item.url === url && `result:${item.id || item.url}` === key);
    } else if (key?.startsWith('preview:')) {
      collection = 'images';
      target = data.images?.find((item) => item.url === url && `preview:${item.id || item.url}` === key);
    } else if (key === `idle:${url}` && data.image === url) {
      target = data;
      widthKey = 'idleImageWidth';
      heightKey = 'idleImageHeight';
    }
    if (!target) return null; // Reference thumbnails have no original-size business fields.
    return (width, height) => {
      if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return;
      if (this.nodes.get(node.id) !== node || node.data !== data || image.dataset.canvasOriginal !== url) return;
      if (collection ? !data[collection]?.includes(target) || target.url !== url : data.image !== url) return;
      if (target[widthKey] === width && target[heightKey] === height) return;
      target[widthKey] = width;
      target[heightKey] = height;
      // saveProject defaults to debounced persistence; display metadata never enters history.
      this.state.saveProject?.();
    };
  }

  updateTransform() {
    if (!this.layer) return;
    const scale = this.state.scale;
    this.layer.style.transform = `translate(${this.state.position.x}px, ${this.state.position.y}px) scale(${scale})`;
    this.layer.style.setProperty('--canvas-scale', `${scale}`);
    this.layer.style.setProperty('--multi-selection-stroke', `${1 / scale}px`);
    this.layer.style.setProperty('--multi-selection-handle-size', `${9 / scale}px`);
    this.updateMultiSelectionBounds();
    this.updateFloatingToolbar(); // 画布变换时更新工具条位置
    this.canvasImages?.schedule();
  }

  updateMultiSelectionBounds() {
    this.updateLayoutToolbar();
    if (!this.layer) return;
    let bounds = this.layer.querySelector('.canvas-multi-selection-bounds');
    if (this.selectedIds.size < 2) {
      bounds?.remove();
      return;
    }
    const nodes = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (nodes.length < 2) return;
    bounds ||= document.createElement('div');
    bounds.className = 'canvas-multi-selection-bounds';
    if (!bounds.isConnected) {
      bounds.innerHTML = '<i data-multi-selection-corner="0"></i><i data-multi-selection-corner="1"></i><i data-multi-selection-corner="2"></i><i data-multi-selection-corner="3"></i><span data-multi-selection-edge="0"></span><span data-multi-selection-edge="1"></span><span data-multi-selection-edge="2"></span><span data-multi-selection-edge="3"></span>';
      this.layer.appendChild(bounds);
    }
    const left = Math.min(...nodes.map((node) => node.x));
    const top = Math.min(...nodes.map((node) => node.y));
    const right = Math.max(...nodes.map((node) => node.x + node.w));
    const bottom = Math.max(...nodes.map((node) => node.y + node.h));
    Object.assign(bounds.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
  }

  layoutTargets() {
    return [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
  }

  updateLayoutToolbar() {
    this.layoutToolbar ||= document.getElementById('layout-toolbar');
    const toolbar = this.layoutToolbar;
    if (!toolbar) return;
    const count = this.layoutTargets().length;
    toolbar.classList.toggle('is-visible', count >= 2);
    toolbar.querySelectorAll('[data-layout-distribute]').forEach((el) => { el.hidden = count < 3; });
  }

  applyLayoutAction(action) {
    const targets = this.layoutTargets();
    if (targets.length < 2) return false;
    if (action.startsWith('distribute') && targets.length < 3) return false;

    const left = Math.min(...targets.map((n) => n.x));
    const top = Math.min(...targets.map((n) => n.y));
    const right = Math.max(...targets.map((n) => n.x + n.w));
    const bottom = Math.max(...targets.map((n) => n.y + n.h));
    const next = new Map();
    const put = (node, x, y) => next.set(node.id, { node, x: Math.round(x), y: Math.round(y) });

    if (action === 'left' || action === 'center-x' || action === 'right') {
      targets.forEach((n) => put(n, action === 'left' ? left : action === 'right' ? right - n.w : (left + right - n.w) / 2, n.y));
    } else if (action === 'top' || action === 'center-y' || action === 'bottom') {
      targets.forEach((n) => put(n, n.x, action === 'top' ? top : action === 'bottom' ? bottom - n.h : (top + bottom - n.h) / 2));
    } else if (action === 'distribute-x' || action === 'distribute-y') {
      const horizontal = action === 'distribute-x';
      const ordered = targets.slice().sort((a, b) => (horizontal ? a.x - b.x : a.y - b.y) || a.id - b.id);
      const size = (n) => (horizontal ? n.w : n.h);
      const span = horizontal ? right - left : bottom - top;
      const gap = (span - ordered.reduce((sum, n) => sum + size(n), 0)) / (ordered.length - 1);
      let cursor = horizontal ? left : top;
      ordered.forEach((n, index) => {
        const last = index === ordered.length - 1;
        if (horizontal) put(n, last ? n.x : cursor, n.y);
        else put(n, n.x, last ? n.y : cursor);
        cursor += size(n) + gap;
      });
    } else if (action === 'arrange') {
      this.arrangeSelectedNodes(targets, left, top, next);
    } else {
      return false;
    }

    const changed = [...next.values()].filter((item) => item.x !== Math.round(item.node.x) || item.y !== Math.round(item.node.y));
    if (!changed.length) return false;
    changed.forEach(({ node, x, y }) => {
      const dx = x - node.x;
      const dy = y - node.y;
      node.x = x;
      node.y = y;
      if (node.container) {
        node.container.style.left = `${x}px`;
        node.container.style.top = `${y}px`;
      }
      if (!dx && !dy) return;
      for (const memberId of this.containerDescendants(node.id)) {
        if (next.has(memberId)) continue;
        const member = this.nodes.get(memberId);
        if (!member) continue;
        member.x += dx;
        member.y += dy;
        if (member.container) {
          member.container.style.left = `${member.x}px`;
          member.container.style.top = `${member.y}px`;
        }
      }
    });
    this.fitAllContainerBounds();
    this.state.connectionManager?.redraw();
    this.updateMultiSelectionBounds();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    this.scheduleHistory();
    return true;
  }

  // 连通节点按连接分列后整体整理；横排只按横坐标排序，网格仍按行排序。
  arrangeSelectedNodes(targets, left, top, next) {
    const ids = new Set(targets.map((node) => node.id));
    const parent = new Map(targets.map((node) => [node.id, node.id]));
    const find = (id) => {
      while (parent.get(id) !== id) {
        parent.set(id, parent.get(parent.get(id)));
        id = parent.get(id);
      }
      return id;
    };
    (this.state.connectionManager?.connections || []).forEach(({ fromNodeId, toNodeId }) => {
      if (!ids.has(fromNodeId) || !ids.has(toNodeId)) return;
      const from = find(fromNodeId);
      const to = find(toNodeId);
      if (from !== to) parent.set(from, to);
    });
    const grouped = new Map();
    targets.forEach((node) => {
      const id = find(node.id);
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id).push(node);
    });
    const links = (this.state.connectionManager?.connections || [])
      .map(({ fromNodeId, toNodeId }) => ({ from: fromNodeId, to: toNodeId }))
      .filter(({ from, to }) => ids.has(from) && ids.has(to));
    const groups = [...grouped.values()].map((nodes) => {
      const x = Math.min(...nodes.map((node) => node.x));
      const y = Math.min(...nodes.map((node) => node.y));
      const layout = new Map();
      const { width, height } = this.arrangeNodeGroup(nodes, links, layout);
      return { nodes, x, y, width, height, layout };
    });

    const typicalWidth = targets.map((node) => node.w).sort((a, b) => a - b)[Math.floor(targets.length / 2)] || 1;
    const typicalHeight = targets.map((node) => node.h).sort((a, b) => a - b)[Math.floor(targets.length / 2)] || 1;
    const bandCount = (axis, size) => {
      const starts = groups.map((group) => group[axis]).sort((a, b) => a - b);
      const bands = [];
      starts.forEach((start) => {
        const band = bands.find((value) => Math.abs(start - value) <= size * 0.75);
        if (band == null) bands.push(start);
      });
      return bands.length;
    };
    const rowCount = bandCount('y', typicalHeight);
    const columns = rowCount === 1 ? groups.length : bandCount('x', typicalWidth);
    groups.sort((a, b) => (columns === groups.length ? a.x - b.x : a.y - b.y || a.x - b.x) || a.nodes[0].id - b.nodes[0].id);
    const columnWidths = Array.from({ length: columns }, (_, column) => Math.max(...groups.filter((_, index) => index % columns === column).map((group) => group.width)));
    const actualRowCount = Math.ceil(groups.length / columns);
    const rowHeights = Array.from({ length: actualRowCount }, (_, row) => Math.max(...groups.slice(row * columns, (row + 1) * columns).map((group) => group.height)));
    const positions = (sizes, start, gap) => {
      let cursor = start;
      return sizes.map((size) => {
        const position = cursor;
        cursor += size + gap;
        return position;
      });
    };
    const columnX = positions(columnWidths, left, LAYOUT_ARRANGE_COLUMN_GAP);
    const rowY = positions(rowHeights, top, LAYOUT_ARRANGE_ROW_GAP);
    groups.forEach((group, index) => {
      const x = columnX[index % columns];
      const y = rowY[Math.floor(index / columns)];
      group.layout.forEach((position, id) => next.set(id, {
        node: position.node,
        x: Math.round(x + position.x),
        y: Math.round(y + position.y),
      }));
    });
  }

  arrangeNodeGroup(nodes, links, layout) {
    const ids = new Set(nodes.map((node) => node.id));
    const inner = links.filter(({ from, to }) => ids.has(from) && ids.has(to));
    const depth = new Map(nodes.map((node) => [node.id, 0]));
    const indegree = new Map(nodes.map((node) => [node.id, 0]));
    inner.forEach(({ to }) => indegree.set(to, indegree.get(to) + 1));
    const pending = [...indegree].filter(([, count]) => count === 0).map(([id]) => id);
    const visited = new Set(pending);
    while (pending.length) {
      const id = pending.shift();
      inner.filter(({ from }) => from === id).forEach(({ to }) => {
        depth.set(to, Math.max(depth.get(to), depth.get(id) + 1));
        if (!visited.has(to)) {
          visited.add(to);
          pending.push(to);
        }
      });
    }
    const columns = new Map();
    nodes.forEach((node) => {
      const column = depth.get(node.id);
      if (!columns.has(column)) columns.set(column, []);
      columns.get(column).push(node);
    });
    let x = 0;
    let height = 0;
    [...columns.keys()].sort((a, b) => a - b).forEach((column) => {
      let y = 0;
      let width = 0;
      columns.get(column).sort((a, b) => a.y - b.y || a.id - b.id).forEach((node) => {
        layout.set(node.id, { node, x, y });
        y += node.h + LAYOUT_ARRANGE_ROW_GAP;
        width = Math.max(width, node.w);
      });
      height = Math.max(height, y - LAYOUT_ARRANGE_ROW_GAP);
      x += width + LAYOUT_ARRANGE_COLUMN_GAP;
    });
    return { width: x - LAYOUT_ARRANGE_COLUMN_GAP, height };
  }

  serializeNodes() {
    this.flushTextMarkdown();
    return this.serializer.serializeNodes();
  }

  flushTextMarkdown() {
    const fullscreen = this.generationFullscreen;
    if (fullscreen?.node.type === 'text' && fullscreen.tiptapEditor) {
      fullscreen.node.data.text = fullscreen.tiptapEditor.getSourceMarkdown();
    }
    const node = this.nodes.get(this.editingTextNodeId);
    const editor = node && this.getGenerationPanelRoot(node)?.querySelector('.canvas-text-editor');
    if (editor?.dataset.markdownSource === 'true') {
      const value = readMarkdownSource(editor);
      node.data.text = editor.markdownSourceSnapshots?.get(value) ?? value;
    }
  }

  restoreNodes(savedNodes = []) {
    this.groupDragPreview?.clear();
    this.clearAlignmentGuides();
    this.dragging = null;
    this.closeGenerationFullscreen(false);
    for (const node of this.nodes.values()) this.destroyInlineGenerationMarkdown(node);
    this.serializer.restoreNodes(savedNodes);
  }

  createNode(type, x, y, options = {}) {
    const id = this.nextId++;
    const cfg = NODE_CONFIG[type] || NODE_CONFIG.text;
    const isGeneration = isGenerationNode({ type });
    const defaults = isGeneration ? GENERATION_DEFAULTS : TEXT_DEFAULTS;
    const usesPreferences = options.usePreferences !== false && (isGeneration || type === 'text');
    const { modelSelectionNotice, ...settings } = usesPreferences
      ? this.getNewNodeSettings(isGeneration ? 'image' : 'text') : defaults;
    const node = {
      id,
      type,
      x,
      y,
      w: cfg.w,
      h: cfg.h,
      minW: isGeneration ? 300 : type === 'preview' ? 300 : cfg.w,
      minH: isGeneration ? 200 : cfg.h,
      data: {
        text: '', prompt: '', promptHeight: isGeneration ? 120 : 116,
        ...settings,
        ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
        ...(type === COLLECTION_TYPE ? { memberIds: [], collapsed: false, color: 'blue', label: '收纳' } : {}),
        ...(type === GROUP_TYPE ? { memberIds: [], columns: GROUP_DEFAULT_COLUMNS, label: '群组', layoutMode: 'auto' } : {}),
        image: null, status: 'idle',
      },
      container: null,
      modelSelectionNotice,
    };
    if (isGeneration) this.ensureGenerationData(node);
    this.reconcileNodePlatform(node);
    node.container = this.createNodeElement(node);
    this.nodes.set(id, node);
    this.layer?.appendChild(node.container);
    if (options.select !== false) this.selectNode(id);
    this.requestMinimapRender();
    if (options.history !== false) this.scheduleHistory();
    return id;
  }

  createNodeFromSnapshot(saved, x = saved.x, y = saved.y) {
    const type = storedNodeType(saved.type);
    const cfg = NODE_CONFIG[type] || { w: 168, h: 44 };
    const isGeneration = isGenerationNode({ type });
    const data = {
      text: '', prompt: '', promptHeight: isGeneration ? 120 : 116, image: null, status: 'idle',
      ...(isGeneration ? GENERATION_DEFAULTS : TEXT_DEFAULTS),
      ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
      ...(type === GROUP_TYPE ? { columns: GROUP_DEFAULT_COLUMNS, layoutMode: 'auto' } : {}),
      ...cloneSerializable(saved.data || {}),
    };
    // 同 restoreNodes：展开在最后，需在其后把 promptHeight 归一为区间内的数字
    data.promptHeight = clampPromptHeight(data.promptHeight, isGeneration ? 120 : 116);
    if (isContainerNode({ type })) data.memberIds = memberIdsOf(data);
    if (type === COLLECTION_TYPE && !COLLECTION_COLORS.includes(data.color)) data.color = 'blue';
    if (type === GROUP_TYPE && data.layoutMode !== 'free') data.layoutMode = 'auto';
    if (isGeneration && data.status === 'generating') {
      data.status = 'idle';
      data.elapsed = 0;
      data.results = [];
      data.error = '';
    }
    const node = {
      id: this.nextId++, type, x, y,
      w: type === 'junction' ? cfg.w : Number(saved.w) || cfg.w,
      h: type === 'junction' ? cfg.h : Number(saved.h) || cfg.h,
      minW: type === 'junction' ? cfg.w : isGeneration ? NODE_W : Number(saved.minW) || (type === 'preview' ? 300 : cfg.w),
      minH: type === 'junction' ? cfg.h : isGeneration ? NODE_H : Number(saved.minH) || cfg.h,
      data,
      container: null,
    };
    if (isGeneration) this.ensureGenerationData(node);
    this.reconcileNodePlatform(node);
    node.container = this.createNodeElement(node);
    this.nodes.set(node.id, node);
    this.layer?.appendChild(node.container);
    return node;
  }

  preserveCopiedConnections() {
    return this.clipboardController.preserveCopiedConnections();
  }

  selectedSnapshots() {
    return this.clipboardController.selectedSnapshots();
  }

  normalizeCopiedGeneration(snapshot) {
    return this.clipboardController.normalizeCopiedGeneration(snapshot);
  }

  copySelectedNodes() {
    return this.clipboardController.copySelectedNodes();
  }

  serializeCopiedNodes() {
    return this.clipboardController.serializeCopiedNodes();
  }

  duplicateSnapshots(snapshots, connections, dx, dy, captureHistory = true) {
    return this.clipboardController.duplicateSnapshots(snapshots, connections, dx, dy, captureHistory);
  }

  pasteCopiedNodes(x, y, serialized) {
    return this.clipboardController.pasteCopiedNodes(x, y, serialized);
  }

  duplicateSelectedNodes() {
    return this.clipboardController.duplicateSelectedNodes();
  }

  createNodeElement(node) {
    return this.renderer.createNodeElement(node);
  }

  paintNodeElement(el, node) {
    return this.renderer.paintNodeElement(el, node);
  }

  renderNodeBody(node) {
    if (node.type === 'text') {
      const textEmptyClass = node.data.text?.trim() ? '' : ' is-empty';
      const promptEmptyClass = node.data.prompt?.trim() ? '' : ' is-empty';
      const imageInputCount = this.getGenerationInputs(node).filter((input) => input.kind === 'image' && input.value).length;
      return `
        <div class="canvas-node-content canvas-text-node-content">
          <div class="canvas-text-wrapper">
            <div class="canvas-text-editor${textEmptyClass}" contenteditable="false" data-placeholder="双击全屏编辑文本，可使用LLM生成">${renderTextTokens(node.data.text)}</div>
          </div>
          <div class="canvas-text-toolbar">
            <button class="canvas-text-action canvas-text-template" type="button" aria-label="模板库" title="模板库">
              <span class="canvas-node-icon">${this.inlineIcon('template')}</span>
            </button>
            <div class="canvas-text-tools">
              ${this.renderOptimizationButton(node, 'canvas-icon-action')}
            </div>
            <span class="canvas-text-toolbar-divider" aria-hidden="true"></span>
            <button class="canvas-text-llm-toggle" type="button" aria-expanded="false" aria-label="LLM 参数设置"><span class="canvas-node-icon">${this.inlineIcon('model')}</span>LLM</button>
          </div>
          <div class="text-node-params-panel">
            <div class="generation-input-list text-node-input-list">${this.renderGenerationInputs(node)}</div>
            <div class="text-node-run-error text-node-image-limit-error" ${imageInputCount > 32 ? '' : 'hidden'}>图片描述最多支持 32 张图片</div>
            <div class="text-node-prompt-box" style="height:${Number(node.data.promptHeight) || 116}px">
              <div class="text-node-prompt-editor${promptEmptyClass}" contenteditable="true" data-placeholder="输入给LLM的提示词，运行后会写入上方提示词">${escapeHtmlWithBreaks(node.data.prompt)}</div>
              <button class="text-node-prompt-resize" type="button" aria-label="调整文本域高度"></button>
            </div>
            ${node.data.textError ? `<div class="text-node-run-error">${escapeHtml(node.data.textError)}</div>` : ''}
            <div class="text-node-params-footer">
              <div class="text-node-param-actions">
                ${this.renderTextParamGroup(node, 'platform', this.platformLabel(node.data))}
                ${this.renderTextParamGroup(node, 'model', this.modelLabel(node.data, 'text'))}
              </div>
              <button class="text-node-run-btn primary-bubble-effect" type="button" aria-label="运行"><span>${this.inlineIcon('play')}</span></button>
            </div>
          </div>
        </div>
      `;
    }

    if (isGenerationNode(node)) {
      return this.renderGenerationBody(node);
    }

    if (node.type === 'preview') {
      return this.renderPreviewBody(node);
    }
    if (node.type === LAYER_SPLIT_TYPE) return this.layerSplit.render(node);
    if (node.type === 'junction') return `<div class="canvas-junction-content"><span class="canvas-node-icon">${this.inlineIcon('split')}</span>转接</div>`;
    if (node.type === 'collection') return this.renderCollectionBody(node);
    if (node.type === 'group') return this.renderGroupBody(node);

    return `
      <div class="canvas-node-content canvas-simple-node-content">
        <span class="canvas-upload-icon">${this.inlineIcon('preview')}</span>
        <span>预览节点（拖入图像）</span>
      </div>
    `;
  }

  renderPreviewBody(node) {
    return this.preview.renderPreviewBody(node);
  }

  getPreviewWidth(columns) {
    return this.preview.getPreviewWidth(columns);
  }

  getPreviewHeight(node) {
    return this.preview.getPreviewHeight(node);
  }

  updatePreviewSize(node) {
    return this.preview.updatePreviewSize(node);
  }

  fitPreviewSize(node) {
    return this.preview.fitPreviewSize(node);
  }

  setPreviewColumns(id, value) {
    return this.preview.setPreviewColumns(id, value);
  }

  commitPreviewImageOrder(id, grid) {
    return this.preview.commitPreviewImageOrder(id, grid);
  }

  removePreviewImage(id, index, options) {
    return this.preview.removePreviewImage(id, index, options);
  }

  openPreviewImage(nodeId, imageId, compare, trigger, resolveTrigger) {
    return this.preview.openPreviewImage(nodeId, imageId, compare, trigger, resolveTrigger);
  }

  openGenerationResult(nodeId, resultIndex, trigger, resolveTrigger) {
    return this.results.openGenerationResult(nodeId, resultIndex, trigger, resolveTrigger);
  }

  getGenerationSnapshot(node, data, createdAt) {
    return this.results.getGenerationSnapshot(node, data, createdAt);
  }

  prepareGenerationPreviewTargets(node) {
    return this.results.prepareGenerationPreviewTargets(node);
  }

  syncGenerationResultsToPreviews(node, batchId, previewIds = []) {
    return this.results.syncGenerationResultsToPreviews(node, batchId, previewIds);
  }

  findFreeNodePosition(width, height, gap = 40) {
    const canvasRect = this.state.app.canvas.getBoundingClientRect();
    const centerX = (canvasRect.width / 2 - this.state.position.x) / this.state.scale;
    const centerY = (canvasRect.height / 2 - this.state.position.y) / this.state.scale;
    const startX = centerX - width / 2;
    const startY = centerY - height / 2;
    const collides = (x, y) => Array.from(this.nodes.values()).some((node) => (
      x < node.x + node.w + gap
      && x + width + gap > node.x
      && y < node.y + node.h + gap
      && y + height + gap > node.y
    ));
    // [§5.8-L3] 外层循环加上界，避免画布极度密集时无限循环挂死。
    // 尝试 50 列 × 20 行 = 1000 个候选位置，找不到就返回初始位置（用户自行调整）。
    for (let column = 0; column < 50; column++) {
      const x = Math.round(startX + column * (width + gap));
      for (let row = 0; row < 20; row++) {
        const y = Math.round(startY + row * (height + gap));
        if (!collides(x, y)) return { x, y };
      }
    }
    // 全部碰撞，返回初始位置（会与已有节点重叠，但比挂死好）
    return { x: Math.round(startX), y: Math.round(startY) };
  }

  async splitGenerationResult(nodeId, index, position = null) {
    return this.results.splitGenerationResult(nodeId, index, position);
  }

  async splitAllGenerationResults(nodeId) {
    return this.results.splitAllGenerationResults(nodeId);
  }

  showGenerationResultMenu(x, y, nodeId, index) {
    return this.results.showGenerationResultMenu(x, y, nodeId, index);
  }


  closeGenerationResultMenu() {
    return this.results.closeGenerationResultMenu();
  }

  measureImageSize(url, fallbackWidth = 0, fallbackHeight = 0, checkTransparency = false) {
    const fallback = {
      width: Math.max(0, Number(fallbackWidth) || 0),
      height: Math.max(0, Number(fallbackHeight) || 0),
    };
    if (!url) return Promise.resolve(fallback);
    const cleanUrl = checkTransparency ? url : url.split('?')[0];
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => {
        const measured = {
          width: image.naturalWidth || fallback.width,
          height: image.naturalHeight || fallback.height,
        };
        if (checkTransparency) {
          measured.transparent = false;
          try {
            // 分段读取原图像素，避免为大图额外分配整张画布和像素数组。
            const canvas = document.createElement('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = Math.min(image.naturalHeight, 256);
            const context = canvas.getContext('2d', { willReadFrequently: true });
            for (let y = 0; y < image.naturalHeight; y += canvas.height) {
              const height = Math.min(canvas.height, image.naturalHeight - y);
              context.clearRect(0, 0, canvas.width, height);
              context.drawImage(image, 0, y, canvas.width, height, 0, 0, canvas.width, height);
              const pixels = context.getImageData(0, 0, canvas.width, height).data;
              let alpha = 3;
              while (alpha < pixels.length && pixels[alpha] === 255) alpha += 4;
              if (alpha < pixels.length) {
                measured.transparent = true;
                break;
              }
            }
          } catch {
            // 图片无法读取像素时使用默认背景，不继承其他节点的透明设置。
          }
        }
        resolve(measured);
      };
      image.onerror = () => resolve(fallback);
      if (checkTransparency) image.crossOrigin = 'anonymous';
      image.src = cleanUrl;
    });
  }

  applyReferenceImageSettings(node, { width, height, transparent }) {
    const data = this.ensureGenerationData(node);
    const ratio = this.ratioPartsFromDimensions(width || 1, height || 1);
    Object.assign(data, {
      count: 1,
      background: transparent ? 'transparent' : 'opaque',
      backgroundNotice: '',
      fitImage: true,
      ratioManuallySet: true,
      ratio: '自定义',
      customRatioWidth: ratio.width,
      customRatioHeight: ratio.height,
    });
    this.calculateGenerationSize(node);
    this.refreshGenerationNode(node);
  }

  async createPreviewDerivedNode(image, mode, { naturalWidth = 0, naturalHeight = 0, position: requestedPosition = null, sourceNodeId = null, focus = true } = {}) {
    const source = this.nodes?.get(sourceNodeId);
    if (this.state.cleaningUnusedGenerationLogs || (sourceNodeId != null && !source)) return false;
    this.state.beginHistoryBatch?.();
    try {
      const rerun = mode === 'rerun';
      const split = mode === 'split';
      const savedResult = split || mode === 'send' || mode === 'img2img';
      const meta = image.meta || {};
      const measured = await this.measureImageSize(image.url, naturalWidth || image.width, naturalHeight || image.height, mode === 'img2img');
      if (source && this.nodes.get(sourceNodeId) !== source) return false;
      const storedWidth = Number(image.width);
      const storedHeight = Number(image.height);
      const imageWidth = Math.max(1, measured.width || storedWidth || Number(naturalWidth) || 1);
      const imageHeight = Math.max(1, measured.height || storedHeight || Number(naturalHeight) || 1);
      const imageSize = this.getIdleGenerationSize(imageWidth, imageHeight);
      const layoutWidth = rerun ? NODE_W : imageSize.width + (mode === 'img2img' ? 80 + NODE_W : 0);
      const layoutHeight = rerun ? NODE_H : Math.max(imageSize.height, NODE_H);
      const position = requestedPosition || (source
        ? { x: source.x + source.w + 80, y: source.y }
        : this.findFreeNodePosition(layoutWidth, layoutHeight));
      const nodeId = this.createNode(IMAGE_GENERATION_TYPE, position.x, position.y, { usePreferences: false });
      const node = this.nodes.get(nodeId);
      if (!node) return false;
      const data = this.ensureGenerationData(node);
      if (rerun || savedResult) {
        this.applyImageGenerationSettings(node, meta);
        data.localReferences = [...new Set((meta.refs || []).map((ref) => ref?.url).filter(Boolean))];
        data.localRedraw = meta.request?.localRedraw ? { ...meta.request.localRedraw } : null;
      } else {
        Object.assign(data, this.defaultPlatformSettings('image'));
        data.image = image.url;
        data.idleImageWidth = imageWidth;
        data.idleImageHeight = imageHeight;
        data.idleImageRatio = imageSize.ratio;
        node.w = imageSize.width;
        node.h = imageSize.height;
      }
      data.status = 'idle';
      data.results = [];
      if (savedResult) {
        data.status = 'success';
        data.results = [{
          ...image,
          id: image.id || `split-${Date.now()}`,
          status: 'success',
          url: image.url,
          width: imageWidth,
          height: imageHeight,
          elapsed: Math.max(0, Number(image.elapsed) || 0),
          meta,
        }];
        // split 模式也需要设置节点尺寸
        node.w = imageSize.width;
        node.h = imageSize.height;
      }
      this.refreshGenerationNode(node);

      let selectedId = nodeId;
      if (mode === 'img2img') {
        selectedId = this.createNode(IMAGE_GENERATION_TYPE, position.x + node.w + 80, position.y, { usePreferences: false });
        const target = this.nodes.get(selectedId);
        if (target) {
          this.applyImageGenerationSettings(target, meta);
          this.applyReferenceImageSettings(target, { ...measured, width: imageWidth, height: imageHeight });
        }
        this.state.connectionManager?.createConnection(nodeId, selectedId);
      }
      if (sourceNodeId != null) {
        this.inheritCollectionMembership(sourceNodeId, selectedId !== nodeId ? [nodeId, selectedId] : [nodeId]);
      }
      this.selectNode(selectedId);
      if (focus) this.state.focusSelection?.();
      return nodeId;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  async handlePreviewImageAction(action, { nodeId, image, naturalWidth, naturalHeight }) {
    if (action === 'delete') {
      if (this.state.onDeleteImage) return this.state.onDeleteImage(image);
      const node = this.nodes.get(nodeId);
      if (isPreviewNode(node)) {
        const index = node.data.images?.findIndex((item) => String(item.id) === String(image.id)) ?? -1;
        if (index < 0) return false;
        this.removePreviewImage(nodeId, index);
        return true;
      }
      if (isGenerationNode(node)) {
        // 删除上传图片（idle image）
        if (String(image.id) === 'idle') {
          const data = this.ensureGenerationData(node);
          data.image = null;
          data.idleImageRatio = null;
          data.idleImageWidth = null;
          data.idleImageHeight = null;
          node.w = NODE_W;
          node.h = NODE_H;
          this.refreshGenerationNode(node);
          this.scheduleHistory();
          return true;
        }
        // 删除生成结果
        const data = this.ensureGenerationData(node);
        const index = data.results.findIndex((result) => String(result.id) === String(image.id));
        if (index < 0) return false;
        this.removeGenerationResult(nodeId, index);
        return true;
      }
      return false;
    }
    if (action === 'rerun') return this.createPreviewDerivedNode(image, 'rerun', { sourceNodeId: nodeId });
    if (action === 'img2img') return this.createPreviewDerivedNode(image, 'img2img', { sourceNodeId: nodeId, naturalWidth, naturalHeight });
    if (action === 'send') return this.createPreviewDerivedNode(image, 'send', { sourceNodeId: nodeId, naturalWidth, naturalHeight });
    return false;
  }

  addGenerationReference(node, url) {
    if (!url) return;
    const data = this.ensureGenerationData(node);
    data.localReferences = [...new Set([...(data.localReferences || []), url])];
    this.refreshGenerationNode(node);
    void this.fitGenerationRatioToFirstImage(node.id, { automatic: true });
    this.scheduleHistory();
  }

  applyImageGenerationSettings(node, meta = {}) {
    const data = this.ensureGenerationData(node);
    const request = meta.request || meta.run?.node || {};
    Object.assign(data, this.getGenerationSettings({
      ...GENERATION_DEFAULTS,
      ...request,
      platformId: request.platformId || meta.platformId || '',
      platform: request.platform || meta.platform || '',
      model: request.model || meta.model || '',
    }));
    data.ratioManuallySet = Boolean(request.ratio);
    if (this.hasConnectedTextInput(node)) data.prompt = '';
    else data.prompt = meta.prompt || data.prompt || '';
    this.reconcilePlatformData(data, 'image');
  }

  openGenerationParams(id) {
    const node = this.nodes.get(id);
    if (!isGenerationNode(node)) return;
    if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) this.selectNode(id);
    this.openGenerationParamsNodeId = id;
    this.forceOpenGenerationParams = true;
    this.closeGenerationMenu();
    this.updateParamPanels();
  }

  getIdleGenerationSize(imageWidth, imageHeight, currentWidth) {
    const ratio = Math.max(1, Number(imageWidth)) / Math.max(1, Number(imageHeight));
    const width = currentWidth != null
      ? Math.max(1, Number(currentWidth) || NODE_W)
      : this.getGenerationImageMinWidth(ratio);
    return { width, height: width / ratio, ratio };
  }

  applyIdleImageRatio(node, dataUrl) {
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => {
        if (image.naturalWidth > 0 && image.naturalHeight > 0) {
          const size = this.getIdleGenerationSize(image.naturalWidth, image.naturalHeight, node.w);
          node.data.idleImageRatio = size.ratio;
          node.data.idleImageWidth = image.naturalWidth;
          node.data.idleImageHeight = image.naturalHeight;
          node.w = size.width;
          node.h = size.height;
        }
        resolve();
      };
      image.onerror = () => resolve();
      image.src = dataUrl;
    });
  }

  readImageFile(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  async prepareGenerationImageFile(file, persist = true) {
    const dataUrl = await this.readImageFile(file);
    if (!dataUrl) return null;
    const dimensions = await new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve({ width: 0, height: 0 });
      image.src = dataUrl;
    });
    const url = persist ? await this.state.persistAsset?.(dataUrl, 'input', file.name) || dataUrl : dataUrl;
    return { url, dataUrl, name: file.name, ...dimensions };
  }

  async persistGenerationImage(id, image) {
    if (!image?.dataUrl) return;
    const url = await this.state.persistAsset?.(image.dataUrl, 'input', image.name) || image.url;
    const node = this.nodes.get(id);
    if (!node || node.data?.image !== image.url) return;
    node.data.image = url;
    this.refreshGenerationNode(node);
    await this.state.saveProject?.();
  }

  setGenerationNodeImage(id, image, replaceResults = false) {
    const node = this.nodes.get(id);
    if (!node || !isGenerationNode(node) || !image?.url) return false;
    const data = this.ensureGenerationData(node);
    const hadImage = Boolean(data.image);
    if (replaceResults) {
      data.status = 'idle';
      data.results = [];
      data.selectedResultIndex = -1;
      data.error = '';
      data.elapsed = 0;
    }
    data.image = image.url;
    // 新图片使用默认显示尺寸，更新现有图片时保持宽度
    const size = this.getIdleGenerationSize(image.width, image.height, hadImage ? node.w : undefined);
    data.idleImageRatio = size.ratio;
    data.idleImageWidth = image.width;
    data.idleImageHeight = image.height;
    node.w = size.width;
    node.h = size.height;
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    return true;
  }

  async setGenerationNodeImageFromFile(id, file, replaceResults = false) {
    const image = await this.prepareGenerationImageFile(file);
    return this.setGenerationNodeImage(id, image, replaceResults);
  }

  ensureGenerationData(node) {
    node.data ||= {};
    Object.assign(node.data, { ...GENERATION_DEFAULTS, ...node.data });
    node.data.count = Number(node.data.count) || 1;
    node.data.results = Array.isArray(node.data.results) ? node.data.results : [];
    return node.data;
  }

  clearGenerationParameters(data) {
    data.prompt = '';
    data.localReferences = [];
    data.localRedraw = null;
    data.model = '';
    data.platformId = '';
  }

  hasGenerationContent(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node || !isGenerationNode(node)) return false;
    const prompt = this.getGenerationPrompt(node);
    const inputs = this.getGenerationInputs(node);
    const hasText = String(prompt).trim().length > 0;
    const hasImage = inputs.some((input) => input.kind === 'image' && input.value);
    return hasText || hasImage;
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

  getGenerationDisplayRatio(node) {
    const result = node.data.results?.find((item) => item?.url && Number(item.width) > 0 && Number(item.height) > 0);
    return result ? Number(result.width) / Number(result.height) : this.getGenerationRatio(node);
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
    if (data.layerOutput && data.ratio === '自定义') {
      const ratioW = Math.max(1, Number(data.customRatioWidth) || 1);
      const ratioH = Math.max(1, Number(data.customRatioHeight) || 1);
      const { longSide, pixelLimit } = GENERATION_RESOLUTION_LIMITS[resolution];
      const scale = Math.min(longSide / Math.max(ratioW, ratioH), Math.sqrt(pixelLimit / (ratioW * ratioH)));
      width = Math.max(16, Math.floor(ratioW * scale / 16) * 16);
      height = Math.max(16, Math.floor(ratioH * scale / 16) * 16);
    } else if (fixedSize) {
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

  fitGenerationRatioToFirstImage(id, { automatic = false } = {}) {
    const node = this.nodes.get(id);
    const input = node && this.getGenerationInputs(node).find((item) => item.kind === 'image' && item.value);
    if (!node || !input || (automatic && node.data?.ratioManuallySet)) return Promise.resolve(false);
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => {
        const parts = this.ratioPartsFromDimensions(image.naturalWidth, image.naturalHeight);
        const data = this.ensureGenerationData(node);
        if (automatic && data.ratioManuallySet) { resolve(false); return; }
        data.ratioManuallySet = !automatic;
        data.fitImage = true;
        data.ratio = '自定义';
        data.customRatioWidth = parts.width;
        data.customRatioHeight = parts.height;
        this.calculateGenerationSize(node);
        if (!automatic) this.rememberGenerationRatio(data);
        this.refreshGenerationNode(node);
        this.scheduleHistory();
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

  getGenerationImageMinWidth(ratio) {
    if (ratio > 1) return NODE_W;
    const longSideWidth = GENERATION_MIN_LONG_SIDE * Math.min(1, ratio);
    const shortSideWidth = GENERATION_MIN_SHORT_SIDE * Math.max(1, ratio);
    return Math.max(longSideWidth, shortSideWidth);
  }

  getGenerationSingleMinWidth(ratio) {
    return this.getGenerationImageMinWidth(ratio);
  }

  getGenerationLayoutCount(node) {
    return node.data.results?.length || Math.max(1, Number(node.data.count) || 1);
  }

  getGenerationMultiMinWidth(node, ratio) {
    const resultCount = this.getGenerationLayoutCount(node);
    const rows = Math.ceil(resultCount / GENERATION_MULTI_COLUMNS);
    const minShortSide = rows > 1 ? 320 : GENERATION_MIN_SHORT_SIDE;
    const verticalSpace = 24 + (rows - 1) * 8;
    const widthForHeight = (height) => GENERATION_MULTI_GRID_HORIZONTAL_SPACE
      + (height - verticalSpace) * GENERATION_MULTI_COLUMNS * ratio / rows;
    return Math.max(
      minShortSide,
      widthForHeight(minShortSide),
      Math.min(GENERATION_MIN_LONG_SIDE, widthForHeight(GENERATION_MIN_LONG_SIDE)),
    );
  }

  getGenerationHeight(node, width, ratio, layout) {
    const resultCount = this.getGenerationLayoutCount(node);
    if (resultCount > 1) {
      const tileWidth = Math.max(0, width - 2 - GENERATION_MULTI_GRID_HORIZONTAL_SPACE) / GENERATION_MULTI_COLUMNS;
      const rows = Math.ceil(resultCount / GENERATION_MULTI_COLUMNS);
      return 2 + rows * (tileWidth / ratio) + (rows - 1) * 8;
    }
    return width / ratio;
  }

  applyGenerationRatio(node, { refresh = true } = {}) {
    if (!node || !isGenerationNode(node)) return;
    const data = this.ensureGenerationData(node);
    const isMulti = this.getGenerationLayoutCount(node) > 1;
    const ratio = this.getGenerationDisplayRatio(node);
    const targetWidth = Math.max(1, Number(data.generationDisplayWidth)
      || (isMulti ? this.getGenerationMultiMinWidth(node, ratio) : this.getGenerationSingleMinWidth(ratio)));
    node.w = targetWidth;
    node.h = this.getGenerationHeight(node, targetWidth, ratio);
    if (!refresh) return;
    if (node.container) {
      node.container.style.width = `${node.w}px`;
      node.container.style.height = `${node.h}px`;
    }
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  hasConnectedTextInput(node, incomingByNode) {
    return Boolean(node && this.getGenerationInputs(node, incomingByNode).some((input) => input.kind === 'text'));
  }

  groupMemberOutputs(group, consumerId) {
    if (!isGroupNode(group)) return [];
    const outputs = [];
    for (const raw of memberIdsOf(group.data)) {
      const member = this.nodes.get(Number(raw));
      if (!member || member.id === group.id || member.id === Number(consumerId)) continue;
      if (member.type === 'text') {
        const value = [member.data.text, member.data.prompt].map((item) => String(item || '')).find((item) => item.trim()) || '';
        if (!value.trim()) continue;
        outputs.push({ id: member.id, originId: group.id, key: `${member.id}:text`, kind: 'text', value });
        continue;
      }
      if (!isGenerationNode(member)) continue;
      const generated = (member.data.results || []).filter((result) => result?.status === 'success' && result.url);
      if (generated.length) {
        generated.forEach((result, index) => outputs.push({ id: member.id, originId: group.id, key: `${member.id}:image:${result.id || index}`, kind: 'image', value: result.url }));
      } else if (member.data.image) {
        outputs.push({ id: member.id, originId: group.id, key: `${member.id}:image`, kind: 'image', value: member.data.image });
      }
    }
    return outputs;
  }

  emptyGroupInputNotice(node, incomingByNode) {
    const sources = this.state.connectionManager?.getIncomingSources(node?.id, incomingByNode) || [];
    return sources.some((source) => source.type === 'group' && !this.groupMemberOutputs(source, node.id).length)
      ? '群组没有可输出的文本或图片'
      : '';
  }

  renderCollectionBody(node) {
    return `<div class="canvas-collection-content"><span class="canvas-container-title">${escapeHtml(node.data.label || '收纳')}</span><button class="canvas-collection-toggle" type="button" aria-label="${node.data.collapsed ? '展开' : '折叠'}" title="${node.data.collapsed ? '展开' : '折叠'}" aria-expanded="${!node.data.collapsed}">${this.inlineIcon(node.data.collapsed ? 'unfoldDown' : 'foldUp')}</button></div>`;
  }

  renderGroupBody(node) {
    const count = memberIdsOf(node.data).length;
    return `<div class="canvas-node-content canvas-preview-node-content canvas-group-content">
      <div class="preview-node-header">
        <div class="preview-node-title-group"><span class="preview-node-title canvas-container-title">${escapeHtml(node.data.label || '群组')}</span><span class="preview-node-count">${count}</span></div>
      </div>${count ? '' : '<div class="canvas-group-empty">拖入节点到群组</div>'}
    </div>`;
  }

  startContainerRename(id) {
    const node = this.nodes.get(id);
    if (!isContainerNode(node)) return;
    const title = node.container?.querySelector('.canvas-container-title');
    if (!title) return;
    const input = document.createElement('input');
    input.className = 'canvas-container-title-input';
    input.type = 'text';
    input.maxLength = 60;
    input.setAttribute('aria-label', '重命名标题');
    input.value = node.data.label || (node.type === 'group' ? '群组' : '收纳');
    const syncWidth = () => {
      if (CSS.supports?.('field-sizing', 'content')) return;
      const units = [...(input.value || ' ')].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 127 ? 2 : 1.05), 0);
      input.style.width = `${Math.max(26, Math.min(210, Math.ceil(units * 7.2) + 4))}px`;
    };
    syncWidth();
    input.addEventListener('input', syncWidth);
    input.addEventListener('pointerdown', (event) => event.stopPropagation());
    input.addEventListener('click', (event) => event.stopPropagation());
    const commitOnOutside = (event) => {
      if (!input.contains(event.target)) input.blur();
    };
    document.addEventListener('pointerdown', commitOnOutside, true);
    let cancelled = false;
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        cancelled = event.key === 'Escape';
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      document.removeEventListener('pointerdown', commitOnOutside, true);
      const fallback = node.type === 'group' ? '群组' : '收纳';
      const label = input.value.trim() || fallback;
      if (!cancelled && label !== (node.data.label || fallback)) {
        node.data.label = label;
        this.scheduleHistory();
        void this.state.saveProject?.(true);
      }
      if (node.container?.contains(input)) {
        title.textContent = node.data.label || fallback;
        input.replaceWith(title);
        const count = memberIdsOf(node.data).length;
        node.container.setAttribute('aria-label', `${title.textContent}，${count} 个节点${node.type === 'collection' ? `，${node.data.collapsed ? '已折叠' : '已展开'}` : ''}`);
      }
    }, { once: true });
    title.replaceWith(input);
    input.focus();
    input.select();
  }

  // 折叠只藏画布交互。生成仍走真实连线，不跳过收纳里的节点。
  getGenerationInputs(node, incomingByNode) {
    const sources = this.state.connectionManager?.getIncomingSources(node.id, incomingByNode) || [];
    const layer = node.data.layerOutput;
    if (layer) {
      const splitNode = sources.find((source) => {
        const split = source.type === LAYER_SPLIT_TYPE && source.data.layerSplit;
        if (!split) return false;
        const reference = layer.referenceUrl || node.data.localReferences?.[0];
        if (layer.cropped || layer.referenceCount === 2) {
          if (!reference || !split.references?.includes(reference)) return false;
        }
        if (layer.cropped) return true;
        if (layer.sourceUrl ? split.sourceUrl !== layer.sourceUrl : !split.childIds?.includes(node.id)) return false;
        return this.state.connectionManager.getIncomingSources(source.id, incomingByNode)
          .some((original) => imageNodeHasSource(original, split.sourceUrl));
      });
      if (!splitNode) return [];
      const inputs = [];
      if (!layer.cropped) inputs.push({ id: splitNode.id, key: `${splitNode.id}:image`, value: splitNode.data.layerSplit.sourceUrl });
      if (layer.cropped || layer.referenceCount === 2) {
        inputs.push({ id: 'local:0', key: 'local:0', value: layer.referenceUrl || node.data.localReferences[0] });
      }
      return inputs.map((input, index) => ({ ...input, kind: 'image', index: index + 1, label: `图片${index + 1}` }));
    }
    const localReferences = (node.data.localReferences || []).map((value, index) => ({ id: `local:${index}`, key: `local:${index}`, kind: 'image', value, position: index }));
    const inputs = [];
    const byKey = new Map();
    const add = (input) => {
      if (!input || !isSafeGenerationInputId(input.id)) return;
      const prev = byKey.get(input.key);
      if (prev) {
        if (input.originId != null && input.originId !== input.id) prev.originId = input.originId;
        return;
      }
      byKey.set(input.key, input);
      inputs.push(input);
    };
    for (const source of sources) {
      if (source.type === 'group') {
        this.groupMemberOutputs(source, node.id).forEach(add);
        continue;
      }
      if (source.type === 'text') {
        add({ id: source.id, originId: source.id, key: `${source.id}:text`, kind: 'text', value: source.data.text || source.data.prompt || '' });
        continue;
      }
      if (source.type === LAYER_SPLIT_TYPE) {
        const value = source.data.layerSplit?.sourceUrl;
        if (value) add({ id: source.id, originId: source.id, key: `${source.id}:image`, kind: 'image', value });
        continue;
      }
      const generated = isGenerationNode(source)
        ? (source.data.results || []).filter((result) => result?.status === 'success' && result.url)
        : [];
      if (generated.length) generated.forEach((result, index) => add({ id: source.id, originId: source.id, key: `${source.id}:image:${result.id || index}`, kind: 'image', value: result.url }));
      else if (source.data.image) add({ id: source.id, originId: source.id, key: `${source.id}:image`, kind: 'image', value: source.data.image });
    }
    localReferences.forEach(add);
    const inputOrder = Array.isArray(node.data.inputOrder) ? node.data.inputOrder : [];
    const positions = new Map(inputOrder.map((key, index) => [String(key), index]));
    const ordered = inputs
      .map((input, index) => ({ ...input, position: positions.get(input.key) ?? positions.size + index }))
      .sort((a, b) => Number(a.kind === 'image') - Number(b.kind === 'image') || a.position - b.position);
    let textIndex = 0;
    let imageIndex = 0;
    return ordered.map(({ position, ...input }) => {
      const index = input.kind === 'text' ? ++textIndex : ++imageIndex;
      return { ...input, index, label: `${input.kind === 'text' ? '文本' : '图片'}${index}` };
    });
  }

  commitGenerationInputOrder(id, list) {
    const node = this.nodes.get(id);
    if (!node || node.data.layerOutput || (!isGenerationNode(node) && node.type !== 'text') || !list) return false;
    const inputs = this.getGenerationInputs(node);
    const visibleKeys = Array.from(list.querySelectorAll('.generation-input-item')).map((item) => item.dataset.inputKey);
    const visibleSet = new Set(visibleKeys);
    const nextOrder = [...visibleKeys, ...inputs.map((input) => input.key).filter((key) => !visibleSet.has(key))];
    const changed = nextOrder.some((key, index) => key !== inputs[index]?.key);
    if (changed) {
      node.data.inputOrder = nextOrder;
      this.scheduleHistory();
    }
    return changed;
  }

  removeGenerationInput(id, key) {
    if (!String(key).startsWith('local:')) return;
    const node = this.nodes.get(id);
    if (!node || node.data.layerOutput) return;
    node.data.localReferences?.splice(Number(String(key).slice(6)), 1);
    this.refreshGenerationNode(node);
    this.scheduleHistory();
  }

  getGenerationPrompt(node) {
    const inputs = this.getGenerationInputs(node);
    const textPrompt = inputs.filter((input) => input.kind === 'text').map((input) => input.value);
    return [...textPrompt, ...(textPrompt.length ? [] : [node.data.prompt])]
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
    if (data.ratio !== '自动') return null;
    const images = await this.loadGenerationImageDimensions(node);
    return resolveAutomaticRatio(this.getGenerationPrompt(node), images);
  }

  renderTextParamGroup(node, menu, label) {
    const isOpen = this.openTextMenu === `${node.id}:${menu}`;
    const platformOptions = this.platformsForKind('text').map((platform) => ({ value: platform.id, label: platform.name }));
    const modelOptions = this.platformModels(node.data.platformId, 'text').map((model) => ({ value: model, label: this.platforms.modelDisplayName(node.data.platformId, model) }));
    const options = menu === 'platform' ? platformOptions : modelOptions;
    const key = menu === 'platform' ? 'platformId' : 'model';
    const current = node.data[key];
    const items = options.length
      ? options.map(({ value, label: optionLabel }) => `<button class="text-node-param-option${current === value ? ' is-selected' : ''}" type="button" data-text-key="${key}" data-text-value="${escapeHtml(value)}"><span>${escapeHtml(optionLabel)}</span><span class="generation-option-dot${current === value ? ' is-visible' : ''}"></span></button>`).join('')
      : '<button class="text-node-param-option" type="button" disabled><span>暂无可用配置</span></button>';
    return `
      <div class="text-node-param-group">
        <button class="text-node-param-btn" type="button" data-text-menu="${menu}" aria-expanded="${isOpen}"><span class="canvas-node-icon">${this.inlineIcon(menu)}</span><span>${escapeHtml(label)}</span></button>
        ${isOpen ? `<div class="text-node-param-menu">${items}</div>` : ''}
      </div>
    `;
  }

  closeTextMenu() {
    if (!this.openTextMenu) return;
    this.openTextMenu = null;
    for (const root of [this.layer, this.generationFullscreen?.overlay]) {
      root?.querySelectorAll('.text-node-param-menu').forEach((menu) => menu.remove());
    }
  }

  toggleTextMenu(id, menu) {
    this.openTextMenu = this.openTextMenu === `${id}:${menu}` ? null : `${id}:${menu}`;
    const node = this.nodes.get(id);
    if (node) {
      this.refreshNode(node);
      // 文本节点菜单打开后定位到当前选中项
      if (this.openTextMenu) {
        requestAnimationFrame(() => {
          const menu = this.getGenerationPanelRoot(node)?.querySelector('.text-node-param-menu');
          const selected = menu?.querySelector('.is-selected');
          if (selected && menu) {
            const menuRect = menu.getBoundingClientRect();
            const selectedRect = selected.getBoundingClientRect();
            if (selectedRect.top < menuRect.top || selectedRect.bottom > menuRect.bottom) {
              selected.scrollIntoView({ block: 'nearest', behavior: 'auto' });
            }
          }
        });
      }
    }
  }

  toggleTextParams(id) {
    const node = this.nodes.get(id);
    if (!node || node.type !== 'text') return;
    if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) this.selectNode(id);
    const willOpen = this.openTextParamsNodeId !== id;
    this.openTextParamsNodeId = this.openTextParamsNodeId === id ? null : id;
    if (willOpen && node.data.textError) {
      node.data.textError = '';
    }
    this.closeTextMenu();
    this.updateParamPanels();
  }

  setTextOption(id, key, value) {
    const node = this.nodes.get(id);
    if (!node) return;
    if (key === 'platformId') {
      const platform = this.platformById(value);
      if (!platform) return;
      node.data.platformId = platform.id;
      node.data.platform = platform.name;
      node.data.model = this.platformModels(platform.id, 'text')[0] || '';
    } else {
      node.data[key] = value;
    }
    const { platformId, model } = node.data;
    node.modelSelectionNotice = '';
    this.saveRecentNodeSettings('text', { platformId, model });
    this.openTextMenu = null;
    this.refreshNode(node);
    this.scheduleHistory();
  }

  getGenerationSettings(data) {
    return Object.fromEntries(GENERATION_SETTING_KEYS.map((key) => [key, data[key]]));
  }

  getNewNodeSettings(kind) {
    const preference = this.modelPreferences[kind] || {};
    const recent = preference.rememberSelection ? this.readRecentNodeSettings()[kind] : null;
    const requestedPlatformId = recent?.platformId || preference.platformId;
    const requestedModel = recent?.platformId ? recent.model : preference.modelId;
    const validSelection = (platformId, model) => this.platformModels(platformId, kind).includes(model);
    const useFixedModel = !validSelection(requestedPlatformId, requestedModel)
      && validSelection(preference.platformId, preference.modelId);
    const platformId = useFixedModel ? preference.platformId : requestedPlatformId;
    const preferred = this.platformById(platformId);
    const platform = this.platformModels(platformId, kind).length ? preferred : this.fallbackPlatform(kind);
    const models = platform ? this.platformModels(platform.id, kind) : [];
    const selectedModel = useFixedModel ? preference.modelId : requestedModel;
    const model = platform?.id === platformId && models.includes(selectedModel) ? selectedModel : models[0] || '';
    const selection = { platformId: platform?.id || '', platform: platform?.name || '', model };
    if (model && (requestedPlatformId || requestedModel) && !validSelection(requestedPlatformId, requestedModel)) {
      selection.modelSelectionNotice = `原模型已失效，已改用 ${platform.name} 的 ${this.platforms.modelDisplayName(platform.id, model)}`;
    }
    if (kind === 'text') return { ...TEXT_DEFAULTS, ...selection };
    const { count, quality, resolution, ratio, background, alignTo16 } = { ...GENERATION_DEFAULTS, ...preference, ...recent };
    const data = { ...GENERATION_DEFAULTS, count, quality, resolution, ratio, background, alignTo16, ...selection };
    if (ratio === '自定义' && recent) {
      for (const key of ['customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight']) {
        data[key] = recent[key] ?? data[key];
      }
    } else {
      if (ratio !== '自动') [data.customRatioWidth, data.customRatioHeight] = ratio.split(':').map(Number);
      this.calculateGenerationSize({ data });
    }
    data.ratioManuallySet = ratio !== '自动' && (Boolean(recent?.ratio) || preference.rememberSelection === false || ratio !== GENERATION_DEFAULTS.ratio);
    if (this.platforms.imageCapabilities(data).background === false) data.background = 'opaque';
    return data;
  }

  readRecentNodeSettings() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.recentNodeSettings)) || {};
    } catch {
      return {};
    }
  }

  saveRecentNodeSettings(kind, settings) {
    try {
      const recent = this.readRecentNodeSettings();
      localStorage.setItem(STORAGE_KEYS.recentNodeSettings, JSON.stringify({ ...recent, [kind]: { ...recent[kind], ...settings } }));
    } catch {
      // 本地存储不可用时仍可使用固定设置。
    }
  }

  rememberGenerationRatio({ ratio, customRatioWidth, customRatioHeight, customWidth, customHeight }) {
    this.saveRecentNodeSettings('image', { ratio, customRatioWidth, customRatioHeight, customWidth, customHeight });
  }

  nativeRedrawPrompt(prompt) {
    const header = LOCAL_REDRAW_PROMPT.split('\n')[0];
    return prompt.startsWith(header)
      ? `对输入图像进行局部重绘。第一张参考图是原图，独立蒙版中的透明区域需要重绘，不透明区域保持原图不变。${prompt.slice(header.length)}`
      : prompt;
  }

  nodeModelNotice(node) {
    if (this.apiSettings.pending) return '';
    const configError = node.type === 'text' ? this.textConfigError(node.data) : this.generationConfigError(node.data);
    return configError || node.modelSelectionNotice || '';
  }

  renderGenerationInputs(node) {
    const inputs = this.getGenerationInputs(node);
    const notice = [
      this.nodeModelNotice(node),
      this.emptyGroupInputNotice(node),
      node.data.backgroundNotice,
    ].filter(Boolean).join('。');
    if (!inputs.length) {
      return notice
        ? `<span class="generation-group-empty">${escapeHtml(notice)}</span>`
        : '<span class="generation-input-empty">连接文本或图片节点作为输入来源</span>';
    }
    const items = inputs.map((input) => `
      <div class="generation-input-item" data-source-id="${input.id}" data-input-key="${escapeHtml(input.key)}" data-input-kind="${input.kind}" aria-label="${escapeHtml(input.label)}">
        <div class="generation-input-preview generation-input-${input.kind}">
          ${input.kind === 'text'
            ? this.inlineIcon('textInput')
            : input.value
              ? `<img ${canvasImageAttributes(input.value, `reference:${input.originId ?? input.id}:${input.value}`)} alt="" draggable="false" onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}">`
              : this.inlineIcon('preview')}
        </div>
        <span class="generation-input-badge">
          <span class="generation-input-index">${input.index}</span>
          ${node.data.layerOutput ? '' : `<button class="generation-input-remove" type="button" data-source-id="${input.id}" data-origin-id="${escapeHtml(String(input.originId ?? input.id))}" data-input-key="${escapeHtml(input.key)}" aria-label="删除${escapeHtml(input.label)}">${this.inlineIcon('close')}</button>`}
        </span>
        <span class="generation-input-label">${escapeHtml(input.label)}</span>
      </div>
    `).join('');
    return notice ? `${items}<span class="generation-group-empty">${escapeHtml(notice)}</span>` : items;
  }

  renderGenerationMenu(node, menu) {
    const data = this.ensureGenerationData(node);
    const option = (key, value, label) => generationParamOption(key, value, label, String(data[key]) === String(value));

    if (menu === 'platform') {
      const platforms = this.platformsForKind('image');
      return platforms.length
      ? platforms.map((platform) => option('platformId', platform.id, platform.name)).join('')
      : '<button class="generation-param-option" type="button" disabled><span class="generation-option-label">暂无 API 平台</span></button>';
    }
    if (menu === 'model') {
      const models = this.platformModels(data.platformId, 'image');
      return models.length
        ? models.map((value) => option('model', value, this.platforms.modelDisplayName(data.platformId, value))).join('')
        : '<button class="generation-param-option" type="button" disabled><span class="generation-option-label">暂无生图模型</span></button>';
    }
    if (menu === 'count') return generationCountMenu(data);
    if (menu !== 'resolution') return '';
    const hasImageInput = this.getGenerationInputs(node).some((input) => input.kind === 'image' && input.value);
    return generationResolutionMenu(data, `
        <div class="generation-ratio-custom-row">
          <button class="generation-fit-image${data.fitImage ? ' is-selected' : ''}" type="button" ${hasImageInput ? '' : 'disabled title="请先连接图片节点"'}>适配图片</button>
          <div class="generation-custom-ratio" aria-label="自定义比例">
            <input class="generation-param-input" type="number" min="1" data-key="customRatioWidth" value="${Math.max(1, Number(data.customRatioWidth) || 1)}">
            <span>:</span>
            <input class="generation-param-input" type="number" min="1" data-key="customRatioHeight" value="${Math.max(1, Number(data.customRatioHeight) || 1)}">
          </div>
        </div>
      `, `<div class="generation-custom-size-heading">
        <span>自定义尺寸</span>
        <span class="generation-align-control">16倍数对齐 <button class="generation-param-toggle${data.alignTo16 ? ' is-on' : ''}" type="button" data-key="alignTo16" data-value="${!data.alignTo16}" aria-pressed="${data.alignTo16}"><span></span></button></span>
      </div>
      <div class="generation-custom-size">
        <label><span>W</span><input class="generation-param-input" type="number" min="16" step="${data.alignTo16 ? 16 : 1}" data-key="customWidth" value="${Math.max(1, Number(data.customWidth) || 1)}"></label>
        <label><span>H</span><input class="generation-param-input" type="number" min="16" step="${data.alignTo16 ? 16 : 1}" data-key="customHeight" value="${Math.max(1, Number(data.customHeight) || 1)}"></label>
      </div>
    `);
  }

  renderGenerationParamGroup(node, menu, icon, label) {
    const isOpen = this.openGenerationMenu === `${node.id}:${menu}`;
    return `
      <div class="generation-param-group">
        <button class="generation-param-trigger" type="button" data-menu="${menu}" aria-expanded="${isOpen}" title="${escapeHtml(label)}">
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

  renderGenerationTile(result, fallbackStatus, elapsed, index = 0, selected = false) {
    const status = result?.status || fallbackStatus;
    const time = this.formatGenerationElapsed(result?.elapsed ?? elapsed);
    const showBadge = status === 'generating' || readSetting('showGenerationTime');
    const badge = showBadge ? `<span class="generation-time-badge ${status === 'generating' ? 'is-generating' : 'is-complete'}">${time}</span>` : '';
    if (status === 'generating') {
      const loader = `<span class="generation-loader-boxes" aria-hidden="true">${Array.from({ length: 4 }, () => '<span class="generation-loader-box"><span></span><span></span><span></span><span></span></span>').join('')}</span>`;
      return `<div class="generation-result-tile generation-tile-generating">${badge}${loader}<span class="generation-progress-label">图片生成中</span></div>`;
    }
    if (status === 'success') {
      const width = Number(result?.width) || 0;
      const height = Number(result?.height) || 0;
      const resolution = width && height ? `${width} × ${height}` : '';
      const image = result?.url ? `<img ${canvasImageAttributes(result.url, `result:${result.id || result.url}`, width, height)} alt="生成结果" draggable="false" data-result-index="${index}"${width && height ? ` width="${width}" height="${height}"` : ''} onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}">` : '<span class="generation-result-placeholder"></span>';
      return `<div class="generation-result-tile generation-tile-success${selected ? ' is-selected' : ''}" data-result-index="${index}">${image}<span class="generation-result-resolution">${resolution}</span>${badge}<button class="generation-result-delete" type="button" data-result-index="${index}" aria-label="删除图片" title="删除图片">${this.inlineIcon('template-delete')}</button></div>`;
    }
      return `<div class="generation-result-tile generation-tile-error">${badge}<span class="generation-error-content"><span class="generation-error-text">${escapeHtml(result?.error || '上游生图接口错误，请重试')}</span><button class="generation-error-copy" type="button" data-error-text="${escapeHtml(result?.error || '上游生图接口错误，请重试')}" aria-label="复制失败原因" title="复制失败原因">${this.inlineIcon('template-copy')}</button></span></div>`;
  }

  renderGenerationBody(node) {
    const data = this.ensureGenerationData(node);
    const hasConnectedText = this.hasConnectedTextInput(node);
    const promptEmptyClass = hasConnectedText || !data.prompt?.trim() ? ' is-empty' : '';
    const ratioLabel = data.ratio === '自定义' ? `${data.customRatioWidth}:${data.customRatioHeight}` : data.ratio;
    let stage;
    if (data.status === 'idle') {
      const hasImage = Boolean(data.image);
      const idleWidth = numericAttr(data.idleImageWidth, 0);
      const idleHeight = numericAttr(data.idleImageHeight, 0);
      const hasIdleSize = idleWidth > 0 && idleHeight > 0;
      const idleResolution = hasIdleSize ? `${idleWidth} × ${idleHeight}` : '';
      stage = `<div class="generation-idle-shell${hasImage ? ' has-image' : ''}">${hasImage
        ? `<div class="generation-idle-preview generation-tile-success"><img ${canvasImageAttributes(data.image, `idle:${data.image}`, idleWidth, idleHeight)} alt="上传图片" draggable="false"${hasIdleSize ? ` width="${idleWidth}" height="${idleHeight}"` : ''} onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}"><span class="generation-result-resolution">${idleResolution}</span><button class="generation-idle-image-remove" type="button" aria-label="删除图片" title="删除图片">${this.inlineIcon('template-delete')}</button></div>`
        : `<div class="generation-idle-inner"><span class="generation-idle-icon">${this.inlineIcon('aiEdit')}</span><span>${data.layerOutput ? '待生成' : '双击可上传素材，可直接生成'}</span></div>`
      }<input class="generation-idle-file-input" type="file" accept="image/*" hidden></div>`;
    } else if (data.results.length > 1) {
      const results = Array.from({ length: data.results.length }, (_, index) => data.results[index] || null);
      const savedIndex = Number(data.selectedResultIndex);
      const selectedIndex = Number.isInteger(savedIndex) && savedIndex >= 0 && results[savedIndex]?.status === 'success'
        ? savedIndex
        : -1;
      // 不修改 data.selectedResultIndex，只用于渲染
      // getGenerationDisplayRatio 两个分支都做了 Number() 归一，返回值恒为数字，
      // 插入 CSS 变量是安全的（非数字只会得到 NaN，不会逃逸属性）。
      const aspectRatio = this.getGenerationDisplayRatio(node);
      stage = `<div class="generation-multi-grid" style="--tile-aspect-ratio:${aspectRatio}">${results.map((result, index) => this.renderGenerationTile(result, data.status, data.elapsed, index, index === selectedIndex)).join('')}</div>`;
    } else {
      stage = `<div class="generation-single-state">${this.renderGenerationTile(data.results[0], data.status, data.elapsed, 0)}</div>`;
    }

    return `
      <div class="canvas-node-content canvas-gen-node-content">
        ${stage}
        <div class="generation-node-params-panel" data-generation-node-id="${node.id}">
          <div class="generation-panel-top-actions">
            <button class="generation-panel-expand" type="button" aria-label="全屏编辑" title="全屏编辑"${hasConnectedText ? ' style="display:none"' : ''}>${this.inlineIcon('fullscreen')}</button>
          </div>
          <div class="generation-input-list">${this.renderGenerationInputs(node)}</div>
          <div class="generation-prompt-box" style="height:${Number(data.promptHeight) || 120}px">
            <div class="generation-prompt-editor${promptEmptyClass}" contenteditable="${hasConnectedText ? 'false' : 'true'}" data-markdown-source="true" data-placeholder="${hasConnectedText ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供'}">${hasConnectedText ? '' : escapeHtml(data.prompt)}</div>
            <div class="generation-prompt-tools">
              <button class="generation-param-icon-button" type="button" data-action="open-prompt-library" aria-label="提示词模板库" title="提示词模板库"${hasConnectedText ? ' disabled' : ''}>${this.inlineIcon('template')}</button>
              ${this.renderOptimizationButton(node, 'generation-param-icon-button', hasConnectedText)}
            </div>
            <button class="generation-prompt-resize" type="button" aria-label="调整提示词高度"></button>
          </div>
          <div class="generation-params-footer">
            <div class="generation-param-actions">
              ${this.renderGenerationParamGroup(node, 'platform', 'platform', this.platformLabel(data))}
              ${this.renderGenerationParamGroup(node, 'model', 'model', this.modelLabel(data, 'image'))}
              ${this.renderGenerationParamGroup(node, 'resolution', 'resolution', `${data.quality}·${data.resolution}·${ratioLabel}`)}
              ${this.renderGenerationParamGroup(node, 'count', 'count', `${data.count}张·${data.background === 'transparent' ? '透明' : '默认'}`)}
            </div>
            <div class="generation-param-utilities">
              <button class="generation-run-btn generation-panel-run primary-bubble-effect" type="button" aria-label="生成"${data.status === 'generating' || this.generationController?.timers.has(node.id) || !this.hasGenerationContent(node.id) ? ' disabled' : ''}><span>${this.inlineIcon('play')}</span></button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  refreshNode(node) {
    this.renderer.refreshNode(node);
    const parent = this.nodes.get(this.containerParentId(node?.id));
    if (isAutoLayoutGroup(parent) && this.dragging?.parentId !== parent.id) this.layoutGroupMembers(parent.id);
    else if (parent && !isAutoLayoutGroup(parent)) this.fitContainerBounds(parent);
    if (parent && isPreviewNode(node) && this.selectedIds.size === 1 && isContainerNode(this.nodes.get(this.selectedId))) {
      this.updateFloatingToolbar();
    }
  }

  refreshGenerationNode(node) {
    this.refreshNode(node);
    this.updateFloatingToolbar();
  }

  updateGenerationElapsed(node, batchId = node.data?.generationBatchId, previewIds = node.data?.generationPreviewIds || [], elapsed = this.generationController?.generationElapsed(node.data) || 0) {
    node.container?.querySelectorAll('.generation-time-badge.is-generating').forEach((element) => {
      element.textContent = this.formatGenerationElapsed(elapsed);
    });
    previewIds
      .map((id) => this.nodes.get(id))
      .filter(isPreviewNode)
      .forEach((preview) => {
        preview.container?.querySelectorAll('.preview-image-tile.is-generating').forEach((tile) => {
          if (tile.dataset.batchId !== batchId) return;
          tile.querySelectorAll('.generation-time-badge.is-generating').forEach((element) => {
            element.textContent = this.formatGenerationElapsed(elapsed);
          });
        });
      });
  }

  removeGenerationResult(id, index, { refresh = true } = {}) {
    const node = typeof id === 'object' ? id : this.nodes.get(id);
    if (!node) return;
    const data = this.ensureGenerationData(node);
    if (!Number.isInteger(index) || index < 0 || index >= data.results.length) return;
    if (data.results.length <= 1) {
      if (refresh) this.generationController?.clearGenerationTimer(node.id);
      data.status = 'idle';
      data.elapsed = 0;
      data.results = [];
      data.selectedResultIndex = -1;
      data.error = '';
      data.localReferences = []; // 清空本地引用（上传的图片）
      data.localRedraw = null;
      data.inputOrder = []; // 清空输入顺序
      node.w = NODE_W;
      node.h = data.idleImageRatio ? NODE_W / data.idleImageRatio : NODE_H;
    } else {
      data.results.splice(index, 1);
      if (data.selectedResultIndex === index) data.selectedResultIndex = Math.min(index, data.results.length - 1);
      else if (data.selectedResultIndex > index) data.selectedResultIndex -= 1;
      data.status = data.results.some((result) => result.status === 'success') ? 'success' : (data.results[0]?.status || 'idle');
      this.applyGenerationRatio(node, { refresh });
    }
    if (refresh) {
      this.refreshGenerationNode(node);
      this.scheduleHistory();
    }
  }

  async stopGeneration(id) {
    const node = this.nodes.get(Number(id));
    if (!node) return false;
    if (node.type === 'text') return this.clearTextGeneration(node.id);
    if (!isGenerationNode(node)) return false;
    return this.generationController?.stopGeneration(id) || false;
  }

  resumeGenerations() {
    this.generationController?.resumeGenerations();
    this.layerSplit?.resumeGenerations();
  }

  async runGeneration(id) {
    return this.generationController?.runGeneration(id);
  }

  clearTextGeneration(id) {
    const state = this.textGenerationControllers.get(id);
    if (!state) return false;
    clearTimeout(this.textGenerationTimers.get(id));
    this.textGenerationTimers.delete(id);
    state.abort();
    return true;
  }

  async runTextGeneration(id) {
    const node = this.nodes.get(id);
    if (!node || node.type !== 'text') return;
    // [§5.8] 防止重入：若该节点已有文本生成请求在进行中，直接返回（避免重复请求浪费资源、
    // 状态混乱）。用户快速双击"运行"按钮时，第二次点击会被忽略。
    if (this.textGenerationControllers.has(id)) return;
    const button = this.getGenerationPanelRoot(node)?.querySelector('.text-node-run-btn');
    const imageInputs = this.getGenerationInputs(node).filter((input) => input.kind === 'image' && input.value);
    const hasImageInput = imageInputs.length > 0;
    const userPrompt = String(node.data.prompt || '').trim();
    const inputText = this.getGenerationInputs(node)
      .filter((input) => input.kind === 'text')
      .map((input) => input.value);
    const prompt = [...inputText, userPrompt].filter((value) => String(value || '').trim()).join('\n\n');
    const useImageToText = hasImageInput && !prompt;
    const actionLabel = useImageToText ? '图片描述' : '文本生成';
    const endpoint = useImageToText ? '/api/image-to-text' : '/api/generate/text';
    const controller = new AbortController();
    this.textGenerationControllers.set(id, controller);
    try {
      const configError = this.textConfigError(node.data);
      if (configError) throw new Error(configError);
      if (imageInputs.length > MAX_REFERENCE_IMAGES) throw new Error(`参考图最多支持 ${MAX_REFERENCE_IMAGES} 张，当前 ${imageInputs.length} 张，请先移除多余图片`);
      if (prompt.length > 20000) throw new Error('提示词最多支持 20000 字，请先缩短内容');
      if (!hasImageInput && !prompt) throw new Error('请输入文本生成提示词');
      node.data.textError = '';
      // 重试时立即消掉上一次的红色报错，不等请求返回（此路径不重建节点 DOM，故手动移除）
      this.getGenerationPanelRoot(node)?.querySelector('.text-node-run-error:not(.text-node-image-limit-error)')?.remove();
      if (button) {
        button.classList.add('is-loading');
        button.innerHTML = '<span class="text-node-loading-icon" aria-hidden="true"></span>';
        button.setAttribute('aria-busy', 'true');
        button.setAttribute('aria-label', '取消');
      }
      this.textGenerationTimers.set(id, setTimeout(() => {
        if (this.textGenerationControllers.get(id) !== controller) return;
        const currentButton = this.getGenerationPanelRoot(this.nodes.get(id))?.querySelector('.text-node-run-btn');
        if (!currentButton) return;
        currentButton.setAttribute('data-stop-ready', 'true');
        if (!currentButton.matches(':hover')) return;
        currentButton.classList.add('is-stop');
        currentButton.innerHTML = `<span>${this.inlineIcon('stop')}</span>`;
        currentButton.setAttribute('aria-label', '停止');
      }, 15000));

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify(useImageToText
          ? {
              projectId: this.state.projectId,
              platformId: node.data.platformId,
              model: node.data.model,
              imageUrls: imageInputs.map((input) => input.value),
            }
          : {
              projectId: this.state.projectId,
              platformId: node.data.platformId,
              model: node.data.model,
              prompt,
              ...(hasImageInput ? { imageUrls: imageInputs.map((input) => input.value) } : {}),
            }),
      });
      if (!response.ok) throw new Error(await responseErrorMessage(response, `${actionLabel}请求失败（HTTP ${response.status}）`));
      const payload = await response.json().catch(() => ({}));
      if (!payload.success || typeof payload.text !== 'string') throw new Error(`${actionLabel}响应无效`);
      if (!this.nodes.has(id)) return;
      this.setNodeText(id, payload.text);
      
      // 触发成功音效
      if (typeof window.playSuccessSound === 'function') {
        window.playSuccessSound();
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      const current = this.nodes.get(id);
      if (current) {
        current.data.textError = error?.message || '文本生成失败';
        this.refreshNode(current);
      }
    } finally {
      if (this.textGenerationControllers.get(id) === controller) this.textGenerationControllers.delete(id);
      clearTimeout(this.textGenerationTimers.get(id));
      this.textGenerationTimers.delete(id);
      const currentButton = this.getGenerationPanelRoot(this.nodes.get(id))?.querySelector('.text-node-run-btn');
      if (currentButton) {
        currentButton.classList.remove('is-loading', 'is-stop');
        currentButton.innerHTML = `<span>${this.inlineIcon('play')}</span>`;
        currentButton.disabled = false;
        currentButton.removeAttribute('data-stop-ready');
        currentButton.removeAttribute('aria-busy');
        currentButton.setAttribute('aria-label', '运行');
      }
    }
  }





  getGenerationPanelRoot(node) {
    return node && this.generationFullscreen?.node === node ? this.generationFullscreen.overlay : node?.container;
  }

  restoreGenerationPanelForRender(node) {
    if (this.generationFullscreen?.node !== node) return;
    if (node.type === 'text') {
      const content = this.generationFullscreen.overlay.querySelector('.canvas-text-node-content');
      if (content) node.container?.querySelector('.canvas-node-card')?.appendChild(content);
      return;
    }
    const panel = this.generationFullscreen.overlay.querySelector('.generation-node-params-panel');
    if (panel) node.container?.querySelector('.canvas-gen-node-content')?.appendChild(panel);
  }

  portalGenerationPanel(node) {
    if (this.generationFullscreen?.node !== node) return;
    if (node.type === 'text') {
      const content = node.container?.querySelector('.canvas-text-node-content');
      if (content) {
        content.dataset.generationNodeId = String(node.id);
        this.generationFullscreen.overlay.replaceChildren(content);
      }
      return;
    }
    const panel = node.container?.querySelector('.generation-node-params-panel');
    if (!panel) return;
    this.generationFullscreen.overlay.replaceChildren(panel);
    const menu = panel.querySelector('.generation-param-menu');
    if (menu) {
      const rect = menu.getBoundingClientRect();
      const shift = Math.max(16 - rect.left, Math.min(0, window.innerWidth - 16 - rect.right));
      menu.style.transform = `translateX(${shift}px)`;
    }
  }

  toggleGenerationFullscreen(id) {
    const node = this.nodes.get(id);
    if (!node || (node.type !== 'text' && !isGenerationNode(node))) return;
    if (this.generationFullscreen?.node === node) return this.closeGenerationFullscreen();
    this.closeGenerationFullscreen(false);
    if (node.type === 'text') this.finishTextEditing();
    this.closeGenerationMenu();
    this.closeTextMenu();
    this.hideInputTextPreview();
    this.endPromptResize();
    const overlay = document.createElement('div');
    overlay.className = 'generation-fullscreen-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', node.type === 'text' ? '全屏编辑文本' : '图片生成参数');
    overlay.classList.toggle('text-fullscreen-overlay', node.type === 'text');
    document.body.appendChild(overlay);
    this.generationFullscreen = { node, overlay, focusTrap: null, toolbarController: new AbortController() };
    if (node.generationPromptMarkdown) {
      this.generationFullscreen.tiptapEditor = node.generationPromptMarkdown;
      delete node.generationPromptMarkdown;
    }
    // 优化原来由画布层捕获委托；portal 后保留相同入口。
    overlay.addEventListener('pointerdown', (event) => {
      const button = event.target.closest('[data-translation-action]');
      if (!button || button.disabled) return;
      event.preventDefault();
      event.stopPropagation();
      this.runTranslationOptimization(button);
    }, true);
    overlay.addEventListener('pointerdown', (event) => {
      if (event.target === overlay) this.closeGenerationFullscreen();
    });
    this.portalGenerationPanel(node);
    this.generationFullscreen.focusTrap = trapFocus(overlay, { restoreFocus: false });
    const isText = node.type === 'text';
    const editorEl = overlay.querySelector(isText ? '.canvas-text-editor' : '.generation-prompt-editor');
    if (!editorEl) return;
    const contentWrapper = editorEl.closest(isText ? '.canvas-text-wrapper' : '.generation-prompt-box');
    const toolbar = this._createMarkdownToolbar();
    contentWrapper.prepend(toolbar);
    const zoomIndicator = toolbar.querySelector('.markdown-toolbar-zoom');
    const renderZoom = () => {
      editorEl.style.setProperty('--text-editor-zoom', String(this.fullscreenEditorZoom / 100));
      zoomIndicator.textContent = `${this.fullscreenEditorZoom}%`;
    };
    const setZoom = (percent) => {
      if (percent === this.fullscreenEditorZoom) return;
      this.fullscreenEditorZoom = percent;
      renderZoom();
      try {
        localStorage.setItem(STORAGE_KEYS.fullscreenEditorZoom, String(percent));
      } catch {
        // 本地存储不可用时，保留当前页面的缩放。
      }
    };
    renderZoom();
    const { signal } = this.generationFullscreen.toolbarController;
    zoomIndicator.addEventListener('click', () => setZoom(100), { signal });
    overlay.addEventListener('wheel', (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.deltaY) setZoom(Math.max(50, Math.min(200, this.fullscreenEditorZoom + (event.deltaY < 0 ? 10 : -10))));
    }, { passive: false, capture: true, signal });
    this._setFullscreenMarkdownMode('markdown');
    this.updateParamPanels();
  }

  _setFullscreenMarkdownMode(mode, unsupported = false, focus = true) {
    const fullscreen = this.generationFullscreen;
    if (!fullscreen) return;
    const { node, overlay } = fullscreen;
    const isText = node.type === 'text';
    const key = isText ? 'text' : 'prompt';
    const editorEl = overlay.querySelector(isText ? '.canvas-text-editor' : '.generation-prompt-editor');
    if (!editorEl) return;
    if (isText) this.flushTextMarkdown();
    const locked = !isText && this.hasConnectedTextInput(node);
    if (locked) mode = 'source';
    const canRender = !locked && supportsMarkdownWysiwyg(node.data[key]);
    if (mode === 'markdown' && !canRender) mode = 'source';
    unsupported = !locked && (unsupported || (mode === 'source' && !canRender));
    const toolbar = overlay.querySelector('.markdown-toolbar');
    let notice = overlay.querySelector('.markdown-source-notice');
    if (unsupported) {
      if (!notice) {
        notice = document.createElement('div');
        notice.className = 'markdown-source-notice';
        notice.textContent = '包含富文本编辑器不支持的语法，使用 Markdown 源码编辑以保留内容。';
        toolbar?.after(notice);
      }
    } else {
      notice?.remove();
    }
    fullscreen.markdownMode = mode;
    const sourceButton = toolbar?.querySelector('[data-markdown-mode="source"]');
    if (sourceButton) {
      const active = mode === 'source';
      sourceButton.setAttribute('aria-pressed', String(active));
      sourceButton.classList.toggle('is-active', active);
      sourceButton.disabled = locked;
    }
    for (const control of toolbar?.children || []) {
      if (control === sourceButton || control.matches('.markdown-toolbar-zoom')) continue;
      if (control.matches('button')) control.disabled = mode === 'source';
      control.querySelectorAll('button').forEach((button) => { button.disabled = mode === 'source'; });
    }
    toolbar?.querySelectorAll('.markdown-toolbar-dropdown-menu').forEach((menu) => { menu.style.display = 'none'; });
    toolbar?.querySelectorAll('[aria-haspopup]').forEach((button) => { button.setAttribute('aria-expanded', 'false'); });

    if (mode === 'source') {
      if (fullscreen.tiptapEditor) {
        const rich = fullscreen.tiptapEditor;
        fullscreen.tiptapEditor = null;
        rich.unmount();
        fullscreen.suspendedMarkdown = { editor: rich };
        editorEl.replaceChildren();
      }
      if (!isText) {
        if (editorEl.dataset.markdownSource !== 'true') {
          editorEl.dataset.markdownSource = 'true';
          editorEl.textContent = locked ? '' : node.data.prompt || '';
        }
        this.syncGenerationFullscreenPrompt(node, locked);
        if (focus && !locked) editorEl.focus();
        return;
      }
      if (editorEl.dataset.markdownSource !== 'true') {
        if (this.editingTextNodeId === node.id) this.editingTextNodeId = null;
        this.startTextEditing(node.id);
      } else {
        editorEl.focus();
      }
      return;
    }
    if (!fullscreen.tiptapEditor) {
      if (isText) {
        if (this.editingTextNodeId === node.id) this.editingTextNodeId = null;
        node.container.classList.remove('text-editing');
        editorEl.contentEditable = 'false';
        editorEl.dataset.placeholder = '编辑文本';
      } else {
        // Tiptap owns its inner editable element; native prompt handlers stay outside it.
        editorEl.removeAttribute('contenteditable');
        editorEl.dataset.placeholder = '可直接文字生图，或由上游节点提供';
      }
      delete editorEl.dataset.markdownSource;
      delete editorEl.markdownSourceSnapshots;
      editorEl.replaceChildren();
      const value = node.data[key] || '';
      const suspended = fullscreen.suspendedMarkdown;
      let rich = suspended?.editor;
      try {
        if (rich) {
          rich.mount(editorEl);
          if (value !== rich.getSourceMarkdown()) {
            if (!rich.setSourceMarkdown(value, { undoable: true })) {
              throw new Error('Markdown source replacement rejected');
            }
          }
        } else {
          rich = isText ? createMarkdownEditor(editorEl, value, markdown => {
            node.data.text = markdown;
            this.syncOptimizationButton(node);
            this.scheduleHistory();
          }, {
            onUnsupportedPaste: source => this.setNodeText(node.id, source, { undoable: true }),
          }) : this.createGenerationPromptMarkdown(node, editorEl, value);
        }
        fullscreen.tiptapEditor = rich;
        fullscreen.suspendedMarkdown = null;
      } catch (error) {
        // Keep the source editable if parsing, mounting or replacement fails.
        rich?.unmount();
        node.data[key] = value;
        editorEl.replaceChildren();
        console.warn('Unable to resume Markdown editor', error);
        this._setFullscreenMarkdownMode('source', false, focus);
        return;
      }
    }
    if (focus) fullscreen.tiptapEditor.commands.focus();
  }

  createGenerationPromptMarkdown(node, editor, value) {
    return createMarkdownEditor(editor, value, markdown => this.onGenerationPromptInput(node, markdown), {
      onUnsupportedPaste: source => this.setNodePrompt(node.id, source, { undoable: true }),
    });
  }

  destroyInlineGenerationMarkdown(node) {
    node.generationPromptMarkdown?.destroy();
    delete node.generationPromptMarkdown;
  }

  setInlineGenerationSource(node, editor, locked = false) {
    this.destroyInlineGenerationMarkdown(node);
    const value = locked ? '' : String(node.data.prompt ?? '');
    const current = editor.dataset.markdownSource === 'true' ? readMarkdownSource(editor) : null;
    if ((editor.markdownSourceSnapshots?.get(current) ?? current) !== value) {
      editor.textContent = value;
      delete editor.markdownSourceSnapshots;
    }
    editor.dataset.markdownSource = 'true';
    editor.contentEditable = String(!locked);
    editor.dataset.placeholder = locked ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供';
    editor.classList.toggle('is-empty', !value.trim());
  }

  syncInlineGenerationMarkdown(node, editor, locked, open) {
    if (locked) {
      this.setInlineGenerationSource(node, editor, true);
      return;
    }
    const value = String(node.data.prompt ?? '');
    const rich = node.generationPromptMarkdown;
    if (rich) {
      if (!rich.setSourceMarkdown(value)) {
        editor.unsupportedMarkdown = value;
        this.setInlineGenerationSource(node, editor);
      }
      return;
    }
    if (!open || document.activeElement === editor || editor.markdownSourceSnapshots?.size > 1) {
      this.setInlineGenerationSource(node, editor);
      return;
    }
    if (editor.unsupportedMarkdown === value || !supportsMarkdownWysiwyg(value)) {
      editor.unsupportedMarkdown = value;
      this.setInlineGenerationSource(node, editor);
      return;
    }
    delete editor.unsupportedMarkdown;
    delete editor.dataset.markdownSource;
    delete editor.markdownSourceSnapshots;
    editor.removeAttribute('contenteditable');
    editor.dataset.placeholder = '可直接文字生图，或由上游节点提供';
    editor.replaceChildren();
    try {
      node.generationPromptMarkdown = this.createGenerationPromptMarkdown(node, editor, value);
    } catch (error) {
      console.warn('Unable to mount image prompt Markdown editor', error);
      editor.unsupportedMarkdown = value;
      this.setInlineGenerationSource(node, editor);
    }
  }

  syncGenerationFullscreenPrompt(node, locked) {
    const { overlay, tiptapEditor, markdownMode } = this.generationFullscreen;
    if (!markdownMode) return;
    const value = node.data.prompt || '';
    if (tiptapEditor) {
      if (locked || !tiptapEditor.setSourceMarkdown(value)) {
        this._setFullscreenMarkdownMode('source', false, false);
      }
      return;
    }
    const editor = overlay.querySelector('.generation-prompt-editor');
    const source = locked ? '' : value;
    const current = readMarkdownSource(editor);
    if ((editor.markdownSourceSnapshots?.get(current) ?? current) !== source) {
      editor.textContent = source;
      delete editor.markdownSourceSnapshots;
    }
    editor.contentEditable = String(!locked);
    editor.dataset.placeholder = locked ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供';
    editor.classList.toggle('is-empty', !source.trim());
    const sourceButton = overlay.querySelector('[data-markdown-mode="source"]');
    if (sourceButton) sourceButton.disabled = locked;
    if (locked) overlay.querySelector('.markdown-source-notice')?.remove();
  }

  onGenerationPromptInput(node, value) {
    node.data.prompt = value;
    this.syncOptimizationButton(node);
    const button = this.getGenerationPanelRoot(node)?.querySelector('.generation-panel-run');
    if (button) {
      button.disabled = node.data.status === 'generating' || this.generationController?.timers.has(node.id) || !this.hasGenerationContent(node.id);
    }
    this.updateFloatingToolbar();
    this.scheduleHistory(400);
  }

  closeGenerationFullscreen(restoreFocus = true) {
    const fullscreen = this.generationFullscreen;
    if (!fullscreen) return;
    // 嵌套模板库先释放自己的 inert，再释放面板的背景锁。
    this.state.promptTemplateLibrary?.close({ restoreFocus: false });
    this.closeGenerationMenu();
    this.closeTextMenu();
    this.hideInputTextPreview();
    this.flushTextMarkdown();
    fullscreen.toolbarController?.abort();
    if (isGenerationNode(fullscreen.node) && fullscreen.tiptapEditor) {
      fullscreen.node.generationPromptMarkdown = fullscreen.tiptapEditor;
    } else {
      fullscreen.tiptapEditor?.destroy();
    }
    fullscreen.suspendedMarkdown?.editor.destroy();
    fullscreen.overlay.querySelector('.markdown-toolbar')?.remove();
    fullscreen.overlay.querySelector('.markdown-source-notice')?.remove();
    this.restoreGenerationPanelForRender(fullscreen.node);
    if (fullscreen.node.type === 'text') {
      // 恢复节点内的只读渲染
      const container = fullscreen.node.container;
      const staticEditor = container?.querySelector('.canvas-text-editor');
      if (staticEditor) {
        staticEditor.contentEditable = 'false';
        staticEditor.style.removeProperty('--text-editor-zoom');
        delete staticEditor.dataset.markdownSource;
        delete staticEditor.markdownSourceSnapshots;
        staticEditor.dataset.placeholder = '双击全屏编辑文本，可使用LLM生成';
        staticEditor.innerHTML = renderMarkdownReadonly(fullscreen.node.data.text || '');
        staticEditor.classList.toggle('is-empty', !fullscreen.node.data.text?.trim());
      }
      fullscreen.node.container?.classList.remove('text-editing');
      if (this.editingTextNodeId === fullscreen.node.id) this.editingTextNodeId = null;
      this.scheduleHistory();
    } else {
      fullscreen.node.container?.querySelector('.generation-prompt-editor')?.style.removeProperty('--text-editor-zoom');
    }
    fullscreen.focusTrap?.release();
    fullscreen.overlay.remove();
    this.generationFullscreen = null;
    if (fullscreen.node.type === 'text') {
      this.updateParamPanels();
      if (restoreFocus && this.nodes.get(fullscreen.node.id) === fullscreen.node) {
        this.floatingToolbar?.querySelector('[data-action="text-fullscreen"]')?.focus();
      }
      return;
    }
    if (restoreFocus && this.nodes.get(fullscreen.node.id) === fullscreen.node) {
      this.openGenerationParamsNodeId = fullscreen.node.id;
      this.forceOpenGenerationParams = true;
      this.updateParamPanels();
      fullscreen.node.container?.querySelector('.generation-panel-expand')?.focus();
    }
  }

  _createMarkdownToolbar() {
    const toolbar = document.createElement('div');
    toolbar.className = 'markdown-toolbar';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Markdown 编辑工具');
    toolbar.addEventListener('mousedown', event => event.preventDefault());

    // 标题下拉按钮
    const headingBtn = this._toolbarDropdownButton('markdown-heading', '标题', [
      { label: 'H1 一级标题', shortcut: 'Ctrl+1', action: () => this._heading(1) },
      { label: 'H2 二级标题', shortcut: 'Ctrl+2', action: () => this._heading(2) },
      { label: 'H3 三级标题', shortcut: 'Ctrl+3', action: () => this._heading(3) },
      { label: 'H4 四级标题', shortcut: 'Ctrl+4', action: () => this._heading(4) },
      { label: 'H5 五级标题', shortcut: 'Ctrl+5', action: () => this._heading(5) },
      { label: 'H6 六级标题', shortcut: 'Ctrl+6', action: () => this._heading(6) },
      { label: '正文', action: () => this.generationFullscreen?.tiptapEditor?.chain().focus().setParagraph().run() },
    ]);

    // 列表下拉按钮
    const listBtn = this._toolbarDropdownButton('markdown-list', '列表', [
      { label: '无序列表', action: () => {
        const editor = this.generationFullscreen?.tiptapEditor;
        if (editor) toggleMarkdownList(editor, 'bulletList');
      } },
      { label: '有序列表', action: () => {
        const editor = this.generationFullscreen?.tiptapEditor;
        if (editor) toggleMarkdownList(editor, 'orderedList');
      } },
    ]);

    // 粗体按钮
    const boldBtn = this._toolbarButton('markdown-bold', '粗体 Ctrl+B', () => {
      this.generationFullscreen?.tiptapEditor?.chain().focus().toggleBold().run();
    });

    // 变量按钮（行内输入）
    const varBtn = this._toolbarVariableButton();

    const clearBtn = this._toolbarButton('markdown-clear-formatting', '清除格式', () => {
      const editor = this.generationFullscreen?.tiptapEditor;
      if (editor) clearMarkdownFormatting(editor);
    });

    const zoomIndicator = document.createElement('button');
    zoomIndicator.type = 'button';
    zoomIndicator.className = 'markdown-toolbar-zoom';
    zoomIndicator.textContent = '100%';
    zoomIndicator.setAttribute('aria-label', '重置编辑视图缩放为 100%');
    zoomIndicator.title = '点击重置为 100%；Ctrl + 滚轮缩放编辑视图';
    const sourceButton = this._toolbarButton('markdown-source', '源码', () => {
      this._setFullscreenMarkdownMode(this.generationFullscreen.markdownMode === 'source' ? 'markdown' : 'source');
    });
    sourceButton.dataset.markdownMode = 'source';
    sourceButton.setAttribute('aria-pressed', 'false');
    toolbar.append(headingBtn, listBtn, boldBtn, varBtn, clearBtn, sourceButton, zoomIndicator);
    return toolbar;
  }

  _heading(level) {
    const editor = this.generationFullscreen?.tiptapEditor;
    if (editor) toggleMarkdownHeading(editor, level);
  }

  _toolbarDropdownButton(icon, title, items) {
    const wrapper = document.createElement('div');
    wrapper.className = 'markdown-toolbar-dropdown';
    wrapper.style.position = 'relative';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'markdown-toolbar-btn';
    btn.innerHTML = this.inlineIcon(icon) + ' ▾';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');

    const menu = document.createElement('div');
    menu.className = 'markdown-toolbar-dropdown-menu';
    menu.setAttribute('role', 'menu');
    menu.style.cssText = `
      display: none;
      position: absolute;
      top: 100%;
      left: 0;
      margin-top: 4px;
      padding: 4px;
      min-width: 160px;
      background: var(--Panel-solid);
      border: 1px solid var(--Colors-Neutral-Neutral-Alpha-6);
      border-radius: 8px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      z-index: 9999;
    `;

    items.forEach(item => {
      const menuItem = document.createElement('button');
      menuItem.type = 'button';
      menuItem.className = 'markdown-toolbar-dropdown-item';
      menuItem.setAttribute('role', 'menuitem');
      menuItem.style.cssText = `
        display: flex;
        justify-content: space-between;
        align-items: center;
        width: 100%;
        padding: 6px 10px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--Text-Main);
        font-size: 13px;
        text-align: left;
        cursor: pointer;
        transition: background 0.1s;
      `;

      const labelSpan = document.createElement('span');
      labelSpan.textContent = item.label;
      menuItem.appendChild(labelSpan);

      if (item.shortcut) {
        const shortcutSpan = document.createElement('span');
        shortcutSpan.textContent = item.shortcut;
        shortcutSpan.style.cssText = `
          color: var(--Text-Secondary);
          font-size: 11px;
          margin-left: 12px;
        `;
        menuItem.appendChild(shortcutSpan);
      }

      menuItem.addEventListener('mouseenter', () => {
        menuItem.style.background = 'var(--Colors-Neutral-Neutral-Alpha-3)';
      });
      menuItem.addEventListener('mouseleave', () => {
        menuItem.style.background = 'transparent';
      });
      menuItem.addEventListener('click', (e) => {
        e.stopPropagation();
        item.action();
        menu.style.display = 'none';
        btn.setAttribute('aria-expanded', 'false');
      });

      menu.appendChild(menuItem);
    });

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = menu.style.display === 'block';

      // 关闭所有其他下拉菜单
      document.querySelectorAll('.markdown-toolbar-dropdown-menu').forEach(m => {
        if (m !== menu) m.style.display = 'none';
      });
      document.querySelectorAll('.markdown-toolbar-btn[aria-haspopup]').forEach(b => {
        if (b !== btn) b.setAttribute('aria-expanded', 'false');
      });

      menu.style.display = isOpen ? 'none' : 'block';
      btn.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
    });

    // 点击外部关闭
    const closeOnClickOutside = (e) => {
      if (!wrapper.contains(e.target)) {
        menu.style.display = 'none';
        btn.setAttribute('aria-expanded', 'false');
      }
    };
    document.addEventListener('click', closeOnClickOutside, {
      signal: this.generationFullscreen.toolbarController.signal,
    });

    wrapper.appendChild(btn);
    wrapper.appendChild(menu);
    return wrapper;
  }

  _toolbarVariableButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'markdown-toolbar-btn';
    btn.innerHTML = this.inlineIcon('markdown-variable');
    btn.title = '切换变量标记';
    btn.setAttribute('aria-label', '切换变量标记');

    btn.addEventListener('click', () => {
      const editor = this.generationFullscreen?.tiptapEditor;
      if (!editor) return;

      const { state } = editor;
      const { from, to } = state.selection;

      // 无选区时不操作
      if (from === to) return;

      // 检查选中文本是否已是变量
      const isVariable = state.doc.rangeHasMark(from, to, state.schema.marks.variable);

      if (isVariable) {
        // 取消变量标记
        editor.chain().focus().unsetMark('variable').run();
      } else {
        // 添加变量标记
        const selectedText = state.doc.textBetween(from, to, '');
        if (!selectedText.trim() || /[{}\n]/.test(selectedText)) return;
        editor.chain().focus().unsetAllMarks().setMark('variable').run();
      }
    });

    return btn;
  }

  _toolbarButton(icon, title, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'markdown-toolbar-btn';
    btn.innerHTML = this.inlineIcon(icon);
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }

  closeGenerationMenu() {
    if (!this.openGenerationMenu) return;
    this.openGenerationMenu = null;
    for (const root of [this.layer, this.generationFullscreen?.overlay]) {
      root?.querySelectorAll('.generation-param-menu').forEach((menu) => menu.remove());
      root?.querySelectorAll('.generation-param-trigger[aria-expanded="true"]').forEach((trigger) => trigger.setAttribute('aria-expanded', 'false'));
    }
    this.updateFloatingToolbar();
  }

  toggleGenerationMenu(id, menu) {
    const key = `${id}:${menu}`;
    if (this.openGenerationMenu === key) {
      this.closeGenerationMenu();
      return;
    }
    this.openGenerationMenu = key;
    const node = this.nodes.get(id);
    if (node) {
      this.refreshGenerationNode(node);
      // 菜单打开后定位到当前选中项
      requestAnimationFrame(() => {
        const menu = this.getGenerationPanelRoot(node)?.querySelector('.generation-param-menu');
        const selected = menu?.querySelector('.is-selected');
        if (selected && menu) {
          const menuRect = menu.getBoundingClientRect();
          const selectedRect = selected.getBoundingClientRect();
          if (selectedRect.top < menuRect.top || selectedRect.bottom > menuRect.bottom) {
            selected.scrollIntoView({ block: 'nearest', behavior: 'auto' });
          }
        }
      });
    }
  }

  setGenerationOption(id, key, value) {
    const node = this.nodes.get(id);
    if (!node) return;
    if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) this.selectNode(id);
    this.openGenerationParamsNodeId = id;
    this.forceOpenGenerationParams = true;
    const data = this.ensureGenerationData(node);
    if (key === 'platformId') {
      const platform = this.platformById(value);
      if (!platform) return;
      data.platformId = platform.id;
      data.platform = platform.name;
      data.model = this.platformModels(platform.id, 'image')[0] || '';
    } else {
      if (['count', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight'].includes(key)) value = Number(value);
      if (value === 'true' || value === 'false') value = value === 'true';
      if (['customWidth', 'customHeight'].includes(key) && data.alignTo16) value = alignGenerationDimension(value);
      data[key] = value;
    }
    if (['ratio', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight'].includes(key)) data.ratioManuallySet = true;
    if (['background', 'platformId', 'model'].includes(key)) data.backgroundNotice = '';
    if (key === 'alignTo16' && value) {
      data.customWidth = alignGenerationDimension(data.customWidth);
      data.customHeight = alignGenerationDimension(data.customHeight);
    }
    if (['customWidth', 'customHeight'].includes(key) || (key === 'alignTo16' && value && data.ratio === '自定义')) {
      const ratio = normalizeRatio(data.customWidth, data.customHeight);
      data.fitImage = false;
      data.ratio = '自定义';
      data.customRatioWidth = ratio.width;
      data.customRatioHeight = ratio.height;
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
    if (key === 'platformId' || key === 'model') {
      node.modelSelectionNotice = '';
      this.saveRecentNodeSettings('image', { platformId: data.platformId, model: data.model });
    } else if (['ratio', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight'].includes(key)) {
      this.rememberGenerationRatio(data);
    } else {
      this.saveRecentNodeSettings('image', { [key]: data[key] });
    }
    const keepOpen = ['quality', 'resolution', 'ratio', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'alignTo16'].includes(key);
    this.openGenerationMenu = keepOpen ? `${id}:resolution` : ['count', 'background'].includes(key) ? `${id}:count` : null;
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    void this.state.saveProject?.(true);
  }

  refreshAllNodeVisuals() {
    for (const [, node] of this.nodes) {
      if (this.generationFullscreen?.node === node || isGenerationNode(node)) {
        this.renderer.refreshNode(node);
        continue;
      }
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
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.setSelected(id, true);
    this.updateParamPanels();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    // 选中节点时让 Agent 输入框失焦
    if (this.state.agentPanel?.input === document.activeElement) {
      this.state.agentPanel.input.blur();
    }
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
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.updateParamPanels();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
  }

  selectAllNodes() {
    const ids = [...this.nodes.keys()].filter((id) => !this.isCanvasHidden(id));
    if (!ids.length) return false;
    for (const id of ids) {
      this.selectedIds.add(id);
      this.setSelected(id, true);
      this.selectedId = id;
    }
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.updateParamPanels();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    return true;
  }

  selectNodesInRect(rect, additive = true, direction = 'ltr') {
    if (!additive) this.deselectAll(false);
    let changed = false;
    // 群组成员仍按原有方向规则处理；收纳成员与外部节点一致，不因收纳而被跳过。
    const groupMemberIds = new Set();
    const containedCollectionIds = new Set();
    for (const node of this.nodes.values()) {
      if (this.isCanvasHidden(node.id)) continue;
      if (isGroupNode(node)) {
        memberIdsOf(node.data).forEach((memberId) => groupMemberIds.add(memberId));
      } else if (isCollectionNode(node) && this.rectContains(rect, this.collectionSelectionRect(node))) {
        containedCollectionIds.add(node.id);
      }
    }
    const containedCollectionMemberIds = new Set();
    containedCollectionIds.forEach((collectionId) => {
      this.containerDescendants(collectionId).forEach((memberId) => containedCollectionMemberIds.add(memberId));
    });

    for (const [id, node] of this.nodes) {
      if (this.isCanvasHidden(id)) continue;
      const nodeRect = isCollectionNode(node) ? this.collectionSelectionRect(node) : { x: node.x, y: node.y, w: node.w, h: node.h };
      if (!this.rectsIntersect(rect, nodeRect)) continue;

      if (isCollectionNode(node)) {
        if (containedCollectionIds.has(id) && !containedCollectionMemberIds.has(id)) {
          this.selectedIds.add(id);
          this.setSelected(id, true);
          this.selectedId = id;
          changed = true;
        }
        continue;
      }

      if (containedCollectionMemberIds.has(id)) {
        continue;
      }

      // 默认方向（ltr）且节点是群组成员：跳过，不选
      if (direction === 'ltr' && groupMemberIds.has(id)) {
        continue;
      }

      // 从右往左框选（rtl）且节点是群组：尝试选内部成员，如果没有可见成员则选群组本身
      if (direction === 'rtl' && isGroupNode(node)) {
        const memberIds = memberIdsOf(node.data);
        let selectedAnyMember = false;
        memberIds.forEach((memberId) => {
          const member = this.nodes.get(memberId);
          if (!member || this.isCanvasHidden(memberId)) return;
          const memberRect = { x: member.x, y: member.y, w: member.w, h: member.h };
          if (!this.rectsIntersect(rect, memberRect)) return;
          this.selectedIds.add(memberId);
          this.setSelected(memberId, true);
          this.selectedId = memberId;
          changed = true;
          selectedAnyMember = true;
        });
        if (!selectedAnyMember) {
          this.selectedIds.add(id);
          this.setSelected(id, true);
          this.selectedId = id;
          changed = true;
        }
        continue;
      }

      // 默认方向（ltr）且节点是群组：只选群组本身，不选内部成员
      if (direction === 'ltr' && isGroupNode(node)) {
        this.selectedIds.add(id);
        this.setSelected(id, true);
        this.selectedId = id;
        changed = true;
        continue;
      }

      this.selectedIds.add(id);
      this.setSelected(id, true);
      this.selectedId = id;
      changed = true;
    }
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.updateParamPanels();
    this.updateFloatingToolbar();
    if (changed) this.requestMinimapRender();
    return changed;
  }

  collectionSelectionRect(node) {
    if (node.data?.collapsed) {
      const scale = Number(this.state?.scale) || 1;
      const header = node.container?.querySelector('.canvas-collection-content');
      const headerW = header?.offsetWidth || node.w;
      const headerH = header?.offsetHeight || 32;
      return {
        x: node.x,
        y: node.y - (headerH + 8) / scale,
        w: headerW / scale,
        h: headerH / scale,
      };
    }
    return { x: node.x, y: node.y, w: node.w, h: node.h };
  }

  rectContains(outer, inner) {
    return outer.x <= inner.x &&
      outer.y <= inner.y &&
      outer.x + outer.w >= inner.x + inner.w &&
      outer.y + outer.h >= inner.y + inner.h;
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
    this.hideInputTextPreview();
    this.updateMultiSelectionBounds();
    // [P1-4.4a] 入边索引只建一次：getGenerationInputs 原本每次都对全部连线扫一遍，
    // 而本方法在生成进度热路径（refreshNode）高频调用。按 toNodeId 分组后，
    // 每个生成/文本节点只取自己的入边，整体从 O(genNodes × C) 降到 O(C + 入边数)。
    // [审查修正] 过滤两端不存在的僵尸连线：避免索引版多一次无效 .map().filter(Boolean) 迭代，
    // 且防止 toNodeId 不存在时建立无用索引条目浪费内存。
    const incomingByNode = new Map();
    for (const conn of this.state.connectionManager?.connections || []) {
      if (!this.nodes.has(conn.fromNodeId) || !this.nodes.has(conn.toNodeId)) continue;
      let list = incomingByNode.get(conn.toNodeId);
      if (!list) incomingByNode.set(conn.toNodeId, (list = []));
      list.push(conn);
    }
    const activeId = this.selectedIds.size === 1 ? Array.from(this.selectedIds)[0] : null;
    if (this.openGenerationMenu && Number(this.openGenerationMenu.split(':')[0]) !== activeId) this.closeGenerationMenu();
    const activeNode = this.nodes.get(activeId);
    const activeHasResult = activeNode?.data?.results?.some((result) => result?.status === 'success' && result.url);
    if (this.openGenerationParamsNodeId !== activeId || (activeNode?.data?.status === 'generating' && !activeHasResult)) {
      this.openGenerationParamsNodeId = null;
      this.forceOpenGenerationParams = false;
    }
    if (!this.openGenerationParamsNodeId && activeNode && isGenerationNode(activeNode) && !activeNode.data.image && !activeNode.data.results?.some((result) => result?.status === 'success' && result.url)) {
      this.openGenerationParamsNodeId = activeId;
    }
    if (this.openTextParamsNodeId !== activeId) {
      this.openTextParamsNodeId = null;
      this.closeTextMenu();
    }
    
    for (const [, node] of this.nodes) {
      const isTextNode = node.type === 'text';
      const isImageGenerationNode = isGenerationNode(node);
      const isEditing = this.editingTextNodeId === node.id;
      const textParamsOpen = isTextNode && node.id === this.openTextParamsNodeId;
      const shouldShowByDefault = !node.data.image && !node.data.results?.some((result) => result?.status === 'success' && result.url);
      const hasSuccessfulResult = node.data.results?.some((result) => result?.status === 'success' && result.url);
      const generationParamsOpen = isImageGenerationNode && node.id === this.openGenerationParamsNodeId && (node.data.status !== 'generating' || hasSuccessfulResult) && (this.forceOpenGenerationParams || shouldShowByDefault);
      
      const panelRoot = this.getGenerationPanelRoot(node);
      node.container?.classList.toggle('params-open', Boolean(node.id === activeId && (textParamsOpen || generationParamsOpen)));
      node.container?.classList.toggle('generation-params-open', generationParamsOpen);
      node.container?.classList.toggle('text-params-open', textParamsOpen);
      panelRoot?.querySelector('.canvas-text-llm-toggle')?.setAttribute('aria-expanded', String(textParamsOpen));
      if (isTextNode && this.generationFullscreen?.node === node) {
        panelRoot.classList.toggle('text-params-open', textParamsOpen);
      }
      if (isImageGenerationNode || isTextNode) {
        panelRoot?.querySelectorAll('.generation-input-list').forEach((list) => {
          // [R30] 输入签名缓存：进度 tick 高频调用本方法，输入未变时跳过 innerHTML
          // 重建（重建会导致图片重新加载闪烁）。签名挂在 dataset 上，DOM 销毁即清理。
          const signature = JSON.stringify({
            inputs: this.getGenerationInputs(node, incomingByNode),
            notice: this.emptyGroupInputNotice(node, incomingByNode),
            modelNotice: this.nodeModelNotice(node),
            backgroundNotice: node.data.backgroundNotice,
          });
          if (list.dataset.inputSignature === signature) return;
          list.dataset.inputSignature = signature;
          list.innerHTML = this.renderGenerationInputs(node);
          this.canvasImages?.rebind(panelRoot);
        });
      }
      if (isImageGenerationNode) {
        const hasConnectedText = this.hasConnectedTextInput(node, incomingByNode);
        const fullscreen = this.generationFullscreen?.node === node;
        const editor = panelRoot?.querySelector('.generation-prompt-editor');
        if (fullscreen) {
          this.syncGenerationFullscreenPrompt(node, hasConnectedText);
        } else if (editor) {
          this.syncInlineGenerationMarkdown(node, editor, hasConnectedText, generationParamsOpen);
        }
        const expandButton = panelRoot?.querySelector('.generation-panel-expand');
        if (expandButton) expandButton.style.display = hasConnectedText ? 'none' : '';
        panelRoot?.querySelectorAll('.generation-prompt-tools [data-translation-action], .generation-prompt-tools [data-action="open-prompt-library"]').forEach((button) => {
          if (!button.hasAttribute('data-translation-action')) button.disabled = hasConnectedText;
        });
        this.syncOptimizationButton(node);
        const runButton = panelRoot?.querySelector('.generation-panel-run');
        if (runButton) {
          runButton.disabled = node.data.status === 'generating' || this.generationController?.timers.has(node.id) || !this.hasGenerationContent(node.id);
        }
        const limitError = panelRoot?.querySelector('.text-node-image-limit-error');
        if (limitError) limitError.hidden = this.getGenerationInputs(node, incomingByNode).filter((input) => input.kind === 'image' && input.value).length <= MAX_REFERENCE_IMAGES;
      }
    }
  }

  // 选中态唯一入口：重设选中集合与活动节点，并同步 state 镜像。
  //
  // 背景：选中态存在两份——`this.selectedId/selectedIds` 是源，`state.selectedNodeId/`
  // `state.selectedNodeIds` 是镜像（main.js 消费）。此前镜像靠 9 处手工赋值保持同步，
  // 漏写一处即产生「高亮/参数面板与真实选中不一致」的隐性 bug（不报错、只在特定操作
  // 序列下出现）。现在所有镜像写入收敛到本方法，新增选中入口时只需调一次。
  setSelection(ids, { active } = {}) {
    this.selectedIds = new Set(ids);
    this.selectedId = active === undefined
      ? (this.selectedIds.size ? Array.from(this.selectedIds).at(-1) : null)
      : active;
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    if (this.resizing && !this.selectedIds.has(this.resizing.id)) this.cancelResize();
    if (this.multiSelectionResizing && (
      this.selectedIds.size < 2
      || (this.multiSelectionResizing.selectedIds || []).some((nodeId) => !this.selectedIds.has(nodeId) || !this.nodes.has(nodeId))
    )) {
      this.cancelMultiSelectionResize();
    }
  }

  // 生成浮层 UI 状态的显式契约。main.js 的 applyProject 需要在重建节点前后
  // 「保存 → 恢复」这组状态（restoreNodes 会重置它们），此前是直读 / 直写私有字段
  // （main.js:337-339 读、:356 Object.assign 写），双方无任何契约，NodeManager 改内部
  // 结构时 main.js 会静默失效。
  getUiState() {
    return {
      openGenerationMenu: this.openGenerationMenu,
      openGenerationParamsNodeId: this.openGenerationParamsNodeId,
      forceOpenGenerationParams: this.forceOpenGenerationParams,
    };
  }

  setUiState(uiState = {}) {
    if (!uiState) return;
    // 逐字段 + in 判定：只认已知键，避免外部快照里的多余字段污染实例
    if ('openGenerationMenu' in uiState) this.openGenerationMenu = uiState.openGenerationMenu;
    if ('openGenerationParamsNodeId' in uiState) this.openGenerationParamsNodeId = uiState.openGenerationParamsNodeId;
    if ('forceOpenGenerationParams' in uiState) this.forceOpenGenerationParams = uiState.forceOpenGenerationParams;
  }

  deselectAll(refresh = true) {
    for (const id of this.selectedIds) {
      this.setSelected(id, false);
    }
    this.selectedIds.clear();
    this.selectedId = null;
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.updateParamPanels();
    this.updateFloatingToolbar();
    if (refresh) this.requestMinimapRender();
  }

  restoreSelection(ids = []) {
    this.deselectAll(false);
    ids.forEach((id) => {
      if (!this.nodes.has(id) || this.isCanvasHidden(id)) return;
      this.selectedIds.add(id);
      this.selectedId = id;
      this.setSelected(id, true);
    });
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.updateParamPanels();
    this.requestMinimapRender();
  }

  deleteSelectedNode() {
    const ids = this.selectedIds.size ? Array.from(this.selectedIds) : (this.selectedId ? [this.selectedId] : []);
    if (!ids.length) return false;
    let deleted = false;
    this.state.beginHistoryBatch?.();
    try {
      for (const id of ids) deleted = this.deleteNode(id, false) || deleted;
      this.selectedId = this.selectedIds.size ? Array.from(this.selectedIds).at(-1) : null;
      this.setSelection(this.selectedIds, { active: this.selectedId });
      this.updateParamPanels();
      this.requestMinimapRender();
    } finally {
      this.state.endHistoryBatch?.();
      this.scheduleHistory();
    }
    return deleted;
  }

  deleteNode(id, refresh = true) {
    const node = this.nodes.get(id);
    if (!node) return false;
    const batch = isContainerNode(node);
    if (batch) this.state.beginHistoryBatch?.();
    try {
      if (isContainerNode(node)) {
        for (const memberId of this.containerDescendants(id)) this.deleteNode(memberId, false);
      }
      return this.removeNodeRecord(node, refresh);
    } finally {
      if (batch) this.state.endHistoryBatch?.();
    }
  }

  removeNodeRecord(node, refresh = true) {
    if (this.generationFullscreen?.node === node) this.closeGenerationFullscreen(false);
    this.destroyInlineGenerationMarkdown(node);
    const id = node.id;
    const parents = this.detachMember(id);
    if (node.type === LAYER_SPLIT_TYPE) this.layerSplit.cancel(id);
    this.generationController?.clearGenerationTimer(id);
    if (this.openGenerationMenu?.startsWith(`${id}:`)) this.closeGenerationMenu();
    if (node.type === 'junction') this.state.connectionManager?.bypassJunction(id);
    else this.state.connectionManager?.removeConnectionsForNode(id);
    if (this.dragging?.id === id) {
      this.nodes.get(this.dragging.dropTargetId)?.container.classList.remove('is-drop-target');
      this.groupDragPreview?.clear();
      this.clearAlignmentGuides();
      this.dragging = null;
    }
    if (this.resizing?.id === id) this.cancelResize();
    if (this.multiSelectionResizing?.items?.some((item) => item.id === id)) {
      this.cancelMultiSelectionResize();
    }
    if (this.lastSelectedId === id) this.lastSelectedId = null;
    this.canvasImages?.unbind(node.container);
    node.container?.remove();
    this.nodes.delete(id);

    this.selectedIds.delete(id);
    if (this.selectedId === id) {
      this.selectedId = null;
    }
    // 删除任何节点时都隐藏悬浮工具条
    this.hideFloatingToolbar();
    this.setSelection(this.selectedIds, { active: this.selectedId });
    this.updateParamPanels();

    if (refresh) this.requestMinimapRender();
    parents.forEach((parent) => {
      if (this.nodes.has(parent.id)) {
        if (isAutoLayoutGroup(parent)) this.layoutGroupMembers(parent.id, false);
        else this.fitContainerBounds(parent);
        this.refreshNode(parent);
      }
    });
    this.scheduleHistory();
    return true;
  }

  cancelMultiSelectionResize() {
    if (!this.multiSelectionResizing) return;
    const resize = this.multiSelectionResizing;
    if (resize.cleanup) resize.cleanup();
    else {
      this.clearAlignmentGuides();
      this.multiSelectionResizing = null;
    }
  }

  /** Compute live bounding box of selected nodes at scale, accounting for fixed-size nodes and container layout. */
  measureMultiSelectionBounds(resize, scale) {
    const rects = new Map();
    for (const item of resize.items) {
      rects.set(item.id, {
        x: resize.anchor.x + (item.x - resize.anchor.x) * scale,
        y: resize.anchor.y + (item.y - resize.anchor.y) * scale,
        w: item.fixedSize ? item.w : item.w * scale,
        h: item.fixedSize ? item.h : item.h * scale,
      });
    }
    for (const item of resize.containers) {
      const rect = rects.get(item.id);
      if (!rect) continue;
      const members = item.memberIds.map((memberId) => rects.get(memberId)).filter(Boolean);
      if (!members.length || (item.type === COLLECTION_TYPE && item.collapsed)) continue;
      if (item.rows) {
        const rows = groupRowGeometry(item.rows, rects, rect.x + 12, rect.y + 52);
        for (const row of rows) {
          for (const { member, x, y } of row.slots) Object.assign(member, { x, y });
        }
        rect.w = Math.max(...rows.map((row) => row.right)) - rect.x + 12;
        rect.h = Math.max(NODE_CONFIG[GROUP_TYPE].h, rows.at(-1).bottom - rect.y + 12);
      } else {
        const padTop = item.type === COLLECTION_TYPE ? 12 : 52;
        const origRight = rect.x + rect.w;
        const origBottom = rect.y + rect.h;
        rect.x = Math.min(rect.x, ...members.map((member) => member.x - 12));
        rect.y = Math.min(rect.y, ...members.map((member) => member.y - padTop));
        rect.w = Math.max(1, origRight - rect.x, ...members.map((member) => member.x + member.w - rect.x + 12));
        rect.h = Math.max(1, origBottom - rect.y, ...members.map((member) => member.y + member.h - rect.y + 12));
      }
    }
    const selectedRects = resize.selectedIds.map((id) => rects.get(id)).filter(Boolean);
    return {
      left: Math.min(...selectedRects.map((rect) => rect.x)),
      top: Math.min(...selectedRects.map((rect) => rect.y)),
      right: Math.max(...selectedRects.map((rect) => rect.x + rect.w)),
      bottom: Math.max(...selectedRects.map((rect) => rect.y + rect.h)),
    };
  }

  startMultiSelectionResize(index, event, mode = 'corner') {
    if (this.selectedIds.size < 2 || this.multiSelectionResizing || this.resizing || this.dragging) return;
    const nodes = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (nodes.length < 2) return;
    const left = Math.min(...nodes.map((node) => node.x));
    const top = Math.min(...nodes.map((node) => node.y));
    const right = Math.max(...nodes.map((node) => node.x + node.w));
    const bottom = Math.max(...nodes.map((node) => node.y + node.h));
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const handles = mode === 'edge'
      ? [{ x: cx, y: top }, { x: right, y: cy }, { x: cx, y: bottom }, { x: left, y: cy }]
      : [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    const anchor = handles[(index + 2) % 4];
    const dragged = handles[index];
    const parentMap = this.buildContainerParentMap();
    const selectedIds = nodes.map((node) => node.id);
    const excludedIds = this.alignmentExcludedIds(selectedIds, parentMap);
    const itemIds = [...selectedIds];
    nodes.forEach((node) => {
      this.containerDescendants(node.id).forEach((memberId) => {
        if (!itemIds.includes(memberId)) itemIds.push(memberId);
      });
    });
    const items = itemIds.map((id) => {
      const node = this.nodes.get(id);
      if (!node) return null;
      const memberIds = isContainerNode(node) ? memberIdsOf(node.data) : [];
      const fixedSize = node.type === 'junction'
        || (isCollectionNode(node) && node.data?.collapsed === true)
        || (isContainerNode(node) && memberIds.length === 0 && !isFreeLayoutGroup(node));
      return {
        id: node.id,
        type: node.type,
        x: node.x,
        y: node.y,
        w: node.w,
        h: node.h,
        fixedSize,
        collapsed: Boolean(node.data?.collapsed),
        rows: isAutoLayoutGroup(node) ? groupRows(node.data) : null,
        memberIds,
      };
    }).filter(Boolean);
    const containers = items
      .filter((item) => item.type === GROUP_TYPE || item.type === COLLECTION_TYPE)
      .sort((a, b) => this.containerAncestors(b.id, parentMap).length - this.containerAncestors(a.id, parentMap).length);
    const startPoint = event?.clientX != null && event?.clientY != null
      ? this.clientToWorld(event.clientX, event.clientY)
      : { ...dragged };
    const pointerId = event?.pointerId ?? null;
    this.clearAlignmentGuides();
    this.multiSelectionResizing = {
      index,
      mode,
      anchor,
      startPoint,
      pointerId,
      bounds: { left, top, right, bottom },
      vector: { x: dragged.x - anchor.x, y: dragged.y - anchor.y },
      excludedIds,
      selectedIds,
      items,
      containers,
      nodes: items,
    };
    const handle = event?.currentTarget === this.layer ? event?.target : event?.currentTarget;
    handle?.setPointerCapture?.(pointerId);
    const doc = globalThis.document;
    const move = (moveEvent) => {
      const current = this.multiSelectionResizing;
      if (!current) return;
      if (current.pointerId != null && moveEvent.pointerId !== current.pointerId) return;
      this.updateMultiSelectionResize(moveEvent.clientX, moveEvent.clientY);
    };
    const cleanup = () => {
      doc?.removeEventListener('pointermove', move, true);
      doc?.removeEventListener('pointerup', finish, true);
      doc?.removeEventListener('pointercancel', finish, true);
      handle?.removeEventListener?.('lostpointercapture', finish);
      this.clearAlignmentGuides();
      this.multiSelectionResizing = null;
      if (pointerId != null && handle?.hasPointerCapture?.(pointerId)) {
        handle.releasePointerCapture(pointerId);
      }
    };
    const finish = (endEvent) => {
      const current = this.multiSelectionResizing;
      if (current && current.pointerId != null && endEvent?.pointerId != null && endEvent.pointerId !== current.pointerId) return;
      cleanup();
      this.fitAllContainerBounds();
      this.state.connectionManager?.redraw();
      this.scheduleHistory();
      this.state.saveProject?.(true);
      this.requestMinimapRender();
      this.updateFloatingToolbar();
    };
    this.multiSelectionResizing.cleanup = cleanup;
    doc?.addEventListener('pointermove', move, true);
    doc?.addEventListener('pointerup', finish, true);
    doc?.addEventListener('pointercancel', finish, true);
    handle?.addEventListener?.('lostpointercapture', finish);
    this.hideFloatingToolbar();
  }

  updateMultiSelectionResize(clientX, clientY) {
    const resize = this.multiSelectionResizing;
    if (!resize) return;
    const point = this.clientToWorld(clientX, clientY);
    const startPoint = resize.startPoint || { x: resize.anchor.x + resize.vector.x, y: resize.anchor.y + resize.vector.y };
    const dx = resize.vector.x + (point.x - startPoint.x);
    const dy = resize.vector.y + (point.y - startPoint.y);
    const denominator = resize.vector.x ** 2 + resize.vector.y ** 2;
    if (!denominator) return;
    const resizable = (resize.items || resize.nodes).filter((item) => !item.fixedSize);
    const minScale = Math.max(1e-3, ...resizable.flatMap((item) => [1 / item.w, 1 / item.h]));
    let scale = Math.max(minScale, (dx * resize.vector.x + dy * resize.vector.y) / denominator);
    const targets = this.collectAlignmentTargets(resize.excludedIds);
    const isEdge = resize.mode === 'edge';
    const activeXEdge = isEdge
      ? (resize.index === 1 ? 'right' : resize.index === 3 ? 'left' : null)
      : ((resize.index === 1 || resize.index === 2) ? 'right' : 'left');
    const activeYEdge = isEdge
      ? (resize.index === 0 ? 'top' : resize.index === 2 ? 'bottom' : null)
      : ((resize.index === 0 || resize.index === 1) ? 'top' : 'bottom');
    let guides = [];
    if (targets.length && resize.containers) {
      const { threshold, xTargets, yTargets } = this.alignmentMetrics();
      const baseBounds = this.measureMultiSelectionBounds(resize, scale);
      const probeBounds = this.measureMultiSelectionBounds(resize, scale + 0.01);
      const tryAxisSnap = (edge, otherEdge, axisTargets) => {
        if (!edge) return null;
        const curEdge = baseBounds[edge];
        const slope = (probeBounds[edge] - curEdge) / 0.01;
        if (Math.abs(slope) < 1e-6) return null;
        let best = null;
        const snap = this.findClosestAxisSnap(
          [curEdge], targets, axisTargets, threshold,
          (diff) => {
            const candScale = scale + diff / slope;
            if (candScale < minScale) return false;
            const candBounds = this.measureMultiSelectionBounds(resize, candScale);
            if (Math.abs(candBounds[edge] - (curEdge + diff)) > 1e-3) return false;
            if (activeXEdge && activeYEdge) {
              const jumpX = Math.abs(candBounds[activeXEdge] - baseBounds[activeXEdge]);
              const jumpY = Math.abs(candBounds[activeYEdge] - baseBounds[activeYEdge]);
              if (Math.max(jumpX, jumpY) > threshold + 1e-6) return false;
            }
            return true;
          },
        );
        if (snap.abs <= threshold) {
          const candScale = scale + snap.diff / slope;
          const candBounds = this.measureMultiSelectionBounds(resize, candScale);
          const dist = otherEdge
            ? Math.hypot(candBounds[edge] - curEdge, candBounds[otherEdge] - baseBounds[otherEdge])
            : Math.abs(candBounds[edge] - curEdge);
          best = { scale: candScale, dist };
        }
        return best;
      };
      const snapX = tryAxisSnap(activeXEdge, activeYEdge, xTargets);
      const snapY = tryAxisSnap(activeYEdge, activeXEdge, yTargets);
      if (snapX && (!snapY || snapX.dist <= snapY.dist)) scale = snapX.scale;
      else if (snapY) scale = snapY.scale;
      const finalBounds = this.measureMultiSelectionBounds(resize, scale);
      guides = this.buildGuidesForAnchors(
        activeXEdge ? [finalBounds[activeXEdge]] : [],
        activeYEdge ? [finalBounds[activeYEdge]] : [],
        finalBounds.left,
        finalBounds.top,
        finalBounds.right,
        finalBounds.bottom,
        targets,
      );
    } else if (targets.length) {
      const { threshold, xTargets, yTargets } = this.alignmentMetrics();
      const curX = resize.anchor.x + resize.vector.x * scale;
      const curY = resize.anchor.y + resize.vector.y * scale;
      const snapX = resize.vector.x
        ? this.findClosestAxisSnap([curX], targets, xTargets, threshold, (diff) => (curX + diff - resize.anchor.x) / resize.vector.x >= minScale)
        : { diff: 0, abs: Infinity };
      const snapY = resize.vector.y
        ? this.findClosestAxisSnap([curY], targets, yTargets, threshold, (diff) => (curY + diff - resize.anchor.y) / resize.vector.y >= minScale)
        : { diff: 0, abs: Infinity };
      if (snapX.abs <= snapY.abs && snapX.abs <= threshold) scale = (curX + snapX.diff - resize.anchor.x) / resize.vector.x;
      else if (snapY.abs <= threshold) scale = (curY + snapY.diff - resize.anchor.y) / resize.vector.y;
      const nextX = resize.anchor.x + resize.vector.x * scale;
      const nextY = resize.anchor.y + resize.vector.y * scale;
      guides = this.buildGuidesForAnchors(
        resize.vector.x ? [nextX] : [],
        resize.vector.y ? [nextY] : [],
        resize.anchor.x + (resize.bounds.left - resize.anchor.x) * scale,
        resize.anchor.y + (resize.bounds.top - resize.anchor.y) * scale,
        resize.anchor.x + (resize.bounds.right - resize.anchor.x) * scale,
        resize.anchor.y + (resize.bounds.bottom - resize.anchor.y) * scale,
        targets,
      );
    }
    this.renderAlignmentGuides(guides);
    (resize.items || resize.nodes).forEach((original) => {
      const node = this.nodes.get(original.id);
      if (!node) return;
      node.x = resize.anchor.x + (original.x - resize.anchor.x) * scale;
      node.y = resize.anchor.y + (original.y - resize.anchor.y) * scale;
      node.w = original.fixedSize || node.type === 'junction' ? original.w : original.w * scale;
      node.h = original.fixedSize || node.type === 'junction' ? original.h : original.h * scale;
      if ((isCollectionNode(node) && !node.data?.collapsed && memberIdsOf(node.data).length > 0) || isFreeLayoutGroup(node)) {
        node.data.manualSize = true;
      }
      if (node.container?.style) {
        Object.assign(node.container.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: `${node.h}px` });
      }
    });
    for (const item of resize.containers || []) {
      const container = this.nodes.get(item.id);
      if (!container) continue;
      if (isAutoLayoutGroup(container)) this.layoutGroupMembers(container.id, false);
      else if (isContainerNode(container)) this.fitContainerBounds(container);
    }
    this.updateMultiSelectionBounds();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  startDrag(id, nodeX, nodeY, pointerX, pointerY, includeDownstream = false) {
    const node = this.nodes.get(id);
    if (!node) return;
    this.groupDragPreview?.clear();
    const parent = this.nodes.get(this.containerParentId(id));
    const selectedIds = this.selectedIds.has(id) ? [...this.selectedIds] : [id];
    const ids = parent
      ? selectedIds.filter((nodeId) => memberIdsOf(parent.data).includes(nodeId))
      : includeDownstream ? [id] : selectedIds;
    if (includeDownstream && !parent) {
      const seen = new Set(ids);
      const connections = this.state.connectionManager?.connections || [];
      for (let index = 0; index < ids.length; index += 1) {
        for (const { fromNodeId, toNodeId } of connections) {
          if (fromNodeId !== ids[index] || seen.has(toNodeId)) continue;
          seen.add(toNodeId);
          ids.push(toNodeId);
        }
      }
    }
    const dragIds = [...ids];
    ids.forEach((nodeId) => {
      this.containerDescendants(nodeId).forEach((memberId) => {
        if (!dragIds.includes(memberId)) dragIds.push(memberId);
      });
    });
    const items = dragIds.map((nodeId) => {
      const item = this.nodes.get(nodeId);
      return item && { id: nodeId, x: item.x, y: item.y };
    }).filter(Boolean);
    const draggedIds = new Set(dragIds);
    const startNodes = items
      .map((item) => this.nodes.get(item.id))
      .filter((item) => item && !this.isCanvasHidden(item.id));
    const startBounds = startNodes.length ? {
      left: Math.min(...startNodes.map((item) => item.x)),
      top: Math.min(...startNodes.map((item) => item.y)),
      right: Math.max(...startNodes.map((item) => item.x + item.w)),
      bottom: Math.max(...startNodes.map((item) => item.y + item.h)),
    } : null;
    const excludedIds = this.alignmentExcludedIds(dragIds);
    this.clearAlignmentGuides();
    this.dragging = {
      id, nodeX, nodeY, pointerX, pointerY, items, container: node.container,
      draggedIds, excludedIds, startBounds, rawDx: 0, rawDy: 0,
      parentId: parent?.id ?? null,
      memberIds: ids,
      bounds: parent && { x: parent.x, y: parent.y, w: parent.w, h: parent.h },
    };
    this.hideFloatingToolbar();
  }

  /** Return [start, center, end] anchor coordinates for one axis. */
  alignmentAnchors(start, end) {
    return [start, (start + end) / 2, end];
  }

  /** Return world-space snap threshold, guide overhang, and target anchor getters. */
  alignmentMetrics() {
    const scale = Number(this.state?.scale) || 1;
    return {
      threshold: ALIGN_SNAP_PX / scale,
      overhang: ALIGN_GUIDE_OVERHANG_PX / scale,
      xTargets: (t) => this.alignmentAnchors(t.x, t.x + t.w),
      yTargets: (t) => this.alignmentAnchors(t.y, t.y + t.h),
    };
  }

  /** Build O(N) child-to-container parent lookup map for alignment and visibility checks. */
  buildContainerParentMap() {
    const parentMap = new Map();
    for (const node of this.nodes.values()) {
      if (!isContainerNode(node)) continue;
      for (const memberId of memberIdsOf(node.data)) parentMap.set(memberId, node.id);
    }
    return parentMap;
  }

  /** Return all ancestor container IDs for a node from inner to outer. */
  containerAncestors(id, parentMap = null) {
    const ancestors = [];
    const seen = new Set([id]);
    let parentId = parentMap ? parentMap.get(id) ?? null : this.containerParentId(id);
    while (parentId != null && !seen.has(parentId)) {
      seen.add(parentId);
      ancestors.push(parentId);
      parentId = parentMap ? parentMap.get(parentId) ?? null : this.containerParentId(parentId);
    }
    return ancestors;
  }

  /** Return Set of node IDs excluded from alignment targets: self, descendants, and all ancestors. */
  alignmentExcludedIds(ids, parentMap = null) {
    const map = parentMap || this.buildContainerParentMap();
    const excluded = new Set();
    for (const id of ids) {
      if (id == null) continue;
      excluded.add(id);
      for (const childId of this.containerDescendants(id)) excluded.add(childId);
      for (const ancestorId of this.containerAncestors(id, map)) excluded.add(ancestorId);
    }
    return excluded;
  }

  /** Collect visible canvas nodes with finite bounds outside excludedIds. */
  collectAlignmentTargets(excludedIds) {
    const parentMap = this.buildContainerParentMap();
    const targets = [];
    for (const node of this.nodes.values()) {
      if (excludedIds?.has(node.id) || this.isCanvasHidden(node.id, parentMap)) continue;
      if (![node.x, node.y, node.w, node.h].every(Number.isFinite)) continue;
      targets.push(node);
    }
    return targets;
  }

  /** Find closest allowed snap offset and distance within threshold along one axis. */
  findClosestAxisSnap(dragValues, targets, getValues, threshold, isAllowed = null) {
    let bestDiff = 0;
    let bestAbs = Infinity;
    for (const target of targets) {
      for (const targetVal of getValues(target)) {
        for (const dragVal of dragValues) {
          const diff = targetVal - dragVal;
          const abs = Math.abs(diff);
          if (abs <= threshold && abs < bestAbs && (!isAllowed || isAllowed(diff, targetVal, dragVal))) {
            bestAbs = abs;
            bestDiff = diff;
          }
        }
      }
    }
    return { diff: bestDiff, abs: bestAbs };
  }

  /** Build merged guide segments for all aligned anchors along one axis. */
  collectAxisGuides(axis, dragValues, dragCrossStart, dragCrossEnd, targets, getValues, getCross, overhang) {
    const grouped = new Map();
    for (const dragVal of dragValues) {
      for (const target of targets) {
        for (const targetVal of getValues(target)) {
          if (Math.abs(targetVal - dragVal) > 1e-4) continue;
          const key = Math.round(targetVal * 1000);
          const [targetCrossStart, targetCrossEnd] = getCross(target);
          const entry = grouped.get(key) || {
            axis,
            pos: targetVal,
            start: dragCrossStart,
            end: dragCrossEnd,
          };
          entry.start = Math.min(entry.start, targetCrossStart);
          entry.end = Math.max(entry.end, targetCrossEnd);
          grouped.set(key, entry);
        }
      }
    }
    return [...grouped.values()].map((line) => ({
      ...line,
      start: line.start - overhang,
      end: line.end + overhang,
    }));
  }

  /** Build horizontal and vertical alignment guide lines for active anchor coordinates. */
  buildGuidesForAnchors(xAnchors, yAnchors, left, top, right, bottom, targets) {
    const { overhang, xTargets, yTargets } = this.alignmentMetrics();
    return [
      ...this.collectAxisGuides('x', xAnchors, top, bottom, targets, xTargets, (t) => [t.y, t.y + t.h], overhang),
      ...this.collectAxisGuides('y', yAnchors, left, right, targets, yTargets, (t) => [t.x, t.x + t.w], overhang),
    ];
  }

  /** Invert getGenerationHeight so aspect-locked nodes can snap by bottom edge too. */
  getGenerationWidthForHeight(node, height, ratio, hasOutputLayout) {
    if (!hasOutputLayout) return height * ratio;
    const resultCount = this.getGenerationLayoutCount(node);
    if (resultCount > 1) {
      const rows = Math.ceil(resultCount / GENERATION_MULTI_COLUMNS);
      const tileHeight = (height - 2 - (rows - 1) * 8) / rows;
      return tileHeight * ratio * GENERATION_MULTI_COLUMNS + 2 + GENERATION_MULTI_GRID_HORIZONTAL_SPACE;
    }
    return height * ratio;
  }

  /** Compute global edge/center alignment snap offsets and dashed guide segments for dragging. */
  computeAlignmentSnap(dx, dy) {
    const startBounds = this.dragging?.startBounds;
    if (!startBounds) return { dx, dy, snappedX: false, snappedY: false, targets: [], guides: [] };
    const excludedIds = this.dragging.excludedIds || (() => {
      const { draggedIds, parentId } = this.dragging;
      return this.alignmentExcludedIds(parentId != null ? [...(draggedIds || []), parentId] : [...(draggedIds || [])]);
    })();
    const targets = this.collectAlignmentTargets(excludedIds);
    if (!targets.length) return { dx, dy, snappedX: false, snappedY: false, targets: [], guides: [] };

    const { threshold, xTargets, yTargets } = this.alignmentMetrics();
    const snapX = this.findClosestAxisSnap(
      this.alignmentAnchors(startBounds.left + dx, startBounds.right + dx),
      targets,
      xTargets,
      threshold,
    );
    const snapY = this.findClosestAxisSnap(
      this.alignmentAnchors(startBounds.top + dy, startBounds.bottom + dy),
      targets,
      yTargets,
      threshold,
    );
    const snappedX = snapX.abs <= threshold;
    const snappedY = snapY.abs <= threshold;
    const snappedDx = snappedX ? dx + snapX.diff : dx;
    const snappedDy = snappedY ? dy + snapY.diff : dy;

    const left = startBounds.left + snappedDx;
    const right = startBounds.right + snappedDx;
    const top = startBounds.top + snappedDy;
    const bottom = startBounds.bottom + snappedDy;
    const guides = this.buildGuidesForAnchors(
      this.alignmentAnchors(left, right),
      this.alignmentAnchors(top, bottom),
      left,
      top,
      right,
      bottom,
      targets,
    );
    return { dx: snappedDx, dy: snappedDy, snappedX, snappedY, targets, guides };
  }

  /** Compute global alignment snap size and dashed guide segments for single-node resize. */
  computeResizeSnap(node, w, h, minW, minH, ratio, calcH, excludedIds) {
    const targets = this.collectAlignmentTargets(excludedIds);
    if (!targets.length) return { w, h, snappedX: false, snappedY: false, targets: [], guides: [] };
    const { threshold, xTargets, yTargets } = this.alignmentMetrics();
    let nextW = w;
    let nextH = h;
    let snappedX = false;
    let snappedY = false;
    if (ratio && calcH) {
      const snapX = this.findClosestAxisSnap(
        [node.x + w], targets, xTargets, threshold,
        (diff) => {
          const candW = w + diff;
          if (candW < minW) return false;
          const candH = calcH(candW);
          return Math.max(Math.abs(candW - w), Math.abs(candH - h)) <= threshold + 1e-6;
        },
      );
      const snapY = this.findClosestAxisSnap(
        [node.y + h], targets, yTargets, threshold,
        (diff) => {
          const candW = this.getGenerationWidthForHeight(node, h + diff, ratio, this.resizing?.hasOutputLayout);
          if (candW < minW) return false;
          const candH = calcH(candW);
          return Math.abs(candH - (h + diff)) < 1e-3
            && Math.max(Math.abs(candW - w), Math.abs(candH - h)) <= threshold + 1e-6;
        },
      );
      const candXW = snapX.abs <= threshold ? w + snapX.diff : null;
      const candXH = candXW != null ? calcH(candXW) : null;
      const distX = candXW != null ? Math.hypot(candXW - w, candXH - h) : Infinity;

      const candYW = snapY.abs <= threshold
        ? this.getGenerationWidthForHeight(node, h + snapY.diff, ratio, this.resizing?.hasOutputLayout)
        : null;
      const candYH = candYW != null ? calcH(candYW) : null;
      const distY = candYW != null ? Math.hypot(candYW - w, candYH - h) : Infinity;

      if (distX <= distY && Number.isFinite(distX)) {
        nextW = candXW;
        nextH = candXH;
        snappedX = true;
        snappedY = Math.abs(nextH - h) <= threshold + 1e-6 && snapY.abs <= threshold && Math.abs(nextH - (h + snapY.diff)) < 1e-3;
      } else if (Number.isFinite(distY)) {
        nextW = candYW;
        nextH = candYH;
        snappedY = true;
        snappedX = Math.abs(nextW - w) <= threshold + 1e-6 && snapX.abs <= threshold && Math.abs(nextW - (w + snapX.diff)) < 1e-3;
      }
    } else {
      const snapX = this.findClosestAxisSnap(
        [node.x + w], targets, xTargets, threshold,
        (diff) => w + diff >= minW,
      );
      const snapY = this.findClosestAxisSnap(
        [node.y + h], targets, yTargets, threshold,
        (diff) => h + diff >= minH,
      );
      snappedX = snapX.abs <= threshold;
      snappedY = snapY.abs <= threshold;
      nextW = snappedX ? w + snapX.diff : w;
      nextH = snappedY ? h + snapY.diff : h;
    }
    const guides = this.buildGuidesForAnchors(
      [node.x + nextW],
      [node.y + nextH],
      node.x,
      node.y,
      node.x + nextW,
      node.y + nextH,
      targets,
    );
    return { w: nextW, h: nextH, snappedX, snappedY, targets, guides };
  }

  /** Render alignment guide lines inside #node-layer in world coordinates. */
  renderAlignmentGuides(guides = []) {
    if (!this.layer) return;
    if (!guides.length) {
      this.clearAlignmentGuides();
      return;
    }
    let container = this.layer.querySelector('.canvas-align-guides');
    if (!container) {
      container = document.createElement('div');
      container.className = 'canvas-align-guides';
      this.layer.appendChild(container);
    }
    while (container.children.length < guides.length) {
      container.appendChild(document.createElement('div'));
    }
    while (container.children.length > guides.length) {
      container.lastElementChild.remove();
    }
    guides.forEach((guide, index) => {
      const el = container.children[index];
      const vertical = guide.axis === 'x';
      el.className = `canvas-align-guide ${vertical ? 'is-vertical' : 'is-horizontal'}${guide.insertion ? ' is-group-insertion' : ''}`;
      if (vertical) {
        Object.assign(el.style, {
          left: `${guide.pos}px`,
          top: `${guide.start}px`,
          width: '0px',
          height: `${Math.max(0, guide.end - guide.start)}px`,
        });
      } else {
        Object.assign(el.style, {
          left: `${guide.start}px`,
          top: `${guide.pos}px`,
          width: `${Math.max(0, guide.end - guide.start)}px`,
          height: '0px',
        });
      }
    });
  }

  /** Remove active alignment guide lines from #node-layer. */
  clearAlignmentGuides() {
    this.layer?.querySelector('.canvas-align-guides')?.remove();
  }

  getDropTarget(dragged) {
    if (!dragged || this.dragging?.parentId != null) return null;
    const containers = [...this.nodes.values()].filter((node) => isContainerNode(node) && !this.isCanvasHidden(node.id)
      && !this.memberLinkIllegal(node, dragged.id));
    const touching = (node) => dragged.x <= node.x + node.w && dragged.x + dragged.w >= node.x
      && dragged.y <= node.y + node.h && dragged.y + dragged.h >= node.y;
    return (!isContainerNode(dragged) && containers.find((node) => isGroupNode(node) && touching(node)))
      || containers.find((node) => isCollectionNode(node) && !node.data.collapsed && touching(node))
      || null;
  }

  updateDrag(pointerX, pointerY) {
    if (!this.dragging) return;
    const { pointerX: px, pointerY: py, items, startBounds, parentId, id, memberIds } = this.dragging;
    const rawDx = pointerX - px;
    const rawDy = pointerY - py;
    const parent = this.nodes.get(parentId);
    if (isAutoLayoutGroup(parent) && memberIds.length > 1 && !this.dragging.groupMultiDragStarted) {
      if (Math.hypot(rawDx, rawDy) * (this.state.scale || 1) < GROUP_MULTI_DRAG_THRESHOLD_PX) return;
      this.dragging.groupMultiDragStarted = true;
    }
    this.dragging.rawDx = rawDx;
    this.dragging.rawDy = rawDy;
    const alignment = this.computeAlignmentSnap(rawDx, rawDy);
    let dx = alignment.dx;
    let dy = alignment.dy;
    if (this.state.snapEnabled && items.length) {
      const anchor = items.find((item) => item.id === this.dragging.id) || items[0];
      const grid = this.state.gridSize;
      if (!alignment.snappedX) dx = Math.round((anchor.x + rawDx) / grid) * grid - anchor.x;
      if (!alignment.snappedY) dy = Math.round((anchor.y + rawDy) / grid) * grid - anchor.y;
    }
    const guides = startBounds && alignment.targets.length && (alignment.snappedX || alignment.snappedY || this.state.snapEnabled)
      ? this.buildGuidesForAnchors(
        this.alignmentAnchors(startBounds.left + dx, startBounds.right + dx),
        this.alignmentAnchors(startBounds.top + dy, startBounds.bottom + dy),
        startBounds.left + dx,
        startBounds.top + dy,
        startBounds.right + dx,
        startBounds.bottom + dy,
        alignment.targets,
      )
      : alignment.guides;
    items.forEach((item) => {
      const node = this.nodes.get(item.id);
      if (!node) return;
      node.x = item.x + dx;
      node.y = item.y + dy;
      node.container.style.left = `${node.x}px`;
      node.container.style.top = `${node.y}px`;
    });
    const draggedNode = this.nodes.get(id);
    const draggedItem = items.find((item) => item.id === id);
    const dropProbe = draggedNode && draggedItem
      ? { ...draggedNode, x: draggedItem.x + rawDx, y: draggedItem.y + rawDy }
      : draggedNode;
    let target = this.getDropTarget(dropProbe);
    let group = isAutoLayoutGroup(parent) ? parent : isAutoLayoutGroup(target) ? target : null;
    let drop = null;
    const previousDrop = this.validGroupDrop(draggedNode, parent);
    if (rawDx || rawDy) {
      // The expanded frame keeps the proposal that created it. Hit-testing the rows
      // against the moving preview instead would make the frame retract under the pointer.
      if (previousDrop && this.groupDragPreview?.containsExpansion(previousDrop.group, pointerX, pointerY)) {
        ({ group, drop } = previousDrop);
        if (!parent) target = group;
      } else {
        drop = this.groupDropAt(group, parent === group ? memberIds : [id], pointerX, pointerY, group === parent);
      }
    }
    let insertionGuide;
    if (drop) insertionGuide = (this.groupDragPreview ??= new GroupDragPreview(this)).show(group, drop, this.dragging);
    else this.groupDragPreview?.retarget();
    this.dragging.groupDrop = insertionGuide
      ? { group, drop, memberIds: group.data.memberIds, rowSizes: group.data.rowSizes }
      : null;
    this.renderAlignmentGuides(insertionGuide ? [{ ...insertionGuide, insertion: true }] : guides);
    const previous = this.nodes.get(this.dragging.dropTargetId);
    if (previous?.id !== target?.id) {
      previous?.container.classList.remove('is-drop-target');
      target?.container.classList.add('is-drop-target');
      this.dragging.dropTargetId = target?.id ?? null;
    }
    this.state.connectionManager?.redraw();
    this.updateMultiSelectionBounds();
    this.requestMinimapRender();
  }

  endDrag({ cancelled = false } = {}) {
    const dragged = this.nodes.get(this.dragging?.id);
    const moved = this.dragging?.items.some((item) => item.id === dragged?.id && (item.x !== dragged.x || item.y !== dragged.y));
    const parent = this.nodes.get(this.dragging?.parentId);
    const bounds = this.dragging?.bounds;
    const rawDx = this.dragging?.rawDx ?? 0;
    const rawDy = this.dragging?.rawDy ?? 0;
    const preAlignPos = (member) => {
      const item = this.dragging?.items.find((entry) => entry.id === member.id);
      return item
        ? { x: item.x + rawDx, y: item.y + rawDy, w: member.w, h: member.h }
        : member;
    };
    const groupDrop = cancelled ? null : this.validGroupDrop(dragged, parent);
    if (isAutoLayoutGroup(parent) && dragged) {
      if (groupDrop) this.setGroupRows(parent, groupDrop.drop.rows);
      if (groupDrop || cancelled || !moved) this.layoutGroupMembers(parent.id, false);
    }
    if (!groupDrop && moved && dragged && parent && bounds && !cancelled) {
      const members = this.dragging.memberIds
        .map((id) => this.nodes.get(id))
        .filter((member) => member && memberIdsOf(parent.data).includes(member.id));
      const outside = members.filter((member) => {
        const probe = preAlignPos(member);
        return probe.x + probe.w < bounds.x || probe.x > bounds.x + bounds.w
          || probe.y + probe.h < bounds.y || probe.y > bounds.y + bounds.h;
      });
      if (outside.length) {
        outside.forEach((member) => this.detachMember(member.id));
        if (isAutoLayoutGroup(parent)) this.layoutGroupMembers(parent.id, false);
        this.fitContainerBounds(parent);
        this.refreshNode(parent);
      } else if (isAutoLayoutGroup(parent)) this.layoutGroupMembers(parent.id, false);
    }
    if (groupDrop && !parent) {
      const { group, drop } = groupDrop;
      if (this.rewireGroupOutputs(group, [dragged.id])) {
        this.setGroupRows(group, drop.rows);
        this.layoutGroupMembers(group.id);
        this.refreshNode(group);
      } else {
        errorHandler.show('无法加入群组：加入后无法保留原有连线');
      }
    } else if (moved && dragged && !parent && !cancelled && !this.containerParentId(dragged.id)) {
      const target = this.getDropTarget({ ...dragged, ...preAlignPos(dragged) });
      if (isCollectionNode(target) || isFreeLayoutGroup(target)) {
        const memberIds = this.dragging.items.map((item) => item.id)
          .filter((itemId) => this.nodes.has(itemId) && this.containerParentId(itemId) == null && !this.memberLinkIllegal(target, itemId));
        if (!isFreeLayoutGroup(target) || (memberIds.length && this.rewireGroupOutputs(target, memberIds))) {
          target.data.memberIds.push(...memberIds);
          this.fitContainerBounds(target);
          this.refreshNode(target);
        } else if (memberIds.length) {
          errorHandler.show('无法加入群组：加入后无法保留原有连线');
        }
      }
    }
    for (const item of this.dragging?.items || []) {
      const owner = this.nodes.get(this.containerParentId(item.id));
      if (!owner) continue;
      if (!isAutoLayoutGroup(owner)) this.fitContainerBounds(owner);
    }
    this.groupDragPreview?.retarget();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    this.nodes.get(this.dragging?.dropTargetId)?.container.classList.remove('is-drop-target');
    this.clearAlignmentGuides();
    this.dragging = null;
    this.updateMultiSelectionBounds();
    this.scheduleHistory();
    this.state.saveProject?.(true);
    this.updateFloatingToolbar();
  }

  startResize(id, nodeW, nodeH, pointerX, pointerY, pointerId = null, cleanup = null) {
    const node = this.nodes.get(id);
    if (!node) return;
    const isGeneration = isGenerationNode(node);
    const hasResults = isGeneration && node.data.results?.some((result) => result?.url && result.status !== 'error');
    const isGenerating = isGeneration && node.data.status === 'generating';
    const hasOutputLayout = isGenerating || hasResults;
    const hasIdleImage = isGeneration && !hasOutputLayout && Boolean(node.data.image);
    const idleRatio = Number(node.data.idleImageRatio) || nodeW / nodeH;
    const ratio = hasOutputLayout
      ? this.getGenerationDisplayRatio(node)
      : hasIdleImage ? idleRatio : null;
    const layout = hasOutputLayout ? this.getGenerationLayout(node) : null;
    const excludedIds = this.alignmentExcludedIds([id]);
    this.clearAlignmentGuides();
    this.resizing = {
      id, nodeW, nodeH, pointerX, pointerY, pointerId, cleanup,
      ratio, hasOutputLayout, excludedIds, ...(layout || {}),
    };
  }

  cancelResize() {
    if (!this.resizing) return;
    const resize = this.resizing;
    this.resizing = null;
    resize.cleanup?.();
    this.nodes.get(resize.id)?.container?.classList.remove('resizing');
    this.clearAlignmentGuides();
  }

  updateResize(pointerX, pointerY) {
    if (!this.resizing) return;
    const { id, nodeW, nodeH, pointerX: px, pointerY: py } = this.resizing;
    const node = this.nodes.get(id);
    if (!node) return;
    const isGeneration = isGenerationNode(node);
    const ratio = this.resizing.ratio;
    const fitContainer = isCollectionNode(node) || isFreeLayoutGroup(node);
    const members = fitContainer ? memberIdsOf(node.data).map((memberId) => this.nodes.get(memberId)).filter(Boolean) : [];
    const isPreview = isPreviewNode(node);
    const minW = fitContainer
      ? Math.max(1, ...members.map((member) => member.x + member.w - node.x + 12))
      : isPreview
        ? this.getPreviewWidth(PREVIEW_MIN_COLUMNS)
        : ratio ? Math.max(1, ratio) : 1;
    let newW = Math.max(minW, nodeW + (pointerX - px));
    let newH;
    if (ratio) {
      const calcH = (width) => (this.resizing.hasOutputLayout
        ? this.getGenerationHeight(node, width, ratio, this.resizing)
        : width / ratio);
      newH = calcH(newW);
      const snapped = this.computeResizeSnap(node, newW, newH, minW, 1, ratio, calcH, this.resizing.excludedIds);
      if (snapped.snappedX || snapped.snappedY) {
        newW = snapped.w;
        newH = snapped.h;
        this.renderAlignmentGuides(snapped.guides);
      } else if (this.state.snapEnabled) {
        const grid = this.state.gridSize;
        newW = Math.max(minW, Math.round(newW / grid) * grid);
        newH = calcH(newW);
        const guides = snapped.targets.length
          ? this.buildGuidesForAnchors([node.x + newW], [node.y + newH], node.x, node.y, node.x + newW, node.y + newH, snapped.targets)
          : [];
        this.renderAlignmentGuides(guides);
      } else {
        this.renderAlignmentGuides(snapped.guides);
      }
    } else {
      const minH = fitContainer
        ? Math.max(1, ...members.map((member) => member.y + member.h - node.y + 12))
        : 1;
      newH = Math.max(minH, nodeH + (pointerY - py));
      const snapped = this.computeResizeSnap(node, newW, newH, minW, minH, null, null, this.resizing.excludedIds);
      newW = snapped.w;
      newH = snapped.h;
      if (this.state.snapEnabled) {
        const grid = this.state.gridSize;
        if (!snapped.snappedX) newW = Math.max(minW, Math.round(newW / grid) * grid);
        if (!snapped.snappedY) newH = Math.max(minH, Math.round(newH / grid) * grid);
      }
      const guides = snapped.targets.length && (snapped.snappedX || snapped.snappedY || this.state.snapEnabled)
        ? this.buildGuidesForAnchors([node.x + newW], [node.y + newH], node.x, node.y, node.x + newW, node.y + newH, snapped.targets)
        : snapped.guides;
      this.renderAlignmentGuides(guides);
    }
    node.w = newW;
    node.h = newH;
    if (isGeneration && this.resizing.hasOutputLayout) node.data.generationDisplayWidth = newW;
    if (isPreview) {
      node.data.columns = Math.max(PREVIEW_MIN_COLUMNS, Math.floor((newW - PREVIEW_PADDING * 2 + PREVIEW_GAP) / (PREVIEW_TILE_SIZE + PREVIEW_GAP)));
      const contentMinH = this.getPreviewHeight(node);
      if (newH < contentMinH) {
        newH = contentMinH;
        node.h = newH;
      }
      node.container.querySelector('.preview-columns-value').textContent = String(node.data.columns);
      const grid = node.container.querySelector('.preview-image-grid');
      if (grid) grid.style.gridTemplateColumns = `repeat(${node.data.columns}, ${PREVIEW_TILE_SIZE}px)`;
    }
    node.container.style.width = `${newW}px`;
    node.container.style.height = `${newH}px`;
    const parent = this.nodes.get(this.containerParentId(id));
    if (isAutoLayoutGroup(parent)) this.layoutGroupMembers(parent.id, false);
    else if (parent) this.fitContainerBounds(parent);
    this.updateMultiSelectionBounds();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  endResize() {
    const resize = this.resizing;
    const node = this.nodes.get(resize?.id);
    if (isCollectionNode(node) || isFreeLayoutGroup(node)) {
      node.data.manualSize = true;
      this.fitContainerBounds(node);
    }
    const parent = this.nodes.get(this.containerParentId(resize?.id));
    if (isAutoLayoutGroup(parent)) this.layoutGroupMembers(parent.id);
    else if (parent) this.fitContainerBounds(parent);
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    this.clearAlignmentGuides();
    this.resizing = null;
    resize?.cleanup?.();
    this.scheduleHistory();
  }

  startPromptResize(id, promptBox, pointerY) {
    const node = this.nodes.get(id);
    if (!node || !promptBox || this.generationFullscreen?.node === node) return;
    this.promptResizing = {
      id,
      promptBox,
      startY: pointerY,
      startHeight: clampPromptHeight(node.data.promptHeight || promptBox.offsetHeight, PROMPT_HEIGHT_MIN),
    };
  }

  updatePromptResize(pointerY) {
    if (!this.promptResizing) return;
    const { id, promptBox, startY, startHeight } = this.promptResizing;
    const node = this.nodes.get(id);
    if (!node) return;
    // 上界与后端 le=100000 对齐：只有下界时，缩小画布反复下拉可把高度推到越界，
    // 之后每次自动保存都 422（且 UI 无任何可读提示），必须在这里夹住。
    const nextHeight = clampPromptHeight(startHeight + (pointerY - startY) / this.state.scale, PROMPT_HEIGHT_MIN);
    node.data.promptHeight = nextHeight;
    promptBox.style.height = `${nextHeight}px`;
  }

  endPromptResize() {
    this.promptResizing = null;
    this.scheduleHistory();
  }

  moveNodes(ids, { x, y, dx = 0, dy = 0, step = 24 } = {}) {
    const clamp = (value) => Math.max(-100000, Math.min(100000, value));
    const absoluteX = Number(x);
    const absoluteY = Number(y);
    const idSet = new Set(ids.map((id) => Number(id)));
    ids.forEach((id, index) => {
      const node = this.nodes.get(Number(id));
      if (!node) return;
      const nextX = clamp(Number.isFinite(absoluteX) ? absoluteX + index * step : node.x + (Number(dx) || 0));
      const nextY = clamp(Number.isFinite(absoluteY) ? absoluteY + index * step : node.y + (Number(dy) || 0));
      const movedX = nextX - node.x;
      const movedY = nextY - node.y;
      node.x = nextX;
      node.y = nextY;
      if (node.container) {
        node.container.style.left = `${node.x}px`;
        node.container.style.top = `${node.y}px`;
      }
      if (!movedX && !movedY) return;
      for (const memberId of this.containerDescendants(node.id)) {
        if (idSet.has(memberId)) continue;
        const member = this.nodes.get(memberId);
        if (!member) continue;
        member.x = clamp(member.x + movedX);
        member.y = clamp(member.y + movedY);
        if (member.container) {
          member.container.style.left = `${member.x}px`;
          member.container.style.top = `${member.y}px`;
        }
      }
    });
    this.fitAllContainerBounds();
    this.state.connectionManager?.redraw();
    this.updateMultiSelectionBounds();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    this.scheduleHistory();
  }

  resizeNode(id, width, height) {
    const node = this.nodes.get(Number(id));
    if (!node) throw new Error('节点不存在');
    const clamp = (value, min) => Math.max(min, Math.min(4096, value));
    node.w = clamp(Number(width) || node.w, node.minW || 160);
    node.h = clamp(Number(height) || node.h, node.minH || 120);
    if (isCollectionNode(node) || isFreeLayoutGroup(node)) {
      if (!node.data.collapsed) node.data.manualSize = true;
      this.fitContainerBounds(node);
    }
    if (node.container) {
      node.container.style.width = `${node.w}px`;
      node.container.style.height = `${node.h}px`;
    }
    const parent = this.nodes.get(this.containerParentId(node.id));
    if (isAutoLayoutGroup(parent)) this.layoutGroupMembers(parent.id, false);
    else if (parent) this.fitContainerBounds(parent);
    this.state.connectionManager?.redraw();
    this.updateMultiSelectionBounds();
    this.requestMinimapRender();
    this.scheduleHistory();
  }

  setNodeModel(id, kind, platformId, model) {
    const node = this.nodes.get(Number(id));
    if (!node) throw new Error('节点不存在');
    node.data.platformId = platformId;
    node.data.model = model;
    if (kind === 'text') node.data.textError = '';
    this.refreshNode(node);
  }

  updateNode(id, patch = {}, models = {}) {
    const node = this.nodes.get(Number(id));
    if (!node || !patch || typeof patch !== 'object') throw new Error('节点修改参数无效');
    if (patch.text != null) {
      if (node.type !== 'text') throw new Error('只有文本节点可以设置文本');
      this.setNodeText(id, String(patch.text).slice(0, 20000));
    }
    if (patch.prompt != null) {
      if (!['text', 'image-generation'].includes(node.type)) throw new Error('当前节点不支持提示词');
      this.setNodePrompt(id, String(patch.prompt).slice(0, 20000));
    }
    if (node.type === 'image-generation') {
      const valid = {
        ratio: new Set(['自动', '1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21', '3:1', '1:3', '自定义']),
        resolution: new Set(['1K', '2K', '4K']),
        quality: new Set(['自动', '低', '中', '高']),
      };
      for (const key of ['count', 'quality', 'resolution', 'ratio', 'fitImage', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'alignTo16']) {
        if (!(key in patch)) continue;
        let value = patch[key];
        if (key === 'count') value = Math.max(1, Math.min(4, Number(value) || 1));
        else if (['customWidth', 'customHeight'].includes(key)) value = Math.max(16, Math.min(8192, Number(value) || 1024));
        else if (['customRatioWidth', 'customRatioHeight'].includes(key)) value = Math.max(1, Math.min(100, Number(value) || 1));
        else if (['fitImage', 'alignTo16'].includes(key)) value = value === true || value === 'true';
        else if (key === 'resolution') {
          const resolution = String(value).toUpperCase();
          value = valid.resolution.has(resolution) ? resolution : node.data.resolution;
        } else if (key === 'quality') value = valid.quality.has(value) ? value : node.data.quality;
        else if (key === 'ratio') value = valid.ratio.has(value) ? value : node.data.ratio;
        node.data[key] = value;
      }
      node.data.platformId = models.imagePlatformId || node.data.platformId;
      node.data.model = models.imageModel || node.data.model;
      this.calculateGenerationSize(node);
      this.refreshGenerationNode(node);
    } else if (node.type === 'text') {
      node.data.platformId = models.textPlatformId || node.data.platformId;
      node.data.model = models.textModel || node.data.model;
      this.refreshNode(node);
    }
    this.scheduleHistory();
  }

  scheduleHistory(delay = 0) {
    this.state.scheduleHistoryCapture?.(delay);
    this.state.saveProject?.();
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

  startTextEditing(id, mouseEvent = null) {
    const node = this.nodes.get(id);
    if (!node || node.type !== 'text') return;
    if (this.generationFullscreen?.node === node && this.generationFullscreen.tiptapEditor) {
      this.generationFullscreen.tiptapEditor.commands.focus();
      return;
    }
    if (this.editingTextNodeId === id) return;
    if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) this.selectNode(id);
    if (this.editingTextNodeId && this.editingTextNodeId !== id) this.finishTextEditing();
    if (this.generationFullscreen?.node !== node) this.openTextParamsNodeId = null;
    this.editingTextNodeId = id;
    node.container.classList.add('text-editing');
    this.updateParamPanels();
    const editor = this.getGenerationPanelRoot(node)?.querySelector('.canvas-text-editor');
    if (!editor) return;
    editor.dataset.markdownSource = 'true';
    editor.textContent = node.data.text || '';
    // Per source session only: DOM normalizes CRLF; native undo may revisit earlier replacements.
    editor.markdownSourceSnapshots = new Map([[readMarkdownSource(editor), node.data.text || '']]);
    editor.contentEditable = 'true';
    editor.classList.toggle('is-empty', !node.data.text?.trim());
    editor.focus();
    
    const selection = window.getSelection();
    selection.removeAllRanges();
    
    if (mouseEvent && typeof document.caretRangeFromPoint === 'function') {
      // 使用鼠标点击位置设置光标
      const range = document.caretRangeFromPoint(mouseEvent.clientX, mouseEvent.clientY);
      if (range && editor.contains(range.startContainer)) {
        selection.addRange(range);
        return;
      }
    }
    
    // 降级方案：光标设置到末尾
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.addRange(range);
  }

  finishTextEditing() {
    this.flushTextMarkdown();
    if (!this.editingTextNodeId) return;
    if (this.generationFullscreen?.node.id === this.editingTextNodeId) return;
    const node = this.nodes.get(this.editingTextNodeId);
    if (node?.container) {
      const editor = this.getGenerationPanelRoot(node)?.querySelector('.canvas-text-editor');
      if (editor) {
        this.syncOptimizationButton(node);
        editor.contentEditable = 'false';
        delete editor.dataset.markdownSource;
        delete editor.markdownSourceSnapshots;
        editor.innerHTML = renderTextTokens(node.data.text);
        editor.classList.toggle('is-empty', !editor.textContent.trim());
      }
      node.container.classList.remove('text-editing');
    }
    this.editingTextNodeId = null;
    this.updateParamPanels();
    this.scheduleHistory();
  }

  getNode(id) {
    return this.nodes.get(id);
  }

  isSelected(id) {
    return this.selectedIds.has(id);
  }

  getSelectedIds() {
    return this.selectedIds;
  }

  isDragging() {
    return this.dragging != null;
  }

  getDragging() {
    return this.dragging;
  }

  clearPreviewClickTimer() {
    return this.preview.clearPreviewClickTimer();
  }

  setPreviewClickTimer(timer) {
    return this.preview.setPreviewClickTimer(timer);
  }

  hasTextGeneration(id) {
    return this.textGenerationControllers.has(id);
  }

  getTextGenerationController(id) {
    return this.textGenerationControllers.get(id);
  }

  getNodeText(id) {
    this.flushTextMarkdown();
    return this.nodes.get(Number(id))?.data.text ?? '';
  }

  setNodeText(id, value, { undoable = false } = {}) {
    const node = this.nodes.get(Number(id));
    if (!node?.container) return false;
    const text = String(value ?? '');
    const editor = this.getGenerationPanelRoot(node)?.querySelector('.canvas-text-editor');
    if (node.type === 'text') {
      const rich = this.generationFullscreen?.node === node && this.generationFullscreen.tiptapEditor;
      if (rich) {
        if (rich.setSourceMarkdown(text, { undoable })) return true;
        // Switch to source before replacement, so native undo can restore previous source.
        this._setFullscreenMarkdownMode('source', true);
        return this.setNodeText(id, text, { undoable });
      }
      if (undoable) {
        this.startTextEditing(node.id);
        if (!editor?.isConnected || !editor.isContentEditable) return false;
        if (node.data.text === text) return true;
        const range = document.createRange();
        range.selectNodeContents(editor);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        if (!document.execCommand('insertText', false, text)) return false;
        node.data.text = text;
      } else {
        node.data.text = text;
        if (editor) {
          if (editor.dataset.markdownSource === 'true') editor.textContent = text;
          else editor.innerHTML = renderTextTokens(text);
        }
      }
      if (editor?.dataset.markdownSource === 'true') {
        if (!undoable) editor.markdownSourceSnapshots = new Map();
        editor.markdownSourceSnapshots.set(readMarkdownSource(editor), text);
      }
      this.syncOptimizationButton(node);
      editor?.classList.toggle('is-empty', !text.trim());
      this.scheduleHistory();
      return true;
    }
    if (undoable) {
      const selection = window.getSelection();
      if (node.type !== 'text' || !node.container.isConnected || !editor?.isConnected || !selection) return false;
      this.startTextEditing(node.id);
      if (!editor.isConnected || !editor.isContentEditable || document.activeElement !== editor) return false;
      if (textEditorValue(editor) === text) return true;
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('insertHTML', false, renderTextTokens(text))) return false;
      node.data.text = textEditorValue(editor);
      this.syncOptimizationButton(node);
      editor.classList.toggle('is-empty', !editor.textContent.trim());
      this.scheduleHistory();
      return true;
    }
    node.data.text = text;
    this.syncOptimizationButton(node);
    if (editor) {
      editor.innerHTML = renderTextTokens(text);
      editor.classList.toggle('is-empty', !text.trim());
    }
    this.scheduleHistory();
    return true;
  }

  getNodePrompt(id) {
    return this.nodes.get(Number(id))?.data.prompt ?? '';
  }

  setNodePrompt(id, value, { undoable = false } = {}) {
    const node = this.nodes.get(Number(id));
    if (!node?.container) return false;
    const prompt = String(value ?? '');
    const editor = this.getGenerationPanelRoot(node)?.querySelector('.text-node-prompt-editor, .generation-prompt-editor');
    const fullscreen = isGenerationNode(node) && this.generationFullscreen?.node === node;
    const rich = fullscreen ? this.generationFullscreen.tiptapEditor : node.generationPromptMarkdown;
    if (undoable && this.hasConnectedTextInput(node)) return false;
    if (rich) {
      if (rich.setSourceMarkdown(prompt, { undoable })) {
        if (undoable) rich.commands.focus();
        return true;
      }
      if (fullscreen) this._setFullscreenMarkdownMode('source', true, undoable);
      else if (editor) this.setInlineGenerationSource(node, editor);
    }
    const sourceMode = editor?.dataset.markdownSource === 'true';
    if (undoable) {
      const selection = window.getSelection();
      if (!node.container.isConnected || !editor?.isConnected || !selection || !editor.isContentEditable) return false;
      editor.focus();
      if (document.activeElement !== editor) return false;
      if ((sourceMode ? node.data.prompt : (editor.innerText || editor.textContent || '')) === prompt) return true;
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
      if (sourceMode) {
        const snapshots = editor.markdownSourceSnapshots ??= new Map();
        snapshots.set(readMarkdownSource(editor), node.data.prompt || '');
        if (!prompt || !document.execCommand('insertText', false, prompt)) {
          if (prompt || !document.execCommand('delete')) return false;
        }
        snapshots.set(readMarkdownSource(editor), prompt);
        this.onGenerationPromptInput(node, prompt);
        editor.classList.toggle('is-empty', !prompt.trim());
        return true;
      }
      if (!document.execCommand('insertHTML', false, escapeHtmlWithBreaks(prompt))) return false;
      node.data.prompt = editor.innerText || editor.textContent || '';
      this.syncOptimizationButton(node);
      editor.classList.toggle('is-empty', !node.data.prompt.trim());
      if (isGenerationNode(node)) this.updateParamPanels();
      this.scheduleHistory();
      return true;
    }
    node.data.prompt = prompt;
    this.syncOptimizationButton(node);
    if (editor && !sourceMode) {
      editor.innerHTML = escapeHtmlWithBreaks(prompt);
      editor.classList.toggle('is-empty', !prompt.trim());
    }
    if (isGenerationNode(node)) this.updateParamPanels();
    this.scheduleHistory();
    return true;
  }

  copyGenerationError(text, button) {
    const value = String(text || '').trim();
    if (!value) return;
    const fallback = () => {
      const input = document.createElement('textarea');
      input.value = value;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.appendChild(input);
      input.select();
      document.execCommand('copy');
      input.remove();
    };
    
    const showCopiedFeedback = () => {
      if (!button) return;
      const originalTitle = button.title;
      const originalLabel = button.getAttribute('aria-label');
      button.title = '已复制';
      button.setAttribute('aria-label', '已复制');
      button.classList.add('copied');
      setTimeout(() => {
        button.title = originalTitle;
        button.setAttribute('aria-label', originalLabel);
        button.classList.remove('copied');
      }, 2000);
    };
    
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(value)
        .then(showCopiedFeedback)
        .catch(() => {
          fallback();
          showCopiedFeedback();
        });
    } else {
      fallback();
      showCopiedFeedback();
    }
  }
  bindEvents(container, id, contentRoot = container) {
    this.eventHandler.bindEvents(container, id, contentRoot);
  }

  getNodeAt(wx, wy, { ignoreExpandedCollections = false } = {}) {
    let container = null;
    for (const node of this.nodes.values()) {
      if (this.isCanvasHidden(node.id)) continue;
      if (wx < node.x || wx > node.x + node.w || wy < node.y || wy > node.y + node.h) continue;
      if (!isContainerNode(node)) return node;
      if (ignoreExpandedCollections && (isGroupNode(node) || !node.data?.collapsed)) continue;
      container ||= node;
    }
    return container;
  }

  containerParentId(id) {
    for (const node of this.nodes.values()) {
      if (!isContainerNode(node) || !memberIdsOf(node.data).includes(id)) continue;
      return node.id;
    }
    return null;
  }

  fitCollectionSize(id) {
    const node = this.nodes.get(id);
    if ((!isCollectionNode(node) && !isFreeLayoutGroup(node)) || node.data.collapsed) return;
    node.data.manualSize = false;
    delete node.data.expandedSize;
    this.fitContainerBounds(node);
    this.refreshNode(node);
    this.state.connectionManager?.redraw();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    this.scheduleHistory();
  }

  fitContainerBounds(container) {
    if (!isContainerNode(container)) return;
    const cfg = NODE_CONFIG[container.type];
    const members = memberIdsOf(container.data).map((id) => this.nodes.get(id)).filter(Boolean);
    const padTop = isCollectionNode(container) ? 12 : 52;
    if (isCollectionNode(container) && container.data.collapsed) {
      container.w = cfg.w;
      container.h = cfg.h;
    } else if ((isCollectionNode(container) || isFreeLayoutGroup(container)) && container.data.manualSize) {
      const right = container.x + container.w;
      const bottom = container.y + container.h;
      if (members.length) {
        container.x = Math.min(container.x, ...members.map((node) => node.x - 12));
        container.y = Math.min(container.y, ...members.map((node) => node.y - padTop));
      }
      container.w = Math.max(1, right - container.x, ...members.map((node) => node.x + node.w - container.x + 12));
      container.h = Math.max(1, bottom - container.y, ...members.map((node) => node.y + node.h - container.y + 12));
    } else if (members.length) {
      const left = Math.min(...members.map((node) => node.x));
      const top = Math.min(...members.map((node) => node.y));
      const right = Math.max(...members.map((node) => node.x + node.w));
      const bottom = Math.max(...members.map((node) => node.y + node.h));
      container.x = left - 12;
      container.y = top - padTop;
      // 群组节点有成员时不使用最小宽度限制，直接按成员实际布局计算
      const minW = isGroupNode(container) ? 0 : cfg.w;
      container.w = Math.max(minW, right - left + 24);
      container.h = Math.max(cfg.h, bottom - top + padTop + 12);
    } else {
      container.w = cfg.w;
      container.h = cfg.h;
    }
    if (container.container) Object.assign(container.container.style, {
      left: `${container.x}px`, top: `${container.y}px`, width: `${container.w}px`, height: `${container.h}px`,
    });
    const parent = this.nodes.get(this.containerParentId(container.id));
    if (parent) this.fitContainerBounds(parent);
  }

  fitAllContainerBounds() {
    for (const node of this.nodes.values()) if (isAutoLayoutGroup(node)) this.layoutGroupMembers(node.id, false);
    for (const node of this.nodes.values()) if (isContainerNode(node)) this.fitContainerBounds(node);
  }

  containerDescendants(id) {
    const node = this.nodes.get(id);
    if (!isContainerNode(node)) return [];
    const out = [];
    const seen = new Set([id]);
    const stack = [...memberIdsOf(node.data)];
    while (stack.length) {
      const childId = Number(stack.pop());
      if (!Number.isInteger(childId) || seen.has(childId)) continue;
      seen.add(childId);
      out.push(childId);
      const child = this.nodes.get(childId);
      if (isContainerNode(child)) stack.push(...memberIdsOf(child.data));
    }
    return out;
  }

  collectionAncestor(id, parentMap = null) {
    const seen = new Set();
    let parentId = parentMap ? parentMap.get(id) ?? null : this.containerParentId(id);
    while (parentId != null && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = this.nodes.get(parentId);
      if (isCollectionNode(parent)) return parentId;
      parentId = parentMap ? parentMap.get(parentId) ?? null : this.containerParentId(parentId);
    }
    return null;
  }

  /** 将派生新节点继承到源节点共同所在的展开收纳中，不塞入折叠收纳或群组。 */
  inheritCollectionMembership(sourceIds, newNodeIds) {
    const sources = (Array.isArray(sourceIds) ? sourceIds : [sourceIds]).filter((id) => id != null);
    const targets = (Array.isArray(newNodeIds) ? newNodeIds : [newNodeIds]).filter((id) => id != null);
    if (!sources.length || !targets.length) return false;
    let commonCollectionId = null;
    for (const srcId of sources) {
      const collectionId = this.collectionAncestor(srcId);
      if (collectionId == null) return false;
      const collection = this.nodes.get(collectionId);
      if (!collection || collection.data?.collapsed) return false;
      if (commonCollectionId == null) commonCollectionId = collectionId;
      else if (commonCollectionId !== collectionId) return false;
    }
    const collection = this.nodes.get(commonCollectionId);
    if (!collection) return false;
    const memberIds = memberIdsOf(collection.data);
    let added = false;
    for (const targetId of targets) {
      if (!this.nodes.has(targetId) || this.containerParentId(targetId) != null) continue;
      if (this.memberLinkIllegal(collection, targetId) || memberIds.includes(targetId)) continue;
      memberIds.push(targetId);
      added = true;
    }
    if (!added) return false;
    collection.data.memberIds = memberIds;
    this.fitContainerBounds(collection);
    this.applyContainerVisibility();
    this.refreshNode(collection);
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    return true;
  }

  /** 将中心点落在某个展开收纳内的新建/粘贴节点纳入该收纳。 */
  adoptNodesAtExpandedCollection(nodeIds) {
    const ids = (Array.isArray(nodeIds) ? nodeIds : [nodeIds]).filter((id) => id != null);
    if (!ids.length) return false;
    const collections = [...this.nodes.values()].filter((node) => isCollectionNode(node) && !node.data?.collapsed && !this.isCanvasHidden(node.id));
    if (!collections.length) return false;
    const touched = new Set();
    for (const id of ids) {
      const node = this.nodes.get(id);
      if (!node || isCollectionNode(node) || this.containerParentId(id) != null) continue;
      const cx = node.x + node.w / 2;
      const cy = node.y + node.h / 2;
      const target = collections.find((col) => cx >= col.x && cx <= col.x + col.w && cy >= col.y && cy <= col.y + col.h && !this.memberLinkIllegal(col, id));
      if (!target) continue;
      const memberIds = memberIdsOf(target.data);
      if (memberIds.includes(id)) continue;
      memberIds.push(id);
      target.data.memberIds = memberIds;
      touched.add(target);
    }
    if (!touched.size) return false;
    touched.forEach((col) => {
      this.fitContainerBounds(col);
      this.refreshNode(col);
    });
    this.applyContainerVisibility();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    return true;
  }

  collapsedCollectionAncestor(id, parentMap = null) {
    const seen = new Set();
    let parentId = parentMap ? parentMap.get(id) ?? null : this.containerParentId(id);
    while (parentId != null && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = this.nodes.get(parentId);
      if (isCollectionNode(parent) && parent.data?.collapsed === true) return parentId;
      parentId = parentMap ? parentMap.get(parentId) ?? null : this.containerParentId(parentId);
    }
    return null;
  }

  isCanvasHidden(id, parentMap = null) {
    return this.collapsedCollectionAncestor(id, parentMap) != null;
  }

  subtreeHasType(startId, type, seen = new Set()) {
    const id = Number(startId);
    if (seen.has(id)) return false;
    seen.add(id);
    const node = this.nodes.get(id);
    if (!node) return false;
    if (node.type === type) return true;
    if (!isContainerNode(node)) return false;
    return memberIdsOf(node.data).some((memberId) => this.subtreeHasType(memberId, type, seen));
  }

  containerReaches(startId, targetId, seen = new Set()) {
    const id = Number(startId);
    if (id === targetId) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const node = this.nodes.get(id);
    if (!isContainerNode(node)) return false;
    return memberIdsOf(node.data).some((memberId) => this.containerReaches(memberId, targetId, seen));
  }

  memberLinkIllegal(container, memberId) {
    if (this.containerReaches(memberId, container.id)) return true;
    if (container.type === COLLECTION_TYPE && this.subtreeHasType(memberId, COLLECTION_TYPE)) return true;
    if (container.type === GROUP_TYPE && (this.subtreeHasType(memberId, GROUP_TYPE) || this.subtreeHasType(memberId, COLLECTION_TYPE))) return true;
    return false;
  }

  sanitizeContainerMembers() {
    const containers = [...this.nodes.values()].filter((node) => isContainerNode(node)).sort((a, b) => a.id - b.id);
    for (const container of containers) {
      if (!container.data || typeof container.data !== 'object') container.data = {};
      const seen = new Set();
      const memberIds = [];
      for (const raw of memberIdsOf(container.data)) {
        const id = Number(raw);
        if (!Number.isInteger(id) || id === container.id || seen.has(id) || !this.nodes.has(id)) continue;
        seen.add(id);
        memberIds.push(id);
      }
      container.data.memberIds = memberIds;
      if (container.type === COLLECTION_TYPE) container.data.collapsed = container.data.collapsed === true;
    }
    const owner = new Map();
    for (const container of containers) {
      container.data.memberIds = container.data.memberIds.filter((id) => {
        if (owner.has(id)) return false;
        owner.set(id, container.id);
        return true;
      });
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const container of containers) {
        const next = [];
        for (const id of container.data.memberIds) {
          if (this.memberLinkIllegal(container, id)) {
            changed = true;
            continue;
          }
          next.push(id);
        }
        container.data.memberIds = next;
      }
    }
  }

  syncNodeCanvasVisibility(node, el = node?.container) {
    if (!node || !el) return;
    const hidden = this.isCanvasHidden(node.id);
    el.hidden = hidden;
    el.inert = hidden;
    this.canvasImages?.schedule();
    if (hidden) el.setAttribute('aria-hidden', 'true');
    else el.removeAttribute('aria-hidden');
  }

  applyContainerVisibility() {
    this.fitAllContainerBounds();
    for (const node of this.nodes.values()) this.syncNodeCanvasVisibility(node);
    for (const id of [...this.selectedIds]) {
      if (!this.isCanvasHidden(id)) continue;
      this.selectedIds.delete(id);
      this.setSelected(id, false);
    }
    if (this.selectedId != null && !this.selectedIds.has(this.selectedId)) {
      this.selectedId = this.selectedIds.size ? [...this.selectedIds].at(-1) : null;
    }
    this.setSelection(this.selectedIds, { active: this.selectedId });
  }

  detachMember(id) {
    const parents = [];
    for (const node of this.nodes.values()) {
      if (!isContainerNode(node) || !Array.isArray(node.data?.memberIds) || !node.data.memberIds.includes(id)) continue;
      if (isGroupNode(node)) {
        this.setGroupRows(node, groupRows(node.data).map((row) => row.filter((memberId) => memberId !== id)));
        if (isFreeLayoutGroup(node)) node.data.manualSize = true;
      } else {
        node.data.memberIds = node.data.memberIds.filter((memberId) => memberId !== id);
        if (!node.data.collapsed) node.data.manualSize = true;
      }
      parents.push(node);
    }
    return parents;
  }

  collectBlockReason(nodes) {
    if (!Array.isArray(nodes) || nodes.length < 2) return '至少选择两个节点';
    if (nodes.some((node) => !node || node.type === COLLECTION_TYPE)) return '不能收纳收纳';
    if (nodes.some((node) => this.containerParentId(node.id) != null)) return '已属于其他容器';
    if (nodes.some((node) => this.subtreeHasType(node.id, COLLECTION_TYPE))) return '不能间接包含收纳';
    return '';
  }

  groupBlockReason(nodes) {
    if (!Array.isArray(nodes) || nodes.length < 2) return '至少选择两个节点';
    if (nodes.some((node) => !node || node.type === GROUP_TYPE || node.type === COLLECTION_TYPE)) return '不能包含群组或收纳';
    if (nodes.some((node) => this.containerParentId(node.id) != null)) return '已属于其他容器';
    if (nodes.some((node) => this.subtreeHasType(node.id, GROUP_TYPE) || this.subtreeHasType(node.id, COLLECTION_TYPE))) return '不能间接包含容器';
    return '';
  }

  createCollectionFromSelection() {
    const selected = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (this.collectBlockReason(selected)) return false;
    const left = Math.min(...selected.map((node) => node.x));
    const top = Math.min(...selected.map((node) => node.y));
    this.state.beginHistoryBatch?.();
    try {
      const id = this.createNode(COLLECTION_TYPE, left - 12, top - 12, { select: false, history: false });
      const node = this.nodes.get(id);
      node.data.memberIds = selected.map((item) => item.id);
      node.data.collapsed = false;
      node.data.label = '收纳';
      this.applyContainerVisibility();
      this.refreshNode(node);
      this.selectNode(id);
      this.state.connectionManager?.redraw();
      return true;
    } finally {
      this.state.endHistoryBatch?.();
      this.scheduleHistory();
    }
  }

  toggleCollection(id = this.selectedId) {
    const node = this.nodes.get(id);
    if (!isCollectionNode(node)) return false;
    const expanding = node.data.collapsed;
    const left = node.x;
    const top = node.y;
    if (!expanding) node.data.expandedSize = { w: node.w, h: node.h };
    node.data.collapsed = !expanding;
    if (expanding && node.data.expandedSize) {
      if (node.data.manualSize) {
        node.w = node.data.expandedSize.w;
        node.h = node.data.expandedSize.h;
      }
    }
    this.applyContainerVisibility();
    const dx = left - node.x;
    const dy = top - node.y;
    node.x += dx;
    node.y += dy;
    node.container.style.left = `${node.x}px`;
    node.container.style.top = `${node.y}px`;
    if (expanding) this.containerDescendants(id).forEach((memberId) => {
      const member = this.nodes.get(memberId);
      member.x += dx;
      member.y += dy;
      member.container.style.left = `${member.x}px`;
      member.container.style.top = `${member.y}px`;
    });
    this.state.connectionManager?.redraw();
    this.refreshNode(node);
    this.updateFloatingToolbar();
    this.scheduleHistory();
    return true;
  }

  createGroupFromSelection() {
    const selected = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (this.groupBlockReason(selected)) return false;
    const rows = deriveGroupRows(selected);
    const top = Math.min(...selected.map((node) => node.y));
    this.state.beginHistoryBatch?.();
    try {
      const id = this.createNode(GROUP_TYPE, Math.min(...selected.map((node) => node.x)) - 12, top - 52, { select: false, history: false });
      const node = this.nodes.get(id);
      this.setGroupRows(node, rows);
      node.data.label = '群组';
      if (!this.rewireGroupOutputs(node, selected.map((item) => item.id))) {
        node.data.memberIds = [];
        this.deleteNode(id, false);
        errorHandler.show('无法创建群组：原有连线未能改接');
        return false;
      }
      this.layoutGroupMembers(id);
      this.refreshNode(node);
      this.selectNode(id);
      this.state.connectionManager?.redraw();
      return true;
    } finally {
      this.state.endHistoryBatch?.();
      this.scheduleHistory();
    }
  }

  rewireGroupOutputs(group, memberIds) {
    const manager = this.state.connectionManager;
    if (!manager) return true;
    const members = new Set(memberIds);
    const groupMembers = new Set(memberIdsOf(group.data));
    if (manager.connections.some(({ fromNodeId, toNodeId }) => fromNodeId === group.id && members.has(toNodeId))) return false;
    const replace = manager.connections.filter(({ fromNodeId, toNodeId }) => {
      const source = this.nodes.get(fromNodeId);
      const target = this.nodes.get(toNodeId);
      return members.has(fromNodeId) && !groupMembers.has(toNodeId) && !members.has(toNodeId)
        && (source?.type === 'text' || isGenerationNode(source))
        && (target?.type === 'text' || isGenerationNode(target) || target?.type === 'junction');
    });
    const targets = [...new Set(replace.map(({ toNodeId }) => toNodeId))]
      .filter((id) => !manager.connections.some((edge) => edge.fromNodeId === group.id && edge.toNodeId === id));
    if (manager.connections.length - replace.length + targets.length > 20000
      || targets.some((id) => !manager.canConnect(group.id, id))) return false;
    const added = [];
    for (const id of targets) {
      if (!manager.createConnection(group.id, id, false)) {
        added.forEach((targetId) => manager.removeConnection(group.id, targetId));
        return false;
      }
      added.push(id);
    }
    replace.forEach(({ fromNodeId, toNodeId }) => manager.removeConnection(fromNodeId, toNodeId));
    return true;
  }

  setGroupLayoutMode(id = this.selectedId, mode = 'auto') {
    if (mode !== 'auto' && mode !== 'free') return false;
    const node = this.nodes.get(id);
    if (!isGroupNode(node)) return false;
    const current = isFreeLayoutGroup(node) ? 'free' : 'auto';
    if (current === mode) return false;
    node.data.layoutMode = mode;
    if (mode === 'free') {
      node.data.manualSize = true;
      this.groupDragPreview?.clear();
    } else {
      node.data.manualSize = false;
      const members = memberIdsOf(node.data).map((memberId) => this.nodes.get(memberId)).filter(Boolean);
      this.setGroupRows(node, deriveGroupRows(members));
      this.layoutGroupMembers(id, false);
    }
    this.refreshNode(node);
    this.state.connectionManager?.redraw();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    this.scheduleHistory();
    this.state.saveProject?.(true);
    return true;
  }

  setGroupRows(group, rows) {
    const nonempty = rows.filter((row) => row.length);
    group.data.memberIds = nonempty.flat();
    group.data.rowSizes = nonempty.map((row) => row.length);
  }

  validGroupDrop(dragged, parent) {
    const preview = this.dragging?.groupDrop;
    if (!dragged || !preview) return null;
    const { group, memberIds, rowSizes } = preview;
    if (this.nodes.get(group.id) !== group || !isAutoLayoutGroup(group)
      || group.data.memberIds !== memberIds || group.data.rowSizes !== rowSizes
      || this.isCanvasHidden(group.id) || this.containerParentId(dragged.id) !== (parent?.id ?? null)
      || (parent ? parent !== group : this.memberLinkIllegal(group, dragged.id))) return null;
    return preview;
  }

  groupDropAt(group, ids, x, y, requireInside = true) {
    if (!isAutoLayoutGroup(group) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (requireInside && (x < group.x || x > group.x + group.w || y < group.y + 40 || y > group.y + group.h)) return null;
    const rows = groupRowGeometry(groupRows(group.data), this.nodes, group.x + 12, group.y + 52);
    return groupDrop(rows, ids, x, y, this.state.scale || 1);
  }

  layoutGroupMembers(id = this.selectedId, save = true) {
    const group = this.nodes.get(id);
    if (!isAutoLayoutGroup(group)) return false;
    const rows = groupRowGeometry(groupRows(group.data), this.nodes, group.x + 12, group.y + 52);
    let changed = false;
    for (const row of rows) {
      for (const { member, x, y } of row.slots) {
        if (member.x === x && member.y === y) continue;
        changed = true;
        Object.assign(member, { x, y });
        Object.assign(member.container.style, { left: `${x}px`, top: `${y}px` });
      }
    }
    const { w, h } = group;
    this.fitContainerBounds(group);
    if (!changed && group.w === w && group.h === h) return false;
    this.state.connectionManager?.redraw();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    if (save) this.scheduleHistory();
    return true;
  }

  dissolveCollection(id = this.selectedId) {
    const node = this.nodes.get(id);
    if (!isCollectionNode(node)) return false;
    this.state.beginHistoryBatch?.();
    try {
      node.data.memberIds = [];
      this.deleteNode(id, false);
      this.applyContainerVisibility();
      this.state.connectionManager?.redraw();
      return true;
    } finally {
      this.state.endHistoryBatch?.();
      this.scheduleHistory();
    }
  }

  groupOutputMembers(group) {
    const members = [];
    const seen = new Set();
    for (const raw of memberIdsOf(group.data)) {
      const member = this.nodes.get(Number(raw));
      if (!member || member.id === group.id || seen.has(member.id)) continue;
      if (member.type !== 'text' && !isGenerationNode(member)) continue;
      seen.add(member.id);
      members.push(member);
    }
    return members;
  }

  groupOutgoingTargets(group) {
    const targets = [];
    const seen = new Set();
    for (const edge of this.state.connectionManager?.connections || []) {
      if (edge.fromNodeId !== group.id || seen.has(edge.toNodeId)) continue;
      seen.add(edge.toNodeId);
      targets.push(edge.toNodeId);
    }
    return targets;
  }

  groupDissolveBlockReason(group) {
    const providers = this.groupOutputMembers(group);
    const targets = this.groupOutgoingTargets(group);
    if (targets.length && !providers.length) return '无法解散：群组没有可改接的文本或图片节点';
    const connections = this.state.connectionManager?.connections || [];
    const existing = new Set(connections.map((edge) => `${edge.fromNodeId}:${edge.toNodeId}`));
    let added = 0;
    for (const targetId of targets) {
      const target = this.nodes.get(targetId);
      if (!target) return '无法解散：下游节点不存在';
      for (const provider of providers) {
        const key = `${provider.id}:${target.id}`;
        if (existing.has(key)) continue;
        if (provider.id === target.id) return '无法解散：不能把节点连接到自己';
        if (!this.state.connectionManager.canConnectTypes(provider.type, target.type)) {
          const fromLabel = NODE_CONFIG[provider.type]?.label || provider.type;
          const toLabel = NODE_CONFIG[target.type]?.label || target.type;
          return `无法解散：${fromLabel}不能连接到${toLabel}`;
        }
        if (!this.state.connectionManager.canConnect(provider.id, target.id)) return '无法解散：连线会形成循环';
        existing.add(key);
        added += 1;
      }
    }
    const groupEdges = connections.filter((edge) => edge.fromNodeId === group.id || edge.toNodeId === group.id).length;
    if (connections.length - groupEdges + added > 20000) return '无法解散：连线将超过 20000 条';
    return '';
  }

  dissolveGroup(id = this.selectedId) {
    const group = this.nodes.get(Number(id));
    if (!isGroupNode(group)) return false;
    const reason = this.groupDissolveBlockReason(group);
    if (reason) {
      errorHandler.show(reason);
      return false;
    }
    const released = [];
    const seenMember = new Set();
    for (const raw of memberIdsOf(group.data)) {
      const memberId = Number(raw);
      if (!Number.isInteger(memberId) || memberId === group.id || seenMember.has(memberId) || !this.nodes.has(memberId)) continue;
      seenMember.add(memberId);
      released.push(memberId);
    }
    this.state.beginHistoryBatch?.();
    const created = [];
    try {
      const connectionManager = this.state.connectionManager;
      for (const targetId of this.groupOutgoingTargets(group)) {
        for (const provider of this.groupOutputMembers(group)) {
          if (connectionManager.connections.some((edge) => edge.fromNodeId === provider.id && edge.toNodeId === targetId)) continue;
          if (!connectionManager.createConnection(provider.id, targetId, false)) {
            created.forEach(([from, to]) => connectionManager.removeConnection(from, to));
            errorHandler.show('无法解散：连线未能建立');
            return false;
          }
          created.push([provider.id, targetId]);
        }
      }
      const liftedParents = [];
      for (const parent of this.nodes.values()) {
        if (!isCollectionNode(parent)) continue;
        const ids = memberIdsOf(parent.data);
        if (!ids.some((memberId) => Number(memberId) === group.id)) continue;
        const next = [];
        const seen = new Set();
        for (const raw of ids) {
          const current = Number(raw);
          const incoming = current === group.id ? released : [current];
          for (const memberId of incoming) {
            if (!Number.isInteger(memberId) || memberId === parent.id || seen.has(memberId) || !this.nodes.has(memberId)) continue;
            seen.add(memberId);
            next.push(memberId);
          }
        }
        parent.data.memberIds = next;
        liftedParents.push(parent);
      }
      group.data.memberIds = [];
      this.deleteNode(group.id, false);
      this.applyContainerVisibility();
      liftedParents.forEach((parent) => {
        if (this.nodes.has(parent.id)) this.refreshNode(parent);
      });
      connectionManager?.redraw();
      return true;
    } finally {
      this.state.endHistoryBatch?.();
      this.scheduleHistory();
    }
  }

  projectToCapsuleEdge(container, toward) {
    const cx = container.x + container.w / 2;
    return { x: toward.x < cx ? container.x : container.x + container.w, y: container.y + container.h / 2 };
  }

  connectionVisualPoints(fromId, toId) {
    const realFrom = this.getOutputPoint(fromId);
    const realTo = this.getInputPoint(toId);
    if (!realFrom || !realTo) return null;
    const fromOwner = this.collapsedCollectionAncestor(fromId);
    const toOwner = this.collapsedCollectionAncestor(toId);
    if (fromOwner && fromOwner === toOwner) return null;
    const fromBox = fromOwner ? this.nodes.get(fromOwner) : null;
    const toBox = toOwner ? this.nodes.get(toOwner) : null;
    const from = fromBox ? this.projectToCapsuleEdge(fromBox, toBox ? { x: toBox.x + toBox.w / 2, y: toBox.y + toBox.h / 2 } : realTo) : realFrom;
    const to = toBox ? this.projectToCapsuleEdge(toBox, fromBox ? { x: fromBox.x + fromBox.w / 2, y: fromBox.y + fromBox.h / 2 } : realFrom) : realTo;
    return { from, to };
  }

  getInputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    const { x, y, h } = this.groupDragPreview?.rect(node) ?? node;
    return { x, y: y + h / 2 };
  }

  getOutputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    const { x, y, w, h } = this.groupDragPreview?.rect(node) ?? node;
    return { x: x + w, y: y + h / 2 };
  }
}

// DOM/SVG node manager
// Nodes are rendered as HTML and inline SVG so text/icons stay sharp at any zoom.

import { icons as svgIcons } from './icons.js';
import { ImageAnnotationEditor } from './ImageAnnotationEditor.js';
import { clearMarkdownFormatting, createMarkdownEditor, readMarkdownSource, renderMarkdownReadonly, supportsMarkdownWysiwyg, toggleMarkdownList } from './MarkdownEditor.js';
import { NodeEventHandler } from './NodeEventHandler.js';
import { NodeRenderer, themeInlineSvg } from './NodeRenderer.js';
import { NodeSerializer, cloneSerializable, numericAttr, clampPromptHeight, PROMPT_HEIGHT_MIN } from './NodeSerializer.js';
import { PlatformResolver } from './PlatformResolver.js';
import { ClipboardController } from './ClipboardController.js';
import { NodePreview } from './NodePreview.js';
import { CanvasImageManager, canvasImageAttributes } from './CanvasImageManager.js';
import { GenerationResultManager } from './GenerationResultManager.js';
import { escapeHtml } from './utils.js';
import { readSetting } from './settingsStore.js';
import { trapFocus } from './focusTrap.js';
import { alignGenerationDimension, calculateGenerationDimensions, normalizeRatio, resolveAutomaticRatio } from './generationRatioResolver.js';
import { apiErrorMessage, errorHandler, localizeGenerationError, responseErrorMessage } from './ErrorHandler.js';
import { zip } from 'fflate';
import { imageDownloadExtension } from './imageDownload.js';
import { NODE_W, NODE_H, IMAGE_GENERATION_TYPE, GENERATION_MIN_LONG_SIDE, GENERATION_MIN_SHORT_SIDE, GENERATION_MULTI_COLUMNS, GENERATION_MULTI_GRID_HORIZONTAL_SPACE, PREVIEW_COLUMNS, GROUP_DEFAULT_COLUMNS, COLLECTION_COLORS, PREVIEW_MIN_COLUMNS, PREVIEW_TILE_SIZE, PREVIEW_GAP, PREVIEW_PADDING, MAX_REFERENCE_IMAGES, isGenerationNode, isPreviewNode, isTextNode, isCollectionNode, isGroupNode, isContainerNode, COLLECTION_TYPE, GROUP_TYPE, NODE_CONFIG, TEXT_DEFAULTS, GENERATION_DEFAULTS, storedNodeType, memberIdsOf } from './constants.js';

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

const LAYOUT_ARRANGE_COLUMN_GAP = 60;
const LAYOUT_ARRANGE_ROW_GAP = 30;
const LAYOUT_ARRANGE_GROUP_GAP = 80;

const PARAM_ICONS = {
  background: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M8.40652 1.47318C8.29043 1.38235 8.14726 1.33301 7.99986 1.33301C7.85245 1.33301 7.70929 1.38235 7.59319 1.47318C6.32653 2.43985 2.58653 5.59318 2.60653 9.26651C2.60653 12.2398 5.02653 14.6665 8.00653 14.6665C10.9865 14.6665 13.4065 12.2465 13.4065 9.27318C13.4132 5.65318 9.66652 2.44651 8.40652 1.47318Z" stroke-miterlimit="10" stroke-linecap="round" stroke-linejoin="round" stroke="#1C2024"/><path d="M10.9839 9.31348C10.9176 9.94354 10.6536 10.5365 10.2297 11.0073C9.8058 11.4781 9.24372 11.8026 8.62402 11.9343" stroke-linecap="round" stroke="#1C2024"/></svg>`,
  aiEdit: `<svg width="32" height="32" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M27.2733 23.3909L31.5733 25.3336L27.2733 27.2749L25.3333 31.5736L23.392 27.2763L19.0933 25.3336L23.392 23.3923L25.3333 19.0936L27.2733 23.3909ZM29.8867 8.66694L11.0587 27.4936C10.6873 27.8655 10.2462 28.1605 9.76076 28.3618C9.27529 28.5631 8.7549 28.6668 8.22933 28.6669H2L2.00133 22.4376C2.00121 21.377 2.42229 20.3598 3.172 19.6096L22 0.780273L29.8867 8.66694ZM8.10267 3.89361L10.992 5.33361L8.10267 6.77094L6.66667 9.65894L5.22933 6.77094L2.34133 5.33361L5.22933 3.89361L6.66667 1.00827L8.10267 3.89361ZM4.66667 26.0003H8.22933C8.40451 26.0001 8.57792 25.9653 8.73967 25.8981C8.90142 25.8308 9.04833 25.7323 9.172 25.6083L11.448 23.3336L7.33333 19.2189L5.05867 21.4936C4.8086 21.7436 4.66808 22.0827 4.668 22.4363L4.66667 26.0003Z" fill="var(--Colors-Neutral-Neutral-Alpha-4)" fill-opacity="1"/></svg>`,
  platform: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.20443 6.84028C4.60149 6.83402 4.90959 7.00855 5.14096 7.1938C5.35155 7.36242 5.56751 7.60143 5.71517 7.74946L6.7806 8.81392L7.43978 9.48188C7.65394 9.69629 7.85804 9.89905 8.03939 10.0786C8.21439 10.2518 8.37491 10.4094 8.50228 10.5366L8.76791 10.811L8.76889 10.812C9.01198 11.09 9.18248 11.4475 9.15658 11.8588C9.13097 12.2635 8.92002 12.6292 8.58627 12.9438L8.58724 12.9448C8.44281 13.0898 8.22928 13.3351 7.79037 13.6909C6.92222 14.3937 4.86332 15.0795 3.03549 13.6713L1.68685 15.02C1.49162 15.215 1.17503 15.215 0.979823 15.02C0.784679 14.8247 0.784762 14.5082 0.979823 14.3129L2.33041 12.9624C1.72061 12.162 1.29555 11.0389 1.64486 9.56587C1.78976 8.93999 2.18401 8.28357 2.69467 7.7729C2.86985 7.59772 3.08607 7.36202 3.30013 7.19185C3.52518 7.01297 3.81887 6.84412 4.19174 6.84028H4.20443ZM4.20443 7.84028C4.14483 7.84034 4.06409 7.86308 3.92318 7.97505C3.76846 8.09803 3.62581 8.25582 3.4017 8.47993C2.99606 8.88559 2.71294 9.38306 2.61849 9.79341L2.61752 9.79634C2.30765 11.1031 2.77575 12.0114 3.36361 12.6381C4.7989 13.9951 6.49334 13.4535 7.16049 12.9135L7.41049 12.7016C7.62573 12.5091 7.74763 12.3709 7.87826 12.2397L7.8851 12.2319L7.89291 12.226C8.10848 12.0259 8.15327 11.8783 8.15853 11.7963C8.16366 11.7154 8.13538 11.6067 8.01596 11.4702C7.95547 11.402 7.70859 11.1571 7.33627 10.7885C6.97456 10.4305 6.51733 9.97665 6.06869 9.51606L5.014 8.46333C4.79715 8.24687 4.6731 8.0999 4.51596 7.97407C4.37931 7.86469 4.29275 7.83839 4.21713 7.84028H4.20443ZM14.3128 0.979931C14.508 0.784599 14.8245 0.784769 15.0199 0.979931C15.2151 1.17505 15.2158 1.49161 15.0208 1.68696L13.6693 3.03853C14.2802 3.84035 14.7106 4.97119 14.3626 6.44478L14.3636 6.44575C14.2187 7.07214 13.8242 7.73048 13.3128 8.24263C13.1379 8.41753 12.9206 8.65342 12.7064 8.82368C12.4812 9.00265 12.1872 9.17076 11.8138 9.17427L11.8148 9.17524C11.8116 9.17532 11.8082 9.17421 11.805 9.17427L11.8021 9.17524C11.4241 9.18154 11.136 9.0414 10.9056 8.86177C10.8375 8.80869 10.7695 8.74556 10.7025 8.6811L10.0169 9.35103C9.81931 9.54351 9.50267 9.53968 9.3099 9.34224C9.11711 9.14468 9.12124 8.82809 9.31869 8.6352L9.9974 7.97114L9.22592 7.19966C8.81161 6.77377 8.38783 6.3541 8.03842 6.00825L7.36264 6.68892C7.16804 6.88464 6.85146 6.88624 6.6556 6.69185C6.45977 6.49715 6.45896 6.17967 6.65365 5.98384L7.33334 5.29927C7.29255 5.25724 7.25726 5.2255 7.23568 5.20063C6.99313 4.92293 6.82324 4.56523 6.84896 4.15474C6.8748 3.74407 7.08995 3.37207 7.43197 3.05415C7.57547 2.90895 7.78937 2.66733 8.21615 2.32173C9.08137 1.62001 11.135 0.920103 12.9642 2.32856L14.3128 0.979931ZM12.637 3.36372C11.2028 2.00658 9.51485 2.55567 8.84603 3.0981C8.45975 3.41088 8.30255 3.59761 8.12631 3.77388L8.11947 3.78071L8.11264 3.78657C7.89668 3.98731 7.85119 4.13524 7.84603 4.21724C7.84224 4.2779 7.85818 4.35385 7.91635 4.44575L7.98959 4.54341L7.99154 4.54536C8.02807 4.58744 8.16153 4.71996 8.38998 4.9477C8.77461 5.32836 9.36362 5.90739 9.93783 6.49751L11.056 7.61567L11.4271 7.97407L11.4173 7.98286C11.4513 8.01492 11.4847 8.04454 11.5208 8.0727C11.6231 8.15243 11.6948 8.1776 11.7894 8.17524H11.8021C11.8616 8.17522 11.943 8.15285 12.0843 8.04048C12.2391 7.91742 12.3811 7.75931 12.6048 7.5356C13.0105 7.12927 13.2939 6.63183 13.389 6.22114V6.21821C13.6987 4.91123 13.2255 3.99129 12.637 3.36372Z" fill="#1C2024"/></svg>`,
  model: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M8 0.832031C8.27216 0.832096 8.53672 0.927675 8.74609 1.10156C8.95508 1.27541 9.09749 1.51695 9.14746 1.78418L9.84766 5.48828C9.87886 5.65264 9.95885 5.80553 10.0771 5.92383C10.1956 6.04205 10.3473 6.12226 10.5117 6.15332L14.2168 6.85352C14.4843 6.90356 14.7255 7.04552 14.8994 7.25488C15.0731 7.4642 15.1689 7.72797 15.1689 8C15.1689 8.27216 15.0733 8.53672 14.8994 8.74609C14.7255 8.95534 14.4833 9.09746 14.2158 9.14746L14.2148 9.14648L10.5117 9.84766C10.3471 9.87877 10.1956 9.95868 10.0771 10.0771C9.95868 10.1956 9.87877 10.3471 9.84766 10.5117L9.14648 14.2148L9.14746 14.2158C9.09746 14.4833 8.95534 14.7255 8.74609 14.8994C8.53672 15.0733 8.27216 15.1689 8 15.1689C7.72797 15.1689 7.4642 15.0731 7.25488 14.8994C7.0457 14.7257 6.90367 14.484 6.85352 14.2168L6.15332 10.5117C6.12226 10.3473 6.04205 10.1956 5.92383 10.0771C5.80553 9.95885 5.65361 9.87886 5.48926 9.84766L1.78418 9.14648C1.51702 9.09648 1.27537 8.95503 1.10156 8.74609C0.927675 8.53672 0.832096 8.27216 0.832031 8C0.8321 7.72786 0.927694 7.46425 1.10156 7.25488C1.27522 7.04587 1.51616 6.9037 1.7832 6.85352L5.48828 6.15332C5.6527 6.12214 5.80549 6.04217 5.92383 5.92383C6.04217 5.80549 6.12214 5.65368 6.15332 5.48926L6.85352 1.7832C6.9037 1.51616 7.04587 1.27522 7.25488 1.10156C7.46425 0.927694 7.72786 0.8321 8 0.832031ZM8 1.83203C7.96124 1.8321 7.92339 1.84536 7.89355 1.87012C7.86374 1.89488 7.84412 1.9297 7.83691 1.96777L7.83594 1.96875L7.13574 5.6748C7.06724 6.03681 6.89139 6.37033 6.63086 6.63086C6.37033 6.89139 6.03681 7.06724 5.6748 7.13574L1.96875 7.83594L1.96777 7.83691C1.9297 7.84412 1.89488 7.86374 1.87012 7.89355C1.84536 7.92339 1.8321 7.96124 1.83203 8C1.83209 8.03863 1.84552 8.07666 1.87012 8.10645C1.89488 8.13612 1.9298 8.15689 1.96777 8.16406L5.6748 8.86523C6.03675 8.93376 6.37037 9.10963 6.63086 9.37012C6.89126 9.6307 7.06736 9.96417 7.13574 10.3262L7.83594 14.0312L7.83691 14.0322C7.84408 14.0702 7.86386 14.1051 7.89355 14.1299C7.92335 14.1545 7.96134 14.1689 8 14.1689C8.03876 14.1689 8.07661 14.1546 8.10645 14.1299C8.1363 14.1051 8.15689 14.0704 8.16406 14.0322L8.86523 10.3262C8.93366 9.96396 9.10947 9.63077 9.37012 9.37012C9.63077 9.10947 9.96396 8.93366 10.3262 8.86523L14.0312 8.16406C14.0694 8.15689 14.1051 8.1363 14.1299 8.10645C14.1546 8.07661 14.1689 8.03876 14.1689 8C14.1689 7.96134 14.1545 7.92335 14.1299 7.89355C14.1051 7.86386 14.0702 7.84408 14.0322 7.83691L14.0312 7.83594L10.3262 7.13574C9.96417 7.06736 9.6307 6.89126 9.37012 6.63086C9.10963 6.37037 8.93376 6.03675 8.86523 5.6748L8.16406 1.96875C8.15689 1.93077 8.13612 1.89488 8.10645 1.87012C8.07666 1.84552 8.03863 1.83209 8 1.83203Z" fill="#1C2024"/><path fill-rule="evenodd" clip-rule="evenodd" d="M2.66602 11.5C3.67843 11.5 4.49982 12.3206 4.5 13.333C4.5 14.3455 3.67854 15.167 2.66602 15.167C1.6538 15.1666 0.833008 14.3453 0.833008 13.333C0.833184 12.3209 1.65391 11.5004 2.66602 11.5ZM2.66602 12.5C2.20619 12.5004 1.83318 12.8731 1.83301 13.333C1.83301 13.793 2.20608 14.1666 2.66602 14.167C3.12625 14.167 3.5 13.7932 3.5 13.333C3.49982 12.8729 3.12614 12.5 2.66602 12.5Z" fill="#1C2024"/><path d="M13.333 0.833008C13.609 0.833008 13.8328 1.05702 13.833 1.33301V2.16699H14.667C14.943 2.16717 15.167 2.39096 15.167 2.66699C15.1668 2.94287 14.9429 3.16682 14.667 3.16699H13.833V4C13.8328 4.27599 13.609 4.5 13.333 4.5C13.0571 4.49982 12.8332 4.27588 12.833 4V3.16699H12C11.724 3.16699 11.5002 2.94298 11.5 2.66699C11.5 2.39085 11.7239 2.16699 12 2.16699H12.833V1.33301C12.8332 1.05713 13.0571 0.833189 13.333 0.833008Z" fill="#1C2024"/></svg>`,
  play: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9.29334 4.22471C10.382 4.84317 11.2375 5.32917 11.8469 5.77436C12.4605 6.22261 12.9144 6.69113 13.0769 7.3088C13.1961 7.7618 13.1961 8.23827 13.0769 8.69127C12.9144 9.30893 12.4605 9.77747 11.8469 10.2257C11.2375 10.6709 10.382 11.1569 9.29341 11.7753C8.24181 12.3728 7.35501 12.8766 6.68181 13.1629C6.00321 13.4516 5.38453 13.5979 4.78325 13.4275C4.34135 13.3023 3.93928 13.0646 3.61538 12.7378C3.1758 12.2943 2.99935 11.6813 2.91587 10.9436C2.83299 10.2113 2.833 9.25267 2.83301 8.03347V7.96667C2.833 6.7474 2.83299 5.78877 2.91587 5.05647C2.99935 4.31877 3.1758 3.70578 3.61538 3.26227C3.93928 2.93549 4.34135 2.69781 4.78325 2.5726C5.38453 2.40221 6.00321 2.5485 6.68181 2.83714C7.35501 3.12348 8.24181 3.62727 9.29334 4.22471Z" fill="currentColor"/></svg>`,

  stop: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor"/></svg>`,
  textInput: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 3H14M2 8H10M2 13H12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  resolution: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M13.333 1.5C14.3454 1.5 15.1658 2.32064 15.166 3.33301V10C15.166 11.0125 14.3455 11.833 13.333 11.833H8.5V13.5H10.666C10.9422 13.5 11.166 13.7239 11.166 14C11.166 14.2761 10.9422 14.5 10.666 14.5H5.33301C5.05701 14.4998 4.83301 14.276 4.83301 14C4.83301 13.724 5.05701 13.5002 5.33301 13.5H7.5V11.833H2.66602C1.65378 11.8327 0.833008 11.0123 0.833008 10V3.33301C0.833184 2.32085 1.65389 1.50034 2.66602 1.5H13.333ZM2.66602 2.5C2.20618 2.50034 1.83318 2.87313 1.83301 3.33301V10C1.83301 10.46 2.20607 10.8327 2.66602 10.833H13.333C13.7932 10.833 14.166 10.4602 14.166 10V3.33301C14.1658 2.87292 13.7931 2.5 13.333 2.5H2.66602Z" fill="#1C2024"/></svg>`,
  count: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path fill-rule="evenodd" clip-rule="evenodd" d="M13.333 4.83301C14.3453 4.83301 15.1657 5.6538 15.166 6.66602V13.333C15.166 14.3455 14.3455 15.166 13.333 15.166H6.66602C5.6538 15.1657 4.83301 14.3453 4.83301 13.333V6.66602C4.83336 5.65402 5.65402 4.83336 6.66602 4.83301H13.333ZM6.66602 5.83301C6.2063 5.83336 5.83336 6.2063 5.83301 6.66602V13.333C5.83301 13.793 6.20608 14.1657 6.66602 14.166H13.333C13.7932 14.166 14.166 13.7932 14.166 13.333V6.66602C14.1657 6.20608 13.793 5.83301 13.333 5.83301H6.66602Z" fill="#1C2024"/><path d="M9.33301 0.833008C10.3423 0.833008 11.1657 1.65684 11.166 2.66602C11.166 2.94216 10.9422 3.16602 10.666 3.16602C10.3902 3.16566 10.166 2.94194 10.166 2.66602C10.1657 2.20912 9.78998 1.83301 9.33301 1.83301H2.66602C2.20934 1.83337 1.83337 2.20934 1.83301 2.66602V9.33301C1.83301 9.78998 2.20912 10.1657 2.66602 10.166C2.94194 10.166 3.16566 10.3902 3.16602 10.666C3.16602 10.9422 2.94216 11.166 2.66602 11.166C1.65684 11.1657 0.833008 10.3423 0.833008 9.33301V2.66602C0.833367 1.65706 1.65706 0.833367 2.66602 0.833008H9.33301Z" fill="#1C2024"/></svg>`,
  close: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="8" cy="8" r="8" fill="var(--Colors-Neutral-Neutral-1, #FCFCFD)"/><circle cx="8" cy="8" r="7.5" stroke="var(--Colors-Neutral-Neutral-Alpha-4, rgba(0, 0, 45, 0.0902))" stroke-opacity="1"/><path d="M10.6464 4.64644C10.8417 4.45118 11.1582 4.45119 11.3535 4.64644C11.5487 4.84169 11.5487 5.1582 11.3535 5.35347L8.70601 7.99995L11.3525 10.6464C11.5477 10.8417 11.5478 11.1582 11.3525 11.3535C11.1572 11.5486 10.8407 11.5487 10.6455 11.3535L7.99995 8.70698L5.35444 11.3535C5.15924 11.5487 4.8427 11.5486 4.64741 11.3535C4.45214 11.1582 4.45216 10.8417 4.64741 10.6464L7.29292 7.99995L4.64644 5.35347C4.45119 5.1582 4.45118 4.84169 4.64644 4.64644C4.8417 4.45119 5.15822 4.45118 5.35347 4.64644L7.99995 7.29292L10.6464 4.64644Z" fill="var(--Colors-Neutral-Neutral-12, #1C2024)"/></svg>`,
  previewArrowLeft: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M9.5 3.5L5 8L9.5 12.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  previewArrowRight: `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6.5 3.5L11 8L6.5 12.5" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  foldUp: `<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.33787 12.2499C4.13431 12.4365 3.81802 12.4228 3.63143 12.2192C3.44483 12.0156 3.45858 11.6994 3.66214 11.5128L7.22752 8.2445C7.32032 8.15936 7.42188 8.06618 7.51867 7.9981C7.63271 7.91788 7.79233 7.83353 8 7.83353C8.20767 7.83353 8.36729 7.91788 8.48134 7.9981C8.57812 8.06618 8.67968 8.15936 8.77249 8.2445L12.3379 11.5128C12.5414 11.6994 12.5552 12.0156 12.3686 12.2192C12.182 12.4228 11.8657 12.4365 11.6621 12.2499L8.11262 8.9962C8.06785 8.95515 8.03168 8.92203 8 8.89388C7.96832 8.92203 7.93216 8.95515 7.88738 8.9962L4.33787 12.2499Z" fill="#1C2024"/><path d="M4.33787 7.91655C4.13431 8.10314 3.81802 8.08939 3.63143 7.88583C3.44483 7.68227 3.45858 7.36599 3.66214 7.17939L7.22752 3.91112C7.32032 3.82599 7.42189 3.73281 7.51867 3.66473C7.63271 3.58451 7.79233 3.50016 8 3.50016C8.20767 3.50016 8.36729 3.5845 8.48134 3.66473C8.57812 3.73281 8.67968 3.82598 8.77248 3.91111L12.3379 7.17939C12.5414 7.36599 12.5552 7.68227 12.3686 7.88583C12.182 8.08939 11.8657 8.10314 11.6621 7.91655L8.11262 4.66282C8.06785 4.62178 8.03168 4.58866 8 4.56051C7.96832 4.58866 7.93216 4.62178 7.88738 4.66282L4.33787 7.91655Z" fill="#1C2024"/></svg>`,
  unfoldDown: `<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4.33787 3.63143C4.13431 3.44483 3.81802 3.45858 3.63143 3.66214C3.44483 3.8657 3.45858 4.18198 3.66214 4.36858L7.22752 7.63685C7.32032 7.72199 7.42188 7.81516 7.51867 7.88325C7.63271 7.96347 7.79233 8.04781 8 8.04781C8.20767 8.04781 8.36729 7.96347 8.48134 7.88325C8.57812 7.81516 8.67968 7.72199 8.77249 7.63685L12.3379 4.36858C12.5414 4.18198 12.5552 3.8657 12.3686 3.66214C12.182 3.45858 11.8657 3.44483 11.6621 3.63143L8.11262 6.88515C8.06785 6.92619 8.03168 6.95932 8 6.98747C7.96832 6.95932 7.93216 6.92619 7.88738 6.88515L4.33787 3.63143Z" fill="#1C2024"/><path d="M4.33787 7.9648C4.13431 7.7782 3.81802 7.79195 3.63143 7.99551C3.44483 8.19907 3.45858 8.51536 3.66214 8.70195L7.22752 11.9702C7.32032 12.0554 7.42189 12.1485 7.51867 12.2166C7.63271 12.2968 7.79233 12.3812 8 12.3812C8.20767 12.3812 8.36729 12.2968 8.48134 12.2166C8.57812 12.1485 8.67968 12.0554 8.77248 11.9702L12.3379 8.70195C12.5414 8.51536 12.5552 8.19907 12.3686 7.99551C12.182 7.79195 11.8657 7.7782 11.6621 7.9648L8.11262 11.2185C8.06785 11.2596 8.03168 11.2927 8 11.3208C7.96832 11.2927 7.93216 11.2596 7.88738 11.2185L4.33787 7.9648Z" fill="#1C2024"/></svg>`,
};

export class NodeManager {
  constructor(state) {
    this.state = state;
    this.renderer = new NodeRenderer(this);
    this.serializer = new NodeSerializer(this);
    this.platforms = new PlatformResolver(this);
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
      const handle = event.target.closest('[data-multi-selection-corner]');
      if (handle) {
        event.preventDefault();
        event.stopPropagation();
        this.startMultiSelectionResize(Number(handle.dataset.multiSelectionCorner), event);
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
    this.openGenerationParamsNodeId = null;
    this.forceOpenGenerationParams = false;
    this.openTextMenu = null;
    this.openTextParamsNodeId = null;
    this.apiSettings = { activePlatformId: '', platforms: [] };
    this.translationConfigured = false;
    this.optimizationStates = new WeakMap();
    this.translationNotice = null;
    this.translationNoticeTimer = null;
    this.inputTextPreview = null;
    this.lastTextSettings = { ...TEXT_DEFAULTS };
    this.lastGenerationSettings = this.getGenerationSettings(GENERATION_DEFAULTS);
    this.lastTextPointerDown = { id: null, time: 0 };
    this.lastGenerationResultPointerDown = { id: null, index: -1, time: 0 };
    this.clipboard = { nodes: [], connections: [] };
    this.eventHandler = new NodeEventHandler(this, this.state);
    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest('.floating-toolbar')) this.closeFloatingMenus();
      if (!event.target.closest('.generation-param-menu, .generation-param-trigger')) this.closeGenerationMenu();
      if (!event.target.closest('.text-node-param-menu, .text-node-param-btn')) this.closeTextMenu();
      const clickedToolbarOrTile = event.target.closest('.generation-result-tile.generation-tile-success, .floating-toolbar');
      if (!clickedToolbarOrTile) this.clearGenerationResultSelection();
      // 必须使用捕获阶段：节点内 pointerdown 处理器普遍调用 stopPropagation，冒泡阶段会被拦截
    }, true);
    document.addEventListener('keydown', (event) => {
      if (!this.generationFullscreen || event.key !== 'Escape') return;
      if (this.state.promptTemplateLibrary?.root?.classList.contains('is-open') || this.generationFullscreen.overlay.closest('[inert]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      this.closeGenerationFullscreen();
    }, true);
    this.floatingToolbar = this.createFloatingToolbar();
    this.imageAnnotationEditor = new ImageAnnotationEditor({ icon: (name) => this.inlineIcon(name) });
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
    for (const node of this.nodes.values()) this.reconcileNodePlatform(node);
    this.lastTextSettings = this.recentPlatformSettings(this.lastTextSettings, 'text');
    this.lastGenerationSettings = {
      ...this.lastGenerationSettings,
      ...this.recentPlatformSettings(this.lastGenerationSettings, 'image'),
    };
    this.refreshAllNodeVisuals();
  }

  translationConfigError() {
    return this.translationConfigured ? '' : '请先在 API 配置的“优化”中配置可用的默认模型';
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

  recentPlatformSettings(settings, kind) {
    return this.platforms.recentPlatformSettings(settings, kind);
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
    if (mode === 'annotation') return this.openImageAnnotation(nodeId);
    if (mode === 'local-redraw') return this.openLocalRedraw(nodeId);
    if (mode === 'crop') return this.openImageCrop(nodeId);
    if (mode === 'expand') return this.openImageExpand(nodeId);
    const label = { expand: '扩图' }[mode];
    return false;
  }

  async openImageCrop(nodeId) {
    const node = this.nodes.get(nodeId);
    const source = this.annotationSource(node);
    if (!source) return false;
    if (this.imageAnnotationEditor.opened) {
      this.imageAnnotationEditor.setMode('crop');
      return true;
    }
    this.hideFloatingToolbar();
    return this.imageAnnotationEditor.open({
      mode: 'crop',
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
    if (source.kind === 'result' && source.successCount > 1) {
      await this.createPreviewDerivedNode({ ...source.result, id: `crop-${globalThis.crypto?.randomUUID?.() || Date.now()}`, url: persistedUrl, width, height }, 'split');
      await this.state.saveProject?.(true);
      return true;
    }
    const data = this.ensureGenerationData(node);
    if (source.kind === 'result') {
      const result = data.results[source.resultIndex];
      if (!result) throw new Error('原图片结果已不存在');
      data.results[source.resultIndex] = { ...result, url: persistedUrl, width, height, status: 'success' };
      data.status = 'success';
      this.applyGenerationRatio(node);
    } else {
      const size = this.getIdleGenerationSize(width, height, node.w);
      data.image = persistedUrl;
      data.idleImageWidth = width;
      data.idleImageHeight = height;
      data.idleImageRatio = size.ratio;
      node.w = size.width;
      node.h = size.height;
    }
    this.clearGenerationParameters(data);
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    await this.state.saveProject?.(true);
    return true;
  }
  async openImageExpand(nodeId) {
    const node = this.nodes.get(nodeId);
    const source = this.annotationSource(node);
    if (!source) return false;
    if (this.imageAnnotationEditor.opened) {
      this.imageAnnotationEditor.setMode('expand');
      return true;
    }
    this.hideFloatingToolbar();
    return this.imageAnnotationEditor.open({
      mode: 'expand',
      url: source.url,
      onApplyAnnotation: (output) => this.applyImageAnnotation(nodeId, source, output),
      onApplyLocalRedraw: (output) => this.applyLocalRedraw(nodeId, source, output),
      onApplyCrop: (output) => this.applyImageCrop(nodeId, source, output),
      onApplyExpand: (output) => this.applyImageExpand(nodeId, source, output),
      onModeChange: (mode) => this.openImageEditMode(nodeId, mode),
      onClose: () => this.updateFloatingToolbar(),
    });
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
      const size = this.getIdleGenerationSize(width, height, sourceNode.w);
      const inputId = this.createNode(IMAGE_GENERATION_TYPE, sourceNode.x, sourceNode.y + sourceNode.h + 80);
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

      if (!this.state.connectionManager?.createConnection(inputId, targetId, false)) throw new Error('扩图节点连接失败，请重试');
      this.selectNode(targetId);
      this.state.focusSelection?.();
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  async openLocalRedraw(nodeId) {
    const node = this.nodes.get(nodeId);
    const source = this.annotationSource(node);
    if (!source) return false;
    if (this.imageAnnotationEditor.opened) {
      this.imageAnnotationEditor.setMode('local-redraw');
      return true;
    }
    this.hideFloatingToolbar();
    return this.imageAnnotationEditor.open({
      mode: 'local-redraw',
      url: source.url,
      onApplyAnnotation: (output) => this.applyImageAnnotation(nodeId, source, output),
      onApplyLocalRedraw: (output) => this.applyLocalRedraw(nodeId, source, output),
      onApplyCrop: (output) => this.applyImageCrop(nodeId, source, output),
      onApplyExpand: (output) => this.applyImageExpand(nodeId, source, output),
      onModeChange: (mode) => this.openImageEditMode(nodeId, mode),
      onClose: () => this.updateFloatingToolbar(),
    });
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
      const sourceSize = this.getIdleGenerationSize(width, height, sourceNode.w);
      const maskNodeId = this.createNode(IMAGE_GENERATION_TYPE, sourceNode.x, sourceNode.y + sourceNode.h + 80);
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

      const targetId = this.createNode(IMAGE_GENERATION_TYPE, sourceNode.x + sourceNode.w + 80, sourceNode.y);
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
      this.selectNode(targetId);
      this.state.focusSelection?.();
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  async openImageAnnotation(nodeId) {
    const node = this.nodes.get(nodeId);
    const source = this.annotationSource(node);
    if (!source) return false;
    this.hideFloatingToolbar();
    return this.imageAnnotationEditor.open({
      url: source.url,
      onApplyAnnotation: (output) => this.applyImageAnnotation(nodeId, source, output),
      onApplyLocalRedraw: (output) => this.applyLocalRedraw(nodeId, source, output),
      onApplyCrop: (output) => this.applyImageCrop(nodeId, source, output),
      onApplyExpand: (output) => this.applyImageExpand(nodeId, source, output),
      onModeChange: (mode) => this.openImageEditMode(nodeId, mode),
      onClose: () => this.updateFloatingToolbar(),
    });
  }

  async applyImageAnnotation(nodeId, source, { dataUrl, width, height }) {
    const persistedUrl = await this.state.persistAsset?.(dataUrl, 'output', `annotation-${Date.now()}.png`);
    if (!persistedUrl) throw new Error('标注图片保存失败，请重试');
    const node = this.nodes.get(nodeId);
    if (!node || !isGenerationNode(node)) throw new Error('原图片节点已不存在');

    if (source.kind === 'result' && source.successCount > 1) {
      await this.createPreviewDerivedNode({
        ...source.result,
        id: `annotation-${globalThis.crypto?.randomUUID?.() || Date.now()}`,
        url: persistedUrl,
        width,
        height,
      }, 'split');
      await this.state.saveProject?.(true);
      return true;
    }

    const data = this.ensureGenerationData(node);
    if (source.kind === 'result') {
      const result = data.results[source.resultIndex];
      if (!result) throw new Error('原图片结果已不存在');
      data.results[source.resultIndex] = { ...result, url: persistedUrl, width, height, status: 'success' };
      data.status = 'success';
      this.applyGenerationRatio(node);
    } else {
      const size = this.getIdleGenerationSize(width, height, node.w);
      data.image = persistedUrl;
      data.idleImageWidth = width;
      data.idleImageHeight = height;
      data.idleImageRatio = size.ratio;
      node.w = size.width;
      node.h = size.height;
    }
    this.clearGenerationParameters(data);
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    await this.state.saveProject?.(true);
    return true;
  }

  async downloadImagesAsZip(items, filename = `images-${Date.now()}.zip`) {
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
    
    // 并发控制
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
        const fileName = item.nodeId
          ? `node-${item.nodeId}-${item.index ?? 0}${suffix}`
          : `image-${globalIndex + 1}${suffix}`;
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
      const archive = await new Promise((resolve, reject) => 
        zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data))
      );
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
      { action: 'text-fullscreen', iconClass: 'floating-edit-menu-icon', title: '全屏编辑', types: ['text'] },
      { action: 'group-selection', icon: 'folder', title: '群组', types: ['multiple'], multiFixed: true, minCount: 2 },
      { action: 'collect-selection', icon: 'collection-outline', title: '收纳', types: ['multiple'], multiFixed: true, minCount: 2 },
      { action: 'collection-color-menu', icon: 'color-settings', title: '颜色', types: ['collection'] },
      { action: 'dissolve-collection', icon: 'dissolve', title: '解散', types: ['collection'] },
      { action: 'dissolve-group', icon: 'dissolve', title: '解散', types: ['group'] },
      { separatorFor: 'batch-download' },
      { action: 'batch-download', icon: 'preview-download', title: '批量下载', types: ['multiple'], batchDownload: true },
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
      const { action, icon, iconClass, title, types } = config;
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
      if (action === 'edit' || action === 'collection-color-menu') {
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
      }
      
      const iconEl = document.createElement('span');
      iconEl.className = iconClass || 'floating-toolbar-icon';
      if (icon) iconEl.innerHTML = this.inlineIcon(icon);
      button.appendChild(iconEl);
      
      const labelEl = document.createElement('span');
      labelEl.textContent = title;
      button.appendChild(labelEl);
      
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

      if (action === 'edit' || action === 'collection-color-menu') {
        const color = action === 'collection-color-menu';
        const menu = color ? colorMenu : editMenu;
        const className = color ? 'is-color-menu-open' : 'is-edit-menu-open';
        const wasOpen = toolbar.classList.contains(className);
        
        // edit按钮：已打开时点击不关闭，未打开时才打开
        if (action === 'edit' && wasOpen) return;
        
        this.closeFloatingMenus();
        toolbar.classList.toggle(className, !wasOpen);
        menu.style.left = `${button.offsetLeft}px`;
        button.setAttribute('aria-expanded', String(!wasOpen));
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
          void this.runGeneration(nodeId);
          break;
        case 'batch-download': {
          const ids = this.batchImageIds(undefined, (id) => this.hasDownloadableImage(id));
          const items = [];
          for (const id of ids) {
            const n = this.nodes.get(id);
            if (!n) continue;
            // results数组
            if (n.data.results) {
              n.data.results.forEach((result, idx) => {
                if (result?.status === 'success' && result.url) {
                  items.push({ url: result.url, nodeId: id, index: idx });
                }
              });
            }
            // 单图
            if (n.data.image && !items.some((item) => item.url === n.data.image)) {
              items.push({ url: n.data.image, nodeId: id, index: 0 });
            }
          }
          await this.downloadImagesAsZip(items);
          break;
        }
        case 'batch-run': {
          for (const id of this.batchImageIds()) void this.runGeneration(id);
          break;
        }
        case 'group-selection':
          this.createGroupFromSelection();
          break;
        case 'collect-selection':
          this.createCollectionFromSelection();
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
        case 'dissolve-group':
          this.dissolveGroup(nodeId);
          break;
        case 'crop':
        case 'annotation':
        case 'local-redraw':
        case 'expand':
          await this.openImageEditMode(nodeId, action);
          break;
        case 'generate':
          this.openGenerationParams(nodeId);
          break;
        case 'regenerate':
          this.openGenerationParams(nodeId);
          break;
        case 'map': {
          const data = this.ensureGenerationData(node);
          const selectedIndex = Number.isInteger(data.selectedResultIndex) ? data.selectedResultIndex : -1;
          const successResults = (data.results || []).filter((result) => result?.status === 'success' && result.url);
          let sourceId = nodeId;
          if (successResults.length > 1 && selectedIndex >= 0 && data.results?.[selectedIndex]?.status === 'success') {
            sourceId = await this.splitGenerationResult(nodeId, selectedIndex);
            if (!sourceId) break;
          }
          const source = this.nodes.get(sourceId);
          if (!source) break;
          const generationId = this.createNode(IMAGE_GENERATION_TYPE, source.x + source.w + 80, source.y);
          this.state.connectionManager?.createConnection(sourceId, generationId);
          this.selectNode(generationId);
          this.state.focusSelection?.();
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
          await this.downloadImagesAsZip(items);
          break;
        }
      }
    }, true); // 使用捕获阶段确保能捕获到事件
    
    document.body.appendChild(toolbar);
    return toolbar;
  }

  closeFloatingMenus() {
    if (!this.floatingToolbar) return;
    this.floatingToolbar.classList.remove('is-edit-menu-open', 'is-color-menu-open');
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

  hasDownloadableImage(id) {
    const node = this.nodes.get(id);
    return Boolean(node?.data.image || node?.data.results?.some((r) => r?.status === 'success' && r.url));
  }

  updateFloatingToolbar() {
    if (!this.floatingToolbar) return;
    if (this.state.isPanning || !this.selectedIds.size) {
      this.hideFloatingToolbar();
      return;
    }

    const selected = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (!selected.length) return this.hideFloatingToolbar();
    const node = selected.length === 1 ? selected[0] : null;
    if (node?.type === 'junction') return this.hideFloatingToolbar();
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
    const showBatchDownload = buttonType === 'multiple' && this.batchImageIds(selected, (id) => this.hasDownloadableImage(id)).length > 0;
    if (isCollectionNode(node)) this.floatingToolbar.querySelectorAll('.floating-color-menu-item').forEach((item) => {
      item.setAttribute('aria-checked', String(item.dataset.color === node.data.color));
    });
    this.floatingToolbar.querySelectorAll('.floating-toolbar-btn').forEach((button) => {
      const matches = button.dataset.buttonTypes.split(',').includes(buttonType);
      let show = matches;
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
    requestAnimationFrame(() => {
      const x = (left + right) / 2 * this.state.scale + this.state.position.x - this.floatingToolbar.offsetWidth / 2;
      const y = top * this.state.scale + this.state.position.y - this.floatingToolbar.offsetHeight - 10;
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
      bounds.innerHTML = '<i data-multi-selection-corner="0"></i><i data-multi-selection-corner="1"></i><i data-multi-selection-corner="2"></i><i data-multi-selection-corner="3"></i>';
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

  // 连通节点作为整体按固定网格排列，组件内部位置不变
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
    }).sort((a, b) => a.y - b.y || a.x - b.x || a.nodes[0].id - b.nodes[0].id);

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
    this.closeGenerationFullscreen(false);
    this.serializer.restoreNodes(savedNodes);
  }

  createNode(type, x, y, options = {}) {
    const id = this.nextId++;
    const cfg = NODE_CONFIG[type] || NODE_CONFIG.text;
    const isGeneration = isGenerationNode({ type });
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
        ...(isGeneration ? this.lastGenerationSettings : this.lastTextSettings),
        ...(isGeneration ? { count: 1, background: 'opaque' } : {}),
        ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
        ...(type === COLLECTION_TYPE ? { memberIds: [], collapsed: false, color: 'neutral', label: '收纳' } : {}),
        ...(type === GROUP_TYPE ? { memberIds: [], columns: GROUP_DEFAULT_COLUMNS, label: '群组' } : {}),
        image: null, status: 'idle',
      },
      container: null,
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
      ...(type === GROUP_TYPE ? { columns: GROUP_DEFAULT_COLUMNS } : {}),
      ...cloneSerializable(saved.data || {}),
    };
    // 同 restoreNodes：展开在最后，需在其后把 promptHeight 归一为区间内的数字
    data.promptHeight = clampPromptHeight(data.promptHeight, isGeneration ? 120 : 116);
    if (isContainerNode({ type })) data.memberIds = memberIdsOf(data);
    if (type === COLLECTION_TYPE && !COLLECTION_COLORS.includes(data.color)) data.color = 'neutral';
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

  removePreviewImage(id, index) {
    return this.preview.removePreviewImage(id, index);
  }

  openPreviewImage(nodeId, imageId, compare, trigger) {
    return this.preview.openPreviewImage(nodeId, imageId, compare, trigger);
  }

  openGenerationResult(nodeId, resultIndex, trigger) {
    return this.results.openGenerationResult(nodeId, resultIndex, trigger);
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

  measureImageSize(url, fallbackWidth = 0, fallbackHeight = 0) {
    const fallback = {
      width: Math.max(0, Number(fallbackWidth) || 0),
      height: Math.max(0, Number(fallbackHeight) || 0),
    };
    if (!url) return Promise.resolve(fallback);
    const cleanUrl = url.split('?')[0];
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve({
        width: image.naturalWidth || fallback.width,
        height: image.naturalHeight || fallback.height,
      });
      image.onerror = () => resolve(fallback);
      image.src = cleanUrl;
    });
  }

  async createPreviewDerivedNode(image, mode, { naturalWidth = 0, naturalHeight = 0, position: requestedPosition = null, focus = true } = {}) {
    this.state.beginHistoryBatch?.();
    try {
      const rerun = mode === 'rerun';
      const split = mode === 'split';
      const savedResult = split || mode === 'send' || mode === 'img2img';
      const meta = image.meta || {};
      const measured = await this.measureImageSize(image.url, naturalWidth || image.width, naturalHeight || image.height);
      const storedWidth = Number(image.width);
      const storedHeight = Number(image.height);
      const imageWidth = Math.max(1, measured.width || storedWidth || Number(naturalWidth) || 1);
      const imageHeight = Math.max(1, measured.height || storedHeight || Number(naturalHeight) || 1);
      const imageSize = this.getIdleGenerationSize(imageWidth, imageHeight);
      const layoutWidth = rerun ? NODE_W : imageSize.width + (mode === 'img2img' ? 80 + NODE_W : 0);
      const layoutHeight = rerun ? NODE_H : Math.max(imageSize.height, NODE_H);
      const position = requestedPosition || this.findFreeNodePosition(layoutWidth, layoutHeight);
      const nodeId = this.createNode(IMAGE_GENERATION_TYPE, position.x, position.y);
      const node = this.nodes.get(nodeId);
      if (!node) return false;
      const data = this.ensureGenerationData(node);
      if (rerun || savedResult) {
        Object.assign(data, this.getGenerationSettings({ ...GENERATION_DEFAULTS, ...(meta.request || {}) }));
        this.reconcilePlatformData(data, 'image');
        data.prompt = meta.prompt || '';
        data.localReferences = [...new Set((meta.refs || []).map((ref) => ref?.url).filter(Boolean))];
        data.localRedraw = meta.request?.localRedraw ? { ...meta.request.localRedraw } : null;
      } else {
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
        selectedId = this.createNode(IMAGE_GENERATION_TYPE, position.x + node.w + 80, position.y);
        const target = this.nodes.get(selectedId);
        if (target) {
          this.applyImageGenerationSettings(target, meta);
          target.data.count = 1;
          this.calculateGenerationSize(target);
          this.refreshGenerationNode(target);
        }
        this.state.connectionManager?.createConnection(nodeId, selectedId);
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
    if (action === 'rerun') return this.createPreviewDerivedNode(image, 'rerun');
    if (action === 'img2img') return this.createPreviewDerivedNode(image, 'img2img', { naturalWidth, naturalHeight });
    if (action === 'send') return this.createPreviewDerivedNode(image, 'send', { naturalWidth, naturalHeight });
    return false;
  }

  addGenerationReference(node, url) {
    if (!url) return;
    const data = this.ensureGenerationData(node);
    data.localReferences = [...new Set([...(data.localReferences || []), url])];
    this.refreshGenerationNode(node);
    void this.fitGenerationRatioToFirstImage(node.id);
    this.scheduleHistory();
  }

  applyImageGenerationSettings(node, meta = {}) {
    const data = this.ensureGenerationData(node);
    Object.assign(data, this.getGenerationSettings({ ...GENERATION_DEFAULTS, ...(meta.request || {}) }));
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
    const minWidth = this.getGenerationImageMinWidth(ratio);
    const width = currentWidth != null ? Math.max(minWidth, Number(currentWidth) || NODE_W) : minWidth;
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
    // 新设置图片时使用最小尺寸，更新现有图片时保持宽度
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
      const tileWidth = (width - 2 - GENERATION_MULTI_GRID_HORIZONTAL_SPACE) / GENERATION_MULTI_COLUMNS;
      const rows = Math.ceil(resultCount / GENERATION_MULTI_COLUMNS);
      return 2 + rows * (tileWidth / ratio) + (rows - 1) * 8;
    }
    return width / ratio;
  }

  applyGenerationRatio(node) {
    if (!node || !isGenerationNode(node)) return;
    const data = this.ensureGenerationData(node);
    const isMulti = this.getGenerationLayoutCount(node) > 1;
    const ratio = this.getGenerationDisplayRatio(node);
    const targetWidth = isMulti
      ? this.getGenerationMultiMinWidth(node, ratio)
      : Math.max(this.getGenerationSingleMinWidth(ratio), Number(data.generationDisplayWidth) || 0);
    node.w = targetWidth;
    node.h = this.getGenerationHeight(node, targetWidth, ratio);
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
    const count = memberIdsOf(node.data).length;
    return `<div class="canvas-collection-content"><span class="canvas-container-title">${escapeHtml(node.data.label || '收纳')}</span><span class="canvas-collection-count">${count}</span><button class="canvas-collection-toggle" type="button" aria-label="${node.data.collapsed ? '展开' : '折叠'}" title="${node.data.collapsed ? '展开' : '折叠'}" aria-expanded="${!node.data.collapsed}">${this.inlineIcon(node.data.collapsed ? 'unfoldDown' : 'foldUp')}</button></div>`;
  }

  renderGroupBody(node) {
    const count = memberIdsOf(node.data).length;
    const minColumns = count > 0 ? 1 : 2;
    const columns = Math.min(8, Math.max(minColumns, Math.trunc(Number(node.data.columns)) || GROUP_DEFAULT_COLUMNS));
    return `<div class="canvas-node-content canvas-preview-node-content canvas-group-content">
      <div class="preview-node-header">
        <div class="preview-node-title-group"><span class="preview-node-title canvas-container-title">${escapeHtml(node.data.label || '群组')}</span><span class="preview-node-count">${count}</span></div>
        <div class="preview-columns-control"><span>自定义列数</span><div class="preview-columns-stepper">
          <button class="preview-columns-button" type="button" data-group-columns="decrement" aria-label="减少群组列数">${this.inlineIcon('previewArrowLeft')}</button>
          <span class="preview-columns-value">${columns}</span>
          <button class="preview-columns-button" type="button" data-group-columns="increment" aria-label="增加群组列数">${this.inlineIcon('previewArrowRight')}</button>
        </div></div>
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
      const label = input.value.trim();
      if (!cancelled && label && label !== node.data.label) {
        node.data.label = label;
        this.scheduleHistory();
        void this.state.saveProject?.(true);
      }
      if (node.container?.contains(input)) {
        title.textContent = node.data.label || (node.type === 'group' ? '群组' : '收纳');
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
    if (!node || (!isGenerationNode(node) && node.type !== 'text') || !list) return false;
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
    if (!node) return;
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
    this.lastTextSettings = this.recentPlatformSettings(node.data, 'text');
    this.openTextMenu = null;
    this.refreshNode(node);
    this.scheduleHistory();
  }

  getGenerationSettings(data) {
    return Object.fromEntries(GENERATION_SETTING_KEYS.map((key) => [key, data[key]]));
  }

  nativeRedrawPrompt(prompt) {
    const header = LOCAL_REDRAW_PROMPT.split('\n')[0];
    return prompt.startsWith(header)
      ? `对输入图像进行局部重绘。第一张参考图是原图，独立蒙版中的透明区域需要重绘，不透明区域保持原图不变。${prompt.slice(header.length)}`
      : prompt;
  }

  renderGenerationInputs(node) {
    const inputs = this.getGenerationInputs(node);
    const notice = [
      this.emptyGroupInputNotice(node),
      node.data.backgroundNotice,
    ].filter(Boolean).join('；');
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
          <button class="generation-input-remove" type="button" data-source-id="${input.id}" data-origin-id="${escapeHtml(String(input.originId ?? input.id))}" data-input-key="${escapeHtml(input.key)}" aria-label="删除${escapeHtml(input.label)}">${this.inlineIcon('close')}</button>
        </span>
        <span class="generation-input-label">${escapeHtml(input.label)}</span>
      </div>
    `).join('');
    return notice ? `${items}<span class="generation-group-empty">${escapeHtml(notice)}</span>` : items;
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
    if (menu === 'count') {
      return `
        <div class="generation-menu-section">
          <span class="generation-menu-title">透明背景</span>
          <div class="generation-menu-segment">${option('background', 'opaque', '默认')}${option('background', 'transparent', '透明')}</div>
        </div>
        <div class="generation-menu-section">
          <span class="generation-menu-title">生成数量</span>
          <div class="generation-menu-segment">${[1, 2, 4].map((value) => option('count', value)).join('')}</div>
        </div>
      `;
    }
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
            <input class="generation-param-input" type="number" min="1" data-key="customRatioWidth" value="${Math.max(1, Number(data.customRatioWidth) || 1)}">
            <span>:</span>
            <input class="generation-param-input" type="number" min="1" data-key="customRatioHeight" value="${Math.max(1, Number(data.customRatioHeight) || 1)}">
          </div>
        </div>
      </div>
      <div class="generation-custom-size-heading">
        <span>自定义尺寸</span>
        <span class="generation-align-control">16倍数对齐 <button class="generation-param-toggle${data.alignTo16 ? ' is-on' : ''}" type="button" data-key="alignTo16" data-value="${!data.alignTo16}" aria-pressed="${data.alignTo16}"><span></span></button></span>
      </div>
      <div class="generation-custom-size">
        <label><span>W</span><input class="generation-param-input" type="number" min="16" step="${data.alignTo16 ? 16 : 1}" data-key="customWidth" value="${Math.max(1, Number(data.customWidth) || 1)}"></label>
        <label><span>H</span><input class="generation-param-input" type="number" min="16" step="${data.alignTo16 ? 16 : 1}" data-key="customHeight" value="${Math.max(1, Number(data.customHeight) || 1)}"></label>
      </div>
    `;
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
    const promptEmptyClass = data.prompt?.trim() ? '' : ' is-empty';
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
        : `<div class="generation-idle-inner"><span class="generation-idle-icon">${this.inlineIcon('aiEdit')}</span><span>双击可上传素材，可直接生成</span></div>`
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
            <button class="generation-panel-expand" type="button" aria-label="展开参数面板" title="展开参数面板" aria-expanded="false"${hasConnectedText ? ' style="display:none"' : ''}><span aria-hidden="true"></span></button>
          </div>
          <div class="generation-input-list">${this.renderGenerationInputs(node)}</div>
          <div class="generation-prompt-box" style="height:${Number(data.promptHeight) || 120}px">
            <div class="generation-prompt-editor${promptEmptyClass}" contenteditable="${hasConnectedText ? 'false' : 'true'}" data-placeholder="${hasConnectedText ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供'}">${escapeHtmlWithBreaks(data.prompt)}</div>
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
    if (isGroupNode(parent) && this.dragging?.id !== node?.id) this.layoutGroupMembers(parent.id);
    else if (parent && !isGroupNode(parent)) this.fitContainerBounds(parent);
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

  removeGenerationResult(id, index) {
    const node = this.nodes.get(id);
    if (!node) return;
    const data = this.ensureGenerationData(node);
    if (!Number.isInteger(index) || index < 0 || index >= data.results.length) return;
    if (data.results.length <= 1) {
      this.generationController?.clearGenerationTimer(id);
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
      this.applyGenerationRatio(node);
    }
    this.refreshGenerationNode(node);
    this.scheduleHistory();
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
    const button = panel.querySelector('.generation-panel-expand');
    button?.setAttribute('aria-label', '还原参数面板');
    button?.setAttribute('title', '还原参数面板');
    button?.setAttribute('aria-expanded', 'true');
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
    if (node.type === 'text') {
      // 构建全屏工具栏 + Tiptap 编辑区
      const contentWrapper = overlay.querySelector('.canvas-text-node-content');
      if (contentWrapper) {
        // 先清除可能存在的旧工具栏（防止重复）
        contentWrapper.querySelector('.markdown-toolbar')?.remove();
        const toolbar = this._createMarkdownToolbar(node);
        contentWrapper.insertBefore(toolbar, contentWrapper.firstChild);
      }
      const editorEl = overlay.querySelector('.canvas-text-editor');
      if (editorEl) {
        let zoomPercent = 100;
        editorEl.style.setProperty('--text-editor-zoom', '1');
        const zoomIndicator = contentWrapper?.querySelector('.markdown-toolbar-zoom');
        zoomIndicator?.addEventListener('click', () => {
          zoomPercent = 100;
          editorEl.style.setProperty('--text-editor-zoom', '1');
          zoomIndicator.textContent = '100%';
        }, { signal: this.generationFullscreen.toolbarController.signal });
        overlay.addEventListener('wheel', (event) => {
          if (!event.ctrlKey) return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.deltaY) return;
          zoomPercent = Math.max(50, Math.min(200, zoomPercent + (event.deltaY < 0 ? 10 : -10)));
          editorEl.style.setProperty('--text-editor-zoom', String(zoomPercent / 100));
          const indicator = contentWrapper?.querySelector('.markdown-toolbar-zoom');
          if (indicator) indicator.textContent = `${zoomPercent}%`;
        }, { passive: false, capture: true, signal: this.generationFullscreen.toolbarController.signal });
        this._setFullscreenMarkdownMode('markdown');
      }
      this.updateParamPanels();
    }
  }

  _setFullscreenMarkdownMode(mode, unsupported = false) {
    const fullscreen = this.generationFullscreen;
    if (fullscreen?.node.type !== 'text') return;
    const { node, overlay } = fullscreen;
    const editorEl = overlay.querySelector('.canvas-text-editor');
    if (!editorEl) return;
    this.flushTextMarkdown();
    if (mode === 'markdown' && !supportsMarkdownWysiwyg(node.data.text)) {
      mode = 'source';
      unsupported = true;
    }

    unsupported = unsupported || (mode === 'source' && !supportsMarkdownWysiwyg(node.data.text));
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
    toolbar?.querySelectorAll('[data-markdown-mode]').forEach((button) => {
      const active = button.dataset.markdownMode === mode;
      button.setAttribute('aria-pressed', String(active));
      button.classList.toggle('is-active', active);
    });
    for (const control of toolbar?.children || []) {
      if (control.matches('.markdown-toolbar-modes, .markdown-toolbar-zoom')) continue;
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
        fullscreen.suspendedMarkdown = { editor: rich, sourceAtEntry: null };
        editorEl.replaceChildren();
      }
      if (editorEl.dataset.markdownSource !== 'true') {
        if (this.editingTextNodeId === node.id) this.editingTextNodeId = null;
        this.startTextEditing(node.id);
      } else {
        editorEl.focus();
      }
      if (fullscreen.suspendedMarkdown?.sourceAtEntry === null) {
        fullscreen.suspendedMarkdown.sourceAtEntry = readMarkdownSource(editorEl);
      }
      return;
    }
    if (!fullscreen.tiptapEditor) {
      if (this.editingTextNodeId === node.id) this.editingTextNodeId = null;
      node.container.classList.remove('text-editing');
      editorEl.contentEditable = 'false';
      delete editorEl.dataset.markdownSource;
      delete editorEl.markdownSourceSnapshots;
      editorEl.dataset.placeholder = '编辑文本';
      editorEl.innerHTML = '';
      const value = node.data.text || '';
      const suspended = fullscreen.suspendedMarkdown;
      let rich = suspended?.editor;
      try {
        if (rich) {
          rich.mount(editorEl);
          if (value !== rich.getSourceMarkdown()) {
            if (!rich.setSourceMarkdown(value, { undoable: true })) {
              throw new Error('Markdown source replacement rejected');
            }
          } else {
            node.data.text = rich.getSourceMarkdown();
          }
        } else {
          rich = createMarkdownEditor(editorEl, value, (markdown) => {
            node.data.text = markdown;
            this.syncOptimizationButton(node);
            this.scheduleHistory();
          });
        }
        fullscreen.tiptapEditor = rich;
        fullscreen.suspendedMarkdown = null;
      } catch (error) {
        // Keep the source editable if parsing, mounting or replacement fails.
        rich?.unmount();
        node.data.text = value;
        editorEl.replaceChildren();
        console.warn('Unable to resume Markdown editor', error);
        this._setFullscreenMarkdownMode('source');
        return;
      }
    }
    fullscreen.tiptapEditor.commands.focus();
  }

  closeGenerationFullscreen(restoreFocus = true) {
    const fullscreen = this.generationFullscreen;
    if (!fullscreen) return;
    // 嵌套模板库先释放自己的 inert，再释放面板的背景锁。
    if (this.state.promptTemplateLibrary?.root?.classList.contains('is-open')) this.state.promptTemplateLibrary.close();
    this.closeGenerationMenu();
    this.closeTextMenu();
    this.hideInputTextPreview();
    this.flushTextMarkdown();
    fullscreen.toolbarController?.abort();
    this.restoreGenerationPanelForRender(fullscreen.node);
    if (fullscreen.node.type === 'text') {
      // 销毁 Tiptap 实例，内容已经通过 onUpdate 回调实时保存
      fullscreen.tiptapEditor?.destroy();
      fullscreen.suspendedMarkdown?.editor.destroy();
      fullscreen.tiptapEditor = null;
      fullscreen.suspendedMarkdown = null;
      // 关闭时删除工具栏，防止工具栏随内容返回节点
      fullscreen.overlay.querySelector('.markdown-toolbar')?.remove();
      fullscreen.node.container?.querySelector('.markdown-toolbar')?.remove();
      fullscreen.node.container?.querySelector('.markdown-source-notice')?.remove();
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
    }
    fullscreen.focusTrap?.release();
    fullscreen.overlay.remove();
    this.generationFullscreen = null;
    const button = fullscreen.node.container?.querySelector('.generation-panel-expand');
    button?.setAttribute('aria-label', '展开参数面板');
    button?.setAttribute('title', '展开参数面板');
    button?.setAttribute('aria-expanded', 'false');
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
      button?.focus();
    }
  }

  _createMarkdownToolbar(node) {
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
    const modes = document.createElement('div');
    modes.className = 'markdown-toolbar-modes';
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', '编辑显示模式');
    for (const [mode, icon, label] of [
      ['markdown', 'markdown-view', 'Markdown显示'],
      ['source', 'markdown-source', '源码显示'],
    ]) {
      const button = this._toolbarButton(icon, label, () => this._setFullscreenMarkdownMode(mode));
      button.dataset.markdownMode = mode;
      button.setAttribute('aria-pressed', String(mode === 'markdown'));
      button.classList.toggle('is-active', mode === 'markdown');
      modes.appendChild(button);
    }
    toolbar.append(headingBtn, listBtn, boldBtn, varBtn, clearBtn, modes, zoomIndicator);
    return toolbar;
  }

  _heading(level) {
    this.generationFullscreen?.tiptapEditor?.chain().focus().toggleHeading({ level }).run();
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
    this.lastGenerationSettings = this.getGenerationSettings(data);
    const keepOpen = ['quality', 'resolution', 'ratio', 'customRatioWidth', 'customRatioHeight', 'customWidth', 'customHeight', 'alignTo16'].includes(key);
    this.openGenerationMenu = keepOpen ? `${id}:resolution` : ['count', 'background'].includes(key) ? `${id}:count` : null;
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    void this.state.saveProject?.(true);
  }

  refreshAllNodeVisuals() {
    for (const [, node] of this.nodes) {
      if (this.generationFullscreen?.node === node) {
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
    // 收集所有容器的成员ID，用于判断是否跳过
    const containerMemberIds = new Set();
    for (const node of this.nodes.values()) {
      if (isContainerNode(node) && !this.isCanvasHidden(node.id)) {
        memberIdsOf(node.data).forEach((memberId) => containerMemberIds.add(memberId));
      }
    }
    
    for (const [id, node] of this.nodes) {
      if (this.isCanvasHidden(id)) continue;
      const nodeRect = { x: node.x, y: node.y, w: node.w, h: node.h };
      if (!this.rectsIntersect(rect, nodeRect)) continue;
      
      // 默认方向（ltr）且节点是成员：跳过，不选
      if (direction === 'ltr' && containerMemberIds.has(id)) {
        continue;
      }
      
      // 从右往左框选（rtl）且节点是群组或收纳：尝试选内部成员，如果没有可见成员则选容器本身
      if (direction === 'rtl' && isContainerNode(node)) {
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
        // 如果没选到任何成员（空容器或成员被隐藏），回退为选中容器本身
        if (!selectedAnyMember) {
          this.selectedIds.add(id);
          this.setSelected(id, true);
          this.selectedId = id;
          changed = true;
        }
        continue;
      }
      
      // 默认方向（ltr）且节点是群组或收纳：只选容器本身，不选内部成员
      if (direction === 'ltr' && isContainerNode(node)) {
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
        const editor = panelRoot?.querySelector('.generation-prompt-editor');
        editor?.classList.toggle('is-empty', hasConnectedText || !node.data.prompt?.trim());
        // 有上游文本时只清空编辑器**显示**，刻意保留 node.data.prompt：
        // 生成取值 getGenerationPrompt 优先连接文本，断开后旧 prompt 可恢复显示并继续生效；
        // （连接建立时的清空逻辑见 ConnectionManager，applyImageGenerationSettings 仍处理显式清除）
        if (hasConnectedText && editor?.hasChildNodes()) editor.textContent = '';
        else if (!hasConnectedText && editor?.contentEditable === 'false' && this.generationFullscreen?.node === node) {
          // 全屏局部刷新不重建 editor；断开上游后恢复保留的本地 prompt。
          editor.textContent = node.data.prompt || '';
        }
        editor?.setAttribute('contenteditable', String(!hasConnectedText));
        const expandButton = panelRoot?.querySelector('.generation-panel-expand');
        if (expandButton) expandButton.style.display = hasConnectedText ? 'none' : '';
        editor?.setAttribute('data-placeholder', hasConnectedText ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供');
        panelRoot?.querySelectorAll('.generation-prompt-tools [data-translation-action], .generation-prompt-tools [data-action="open-prompt-library"]').forEach((button) => {
          if (!button.hasAttribute('data-translation-action')) button.disabled = hasConnectedText;
        });
        this.syncOptimizationButton(node);
        const runButton = panelRoot?.querySelector('.generation-panel-run');
        if (runButton) {
          runButton.disabled = node.data.status === 'generating' || this.generationController?.timers.has(node.id) || !this.hasGenerationContent(node.id);
        }
        // 提示词输入实时更新
        const promptEditor = panelRoot?.querySelector('.generation-prompt-editor');
        if (promptEditor && !promptEditor.dataset.inputSetup) {
          promptEditor.dataset.inputSetup = '1';
          promptEditor.addEventListener('input', () => {
            const runBtn = this.getGenerationPanelRoot(node)?.querySelector('.generation-panel-run');
            if (runBtn) {
              runBtn.disabled = node.data.status === 'generating' || this.generationController?.timers.has(node.id) || !this.hasGenerationContent(node.id);
            }
            // 更新浮层工具条
            this.updateFloatingToolbar();
          });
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
    const id = node.id;
    const parents = this.detachMember(id);
    this.generationController?.clearGenerationTimer(id);
    if (this.openGenerationMenu?.startsWith(`${id}:`)) this.closeGenerationMenu();
    if (node.type === 'junction') this.state.connectionManager?.bypassJunction(id);
    else this.state.connectionManager?.removeConnectionsForNode(id);
    if (this.dragging?.id === id) this.dragging = null;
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
        this.fitContainerBounds(parent);
        this.refreshNode(parent);
      }
    });
    this.scheduleHistory();
    return true;
  }

  startMultiSelectionResize(corner, event) {
    if (this.selectedIds.size < 2) return;
    const nodes = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    const left = Math.min(...nodes.map((node) => node.x));
    const top = Math.min(...nodes.map((node) => node.y));
    const right = Math.max(...nodes.map((node) => node.x + node.w));
    const bottom = Math.max(...nodes.map((node) => node.y + node.h));
    const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    const anchor = corners[(corner + 2) % 4];
    const dragged = corners[corner];
    this.multiSelectionResizing = {
      anchor,
      vector: { x: dragged.x - anchor.x, y: dragged.y - anchor.y },
      nodes: nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, w: node.w, h: node.h })),
    };
    const handle = event.currentTarget === this.layer ? event.target : event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    const move = (moveEvent) => this.updateMultiSelectionResize(moveEvent.clientX, moveEvent.clientY);
    const finish = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', finish);
      handle.removeEventListener('pointercancel', finish);
      this.multiSelectionResizing = null;
      this.fitAllContainerBounds();
      this.state.connectionManager?.redraw();
      this.scheduleHistory();
      this.state.saveProject?.(true);
      this.requestMinimapRender();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    this.hideFloatingToolbar();
  }

  updateMultiSelectionResize(clientX, clientY) {
    const resize = this.multiSelectionResizing;
    if (!resize) return;
    const point = this.clientToWorld(clientX, clientY);
    const dx = point.x - resize.anchor.x;
    const dy = point.y - resize.anchor.y;
    const denominator = resize.vector.x ** 2 + resize.vector.y ** 2;
    const scale = Math.max(0.2, (dx * resize.vector.x + dy * resize.vector.y) / denominator);
    resize.nodes.forEach((original) => {
      const node = this.nodes.get(original.id);
      if (!node) return;
      node.x = resize.anchor.x + (original.x - resize.anchor.x) * scale;
      node.y = resize.anchor.y + (original.y - resize.anchor.y) * scale;
      node.w = node.type === 'junction' ? original.w : original.w * scale;
      node.h = node.type === 'junction' ? original.h : original.h * scale;
      Object.assign(node.container.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: `${node.h}px` });
    });
    this.updateMultiSelectionBounds();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  startDrag(id, nodeX, nodeY, pointerX, pointerY, includeDownstream = false) {
    const node = this.nodes.get(id);
    if (!node) return;
    const parent = this.nodes.get(this.containerParentId(id));
    const selectedIds = this.selectedIds.has(id) ? [...this.selectedIds] : [id];
    const ids = parent
      ? isCollectionNode(parent) ? selectedIds.filter((nodeId) => memberIdsOf(parent.data).includes(nodeId)) : [id]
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
    this.dragging = {
      id, nodeX, nodeY, pointerX, pointerY, items, container: node.container,
      parentId: parent?.id ?? null,
      bounds: parent && { x: parent.x, y: parent.y, w: parent.w, h: parent.h },
    };
    this.floatingToolbar?.classList.remove('is-visible');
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
    const { pointerX: px, pointerY: py, items } = this.dragging;
    let dx = pointerX - px;
    let dy = pointerY - py;
    if (this.state.snapEnabled && items.length) {
      const anchor = items.find((item) => item.id === this.dragging.id) || items[0];
      const grid = this.state.gridSize;
      dx = Math.round((anchor.x + dx) / grid) * grid - anchor.x;
      dy = Math.round((anchor.y + dy) / grid) * grid - anchor.y;
    }
    items.forEach((item) => {
      const node = this.nodes.get(item.id);
      if (!node) return;
      node.x = item.x + dx;
      node.y = item.y + dy;
      node.container.style.left = `${node.x}px`;
      node.container.style.top = `${node.y}px`;
    });
    const { parentId, id } = this.dragging;
    this.dragging.dropX = pointerX;
    this.dragging.dropY = pointerY;
    const parent = this.nodes.get(parentId);
    if (isGroupNode(parent) && pointerX >= parent.x && pointerX <= parent.x + parent.w
      && pointerY >= parent.y + 40 && pointerY <= parent.y + parent.h) {
      const order = parent.data.memberIds;
      const current = order.indexOf(id);
      const target = this.groupInsertionIndex(parent, pointerX, pointerY, id);
      if (current >= 0 && target !== current) {
        order.splice(current, 1);
        order.splice(target, 0, id);
        this.layoutGroupMembers(parent.id, false, id);
      }
    }
    const target = this.getDropTarget(this.nodes.get(id));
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

  endDrag() {
    const dragged = this.nodes.get(this.dragging?.id);
    const moved = this.dragging?.items.some((item) => item.id === dragged?.id && (item.x !== dragged.x || item.y !== dragged.y));
    const parent = this.nodes.get(this.dragging?.parentId);
    const bounds = this.dragging?.bounds;
    if (moved && dragged && parent && bounds) {
      const members = isCollectionNode(parent)
        ? this.dragging.items.filter((item) => memberIdsOf(parent.data).includes(item.id)).map((item) => this.nodes.get(item.id))
        : [dragged];
      const outside = members.filter((member) => member.x + member.w < bounds.x || member.x > bounds.x + bounds.w
        || member.y + member.h < bounds.y || member.y > bounds.y + bounds.h);
      if (outside.length) {
        outside.forEach((member) => this.detachMember(member.id));
        if (isGroupNode(parent)) this.layoutGroupMembers(parent.id, false);
        this.fitContainerBounds(parent);
        this.refreshNode(parent);
      } else if (isGroupNode(parent)) this.layoutGroupMembers(parent.id, false);
    }
    if (moved && dragged && !parent && !this.containerParentId(dragged.id)) {
      const x = this.dragging.dropX ?? dragged.x + dragged.w / 2;
      const y = this.dragging.dropY ?? dragged.y + dragged.h / 2;
      const target = this.getDropTarget(dragged);
      if (isGroupNode(target)) {
        const index = this.groupInsertionIndex(target, x, y);
        target.data.memberIds.splice(index, 0, dragged.id);
        if (this.rewireGroupOutputs(target, [dragged.id])) {
          this.layoutGroupMembers(target.id);
          this.refreshNode(target);
        } else {
          target.data.memberIds.splice(index, 1);
          errorHandler.show('无法加入群组：原有连线未能改接');
        }
      } else if (isCollectionNode(target)) {
        const memberIds = this.dragging.items.map((item) => item.id)
          .filter((id) => this.nodes.has(id) && this.containerParentId(id) == null && !this.memberLinkIllegal(target, id));
        target.data.memberIds.push(...memberIds);
        this.fitContainerBounds(target);
        this.refreshNode(target);
      }
    }
    for (const item of this.dragging?.items || []) {
      const owner = this.nodes.get(this.containerParentId(item.id));
      if (!owner) continue;
      if (isGroupNode(owner) && item.id === dragged?.id) this.layoutGroupMembers(owner.id, false);
      else if (!isGroupNode(owner)) this.fitContainerBounds(owner);
    }
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    this.nodes.get(this.dragging?.dropTargetId)?.container.classList.remove('is-drop-target');
    this.dragging = null;
    this.scheduleHistory();
    this.state.saveProject?.(true);
    this.updateFloatingToolbar();
  }

  startResize(id, nodeW, nodeH, pointerX, pointerY) {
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
    this.resizing = { id, nodeW, nodeH, pointerX, pointerY, ratio, hasOutputLayout, ...(layout || {}) };
  }

  updateResize(pointerX, pointerY) {
    if (!this.resizing) return;
    const { id, nodeW, nodeH, pointerX: px, pointerY: py } = this.resizing;
    const node = this.nodes.get(id);
    if (!node) return;
    const isGeneration = isGenerationNode(node);
    const ratio = this.resizing.ratio;
    const members = isCollectionNode(node) ? memberIdsOf(node.data).map((memberId) => this.nodes.get(memberId)).filter(Boolean) : [];
    const minW = isPreviewNode(node)
      ? (node.data.images?.length ? this.getPreviewWidth(PREVIEW_MIN_COLUMNS) : 512)
      : isGeneration && ratio
        ? this.resizing.hasOutputLayout
          ? this.getGenerationLayoutCount(node) > 1
            ? this.getGenerationMultiMinWidth(node, ratio)
            : this.getGenerationSingleMinWidth(ratio)
          : this.getGenerationImageMinWidth(ratio)
        : isCollectionNode(node) ? Math.max(node.minW || NODE_CONFIG.collection.w, ...members.map((member) => member.x + member.w - node.x + 12))
          : isGeneration ? GENERATION_MIN_SHORT_SIDE : (node.minW || NODE_W);
    let newW;
    let newH;
    if (ratio) {
      newW = Math.max(minW, nodeW + (pointerX - px));
      if (this.state.snapEnabled) {
        const grid = this.state.gridSize;
        newW = Math.round(newW / grid) * grid;
        newW = Math.max(minW, newW);
      }
      newH = this.resizing.hasOutputLayout
        ? this.getGenerationHeight(node, newW, ratio, this.resizing)
        : newW / ratio;
    } else {
      newW = Math.max(minW, nodeW + (pointerX - px));
      const minH = isCollectionNode(node) ? Math.max(node.minH || NODE_CONFIG.collection.h, ...members.map((member) => member.y + member.h - node.y + 12))
        : isGeneration ? GENERATION_MIN_SHORT_SIDE : (node.minH || NODE_H);
      newH = Math.max(minH, nodeH + (pointerY - py));
      if (this.state.snapEnabled) {
        const grid = this.state.gridSize;
        newW = Math.round(newW / grid) * grid;
        newH = Math.round(newH / grid) * grid;
        newW = Math.max(minW, newW);
        newH = Math.max(minH, newH);
      }
      if (isGeneration && Math.max(newW, newH) < GENERATION_MIN_LONG_SIDE) {
        const scale = GENERATION_MIN_LONG_SIDE / Math.max(newW, newH);
        newW *= scale;
        newH *= scale;
      }
    }
    node.w = newW;
    node.h = newH;
    if (isGeneration && node.data.status === 'generating' && this.getGenerationLayoutCount(node) === 1) node.data.generationDisplayWidth = newW;
    if (isPreviewNode(node)) {
      node.data.columns = Math.max(PREVIEW_MIN_COLUMNS, Math.floor((newW - PREVIEW_PADDING * 2 + PREVIEW_GAP) / (PREVIEW_TILE_SIZE + PREVIEW_GAP)));
      node.container.querySelector('.preview-columns-value').textContent = String(node.data.columns);
      const grid = node.container.querySelector('.preview-image-grid');
      if (grid) grid.style.gridTemplateColumns = `repeat(${node.data.columns}, ${PREVIEW_TILE_SIZE}px)`;
      newH = Math.max(newH, this.getPreviewHeight(node));
    }
    node.container.style.width = `${newW}px`;
    node.container.style.height = `${newH}px`;
    const parent = this.nodes.get(this.containerParentId(id));
    if (isGroupNode(parent)) this.layoutGroupMembers(parent.id, false);
    this.updateMultiSelectionBounds();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  endResize() {
    const node = this.nodes.get(this.resizing?.id);
    if (isCollectionNode(node)) {
      node.data.manualSize = true;
      this.fitContainerBounds(node);
    }
    const parent = this.nodes.get(this.containerParentId(this.resizing?.id));
    if (isGroupNode(parent)) this.layoutGroupMembers(parent.id);
    else if (parent) this.fitContainerBounds(parent);
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    this.resizing = null;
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
    if (isCollectionNode(node)) {
      if (!node.data.collapsed) node.data.manualSize = true;
      this.fitContainerBounds(node);
    }
    if (node.container) {
      node.container.style.width = `${node.w}px`;
      node.container.style.height = `${node.h}px`;
    }
    const parent = this.nodes.get(this.containerParentId(node.id));
    if (isGroupNode(parent)) this.layoutGroupMembers(parent.id, false);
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
    if (undoable) {
      const selection = window.getSelection();
      if (!node.container.isConnected || !editor?.isConnected || !selection
        || !editor.isContentEditable || this.hasConnectedTextInput(node)) return false;
      editor.focus();
      if (document.activeElement !== editor) return false;
      if ((editor.innerText || editor.textContent || '') === prompt) return true;
      const range = document.createRange();
      range.selectNodeContents(editor);
      selection.removeAllRanges();
      selection.addRange(range);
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
    if (editor) {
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

  getNodeAt(wx, wy) {
    let container = null;
    for (const node of this.nodes.values()) {
      if (this.isCanvasHidden(node.id)) continue;
      if (wx < node.x || wx > node.x + node.w || wy < node.y || wy > node.y + node.h) continue;
      if (!isContainerNode(node)) return node;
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
    if (!isCollectionNode(node) || node.data.collapsed) return;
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
    if (isCollectionNode(container) && container.data.collapsed) {
      container.w = cfg.w;
      container.h = cfg.h;
    } else if (isCollectionNode(container) && container.data.manualSize) {
      const right = container.x + container.w;
      const bottom = container.y + container.h;
      if (members.length) {
        container.x = Math.min(container.x, ...members.map((node) => node.x - 12));
        container.y = Math.min(container.y, ...members.map((node) => node.y - 52));
      }
      container.w = Math.max(cfg.w, right - container.x, ...members.map((node) => node.x + node.w - container.x + 12));
      container.h = Math.max(cfg.h, bottom - container.y, ...members.map((node) => node.y + node.h - container.y + 12));
    } else if (members.length) {
      const left = Math.min(...members.map((node) => node.x));
      const top = Math.min(...members.map((node) => node.y));
      const right = Math.max(...members.map((node) => node.x + node.w));
      const bottom = Math.max(...members.map((node) => node.y + node.h));
      container.x = left - 12;
      container.y = top - 52;
      // 群组节点有成员时不使用最小宽度限制，直接按成员实际布局计算
      const minW = isGroupNode(container) ? 0 : cfg.w;
      container.w = Math.max(minW, right - left + 24);
      container.h = Math.max(cfg.h, bottom - top + 64);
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
    for (const node of this.nodes.values()) if (isGroupNode(node)) this.layoutGroupMembers(node.id, false);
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

  collapsedCollectionAncestor(id) {
    const seen = new Set();
    let parentId = this.containerParentId(id);
    while (parentId != null && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = this.nodes.get(parentId);
      if (isCollectionNode(parent) && parent.data?.collapsed === true) return parentId;
      parentId = this.containerParentId(parentId);
    }
    return null;
  }

  isCanvasHidden(id) {
    return this.collapsedCollectionAncestor(id) != null;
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
      node.data.memberIds = node.data.memberIds.filter((memberId) => memberId !== id);
      if (isCollectionNode(node) && !node.data.collapsed) node.data.manualSize = true;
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
      const id = this.createNode(COLLECTION_TYPE, left - 12, top - 52, { select: false, history: false });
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
    const top = Math.min(...selected.map((node) => node.y));
    this.state.beginHistoryBatch?.();
    try {
      const id = this.createNode(GROUP_TYPE, Math.min(...selected.map((node) => node.x)) - 12, top - 52, { select: false, history: false });
      const node = this.nodes.get(id);
      node.data.memberIds = selected.map((item) => item.id);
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
    const replace = manager.connections.filter(({ fromNodeId, toNodeId }) => {
      const source = this.nodes.get(fromNodeId);
      const target = this.nodes.get(toNodeId);
      return members.has(fromNodeId) && !groupMembers.has(toNodeId)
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

  groupSlots(group, excludedId = null) {
    const members = memberIdsOf(group.data).filter((id) => id !== excludedId).map((id) => this.nodes.get(id)).filter(Boolean);
    const minColumns = members.length > 0 ? 1 : 2;
    const columns = Math.min(8, Math.max(minColumns, Math.trunc(Number(group.data.columns)) || GROUP_DEFAULT_COLUMNS));
    const slots = [];
    let y = group.y + 52;
    for (let start = 0; start < members.length; start += columns) {
      const row = members.slice(start, start + columns);
      let x = group.x + 12;
      row.forEach((member) => {
        slots.push({ member, x, y });
        x += member.w + 8;
      });
      y += Math.max(...row.map((member) => member.h)) + 8;
    }
    return slots;
  }

  groupInsertionIndex(group, x, y, excludedId = null) {
    const slots = this.groupSlots(group, excludedId);
    if (!slots.length) return 0;
    const rows = [...new Set(slots.map((slot) => slot.y))].map((top) => slots.filter((slot) => slot.y === top));
    const row = rows.reduce((closest, next) => {
      const distance = (items) => Math.abs(y - items[0].y - Math.max(...items.map((slot) => slot.member.h)) / 2);
      return distance(next) < distance(closest) ? next : closest;
    });
    const before = row.find((slot) => x < slot.x + slot.member.w / 2);
    return before ? slots.indexOf(before) : slots.indexOf(row.at(-1)) + 1;
  }

  layoutGroupMembers(id = this.selectedId, save = true, draggingId = null) {
    const group = this.nodes.get(id);
    if (!isGroupNode(group)) return false;
    const slots = this.groupSlots(group);
    if (!slots.length) return false;
    let changed = false;
    const members = memberIdsOf(group.data).map((id) => this.nodes.get(id)).filter(Boolean);
    const minW = members.length > 0 ? 0 : NODE_CONFIG[GROUP_TYPE].w;
    let right = group.x + minW - 12;
    let bottom = group.y + NODE_CONFIG[GROUP_TYPE].h - 12;
    slots.forEach(({ member, x, y }) => {
      right = Math.max(right, x + member.w);
      bottom = Math.max(bottom, y + member.h);
      if (member.id === draggingId || (member.x === x && member.y === y)) return;
      changed = true;
      member.x = x;
      member.y = y;
      Object.assign(member.container.style, { left: `${x}px`, top: `${y}px` });
    });
    if (draggingId != null) {
      const w = right - group.x + 12;
      const h = bottom - group.y + 12;
      changed ||= group.w !== w || group.h !== h;
      group.w = w;
      group.h = h;
      Object.assign(group.container.style, { width: `${w}px`, height: `${h}px` });
    } else this.fitContainerBounds(group);
    if (!changed) return false;
    this.state.connectionManager?.redraw();
    this.updateFloatingToolbar();
    this.requestMinimapRender();
    if (save) this.scheduleHistory();
    return true;
  }

  setGroupColumns(id, value) {
    const group = this.nodes.get(id);
    if (!isGroupNode(group)) return;
    const members = memberIdsOf(group.data);
    const minColumns = members.length > 0 ? 1 : 2;
    const columns = Math.min(8, Math.max(minColumns, Math.trunc(Number(value)) || GROUP_DEFAULT_COLUMNS));
    if (columns === group.data.columns) return;
    group.data.columns = columns;
    this.layoutGroupMembers(id);
    this.refreshNode(group);
    this.scheduleHistory();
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
    return { x: node.x, y: node.y + node.h / 2 };
  }

  getOutputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    return { x: node.x + node.w, y: node.y + node.h / 2 };
  }
}

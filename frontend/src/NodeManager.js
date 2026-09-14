// Mace Canvas - DOM/SVG node manager
// Nodes are rendered as HTML and inline SVG so text/icons stay sharp at any zoom.

import { icons as svgIcons } from './icons.js';
import { ImageAnnotationEditor } from './ImageAnnotationEditor.js';
import { readSetting } from './SettingsPanel.js';
import { alignGenerationDimension, calculateGenerationDimensions, normalizeRatio, resolveAutomaticRatio } from './generationRatioResolver.js';
import { zip } from 'fflate';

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

function canvasImageSrc(url) {
  if (!url || /^(?:data|blob):/i.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}canvas=1`;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeHtmlWithBreaks(value) {
  return escapeHtml(value).replace(/\n/g, '<br>');
}

function renderTextTokens(value) {
  return escapeHtml(value)
    .replace(/\{\{(?=[^{}\n]*\S)([^{}\n]+)\}\}/g, '<mark class="canvas-variable-token">$1</mark>')
    .replace(/\n/g, '<br>');
}

function textEditorValue(editor) {
  const copy = editor.cloneNode(true);
  copy.querySelectorAll('.canvas-variable-token').forEach((token) => token.replaceWith(`{{${token.textContent}}}`));
  copy.querySelectorAll('br').forEach((item) => item.replaceWith('\n'));
  copy.querySelectorAll('div, p').forEach((item) => item.before('\n'));
  return (copy.textContent || '').replace(/^\n|\n$/g, '');
}

function cloneSerializable(value) {
  return JSON.parse(JSON.stringify(value));
}

function repairMojibake(value) {
  const text = String(value || '').trim();
  if (!/[ÃÂÐÏÍÎÓÇÊ]/.test(text) || typeof TextDecoder === 'undefined') return text;
  try {
    const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
    const repaired = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    return /[\u3400-\u9fff]/.test(repaired) ? repaired : text;
  } catch {
    return text;
  }
}

function apiErrorMessage(payload, fallback = '请求失败') {
  if (!payload) return fallback;
  if (typeof payload === 'string') return repairMojibake(payload) || fallback;
  if (Array.isArray(payload)) {
    const messages = payload.map((item) => apiErrorMessage(item, '')).filter(Boolean);
    return messages.find((message) => /[\u3400-\u9fff]/.test(message)) || messages.join('；') || fallback;
  }
  if (typeof payload === 'object') {
    const messages = ['detail', 'error', 'message', 'msg']
      .map((key) => apiErrorMessage(payload[key], ''))
      .filter(Boolean);
    return messages.find((message) => /[\u3400-\u9fff]/.test(message)) || messages[0] || (() => {
      try {
        return JSON.stringify(payload) || fallback;
      } catch {
        return fallback;
      }
    })();
  }
  return fallback;
}

async function responseErrorMessage(response, fallback = '请求失败') {
  try {
    return apiErrorMessage(await response.clone().json(), fallback);
  } catch {
    try {
      return apiErrorMessage(await response.text(), fallback);
    } catch {
      return fallback;
    }
  }
}

function localizeGenerationError(message) {
  const original = String(message || '上游生图接口错误，请重试').trim();
  const normalized = original.toLowerCase();
  const mappings = [
    [/insufficient (?:balance|quota)|quota exceeded|billing hard limit|credit balance/, '余额或额度不足'],
    [/rate limit|too many requests/, '请求过于频繁，请稍后重试'],
    [/model[_ ]?not[_ ]?found|model does not exist|no access to model/, '模型不存在或无权访问'],
    [/unauthorized|invalid api key|incorrect api key|authentication failed/, 'API Key 无效或已过期'],
    [/content policy|safety policy|moderation|sensitive content/, '内容未通过安全审核'],
    [/invalid image size|unsupported (?:image )?size|size not supported|invalid dimensions/, '图片尺寸不受支持'],
    [/timed? out|timeout/, '请求超时，请稍后重试'],
  ];
  const localized = mappings.find(([pattern]) => pattern.test(normalized))?.[1];
  return localized && !original.includes(localized) ? `${localized}\n原始信息：${original}` : original;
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
const GENERATION_MIN_LONG_SIDE = 200;
const GENERATION_MIN_SHORT_SIDE = 160;
const GENERATION_MULTI_COLUMNS = 2;
const GENERATION_MULTI_GRID_HORIZONTAL_SPACE = 8;
const PREVIEW_COLUMNS = 4;
const PREVIEW_MIN_COLUMNS = 2;
const PREVIEW_TILE_SIZE = 180;
const PREVIEW_GAP = 8;
const PREVIEW_PADDING = 12;
const PREVIEW_SECTION_GAP = 12;
const PREVIEW_HEADER_HEIGHT = 28;

const IMAGE_GENERATION_TYPE = 'image-generation';

function isGenerationNode(node) {
  return node?.type === IMAGE_GENERATION_TYPE;
}

function isPreviewNode(node) {
  return node?.type === 'preview';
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

const NODE_CONFIG = {
  text:      { w: NODE_W, h: NODE_H, label: '文本', icon: 'text' },
  [IMAGE_GENERATION_TYPE]: { w: NODE_W, h: NODE_H, label: '图片', icon: 'img2img' },
  preview:   { w: 512, h: 264, label: '预览', icon: 'preview' },
};

const TEXT_DEFAULTS = {
  platformId: '',
  platform: '',
  model: '',
};

const LOCAL_REDRAW_PROMPT = `对输入图像进行局部重绘。第一张参考图是原图，第二张参考图是黑白遮罩：白色区域需要重绘，黑色区域必须保持原图不变。
重绘时保持原图的透视、光线、材质、镜头语言和整体风格一致，不要添加边框、水印或无关文字。
用户重绘要求：请根据遮罩区域自然补全并优化画面。`;

const EXPAND_PROMPT = '保持原图内容不变，扩展并填充白色空白区域';
const GENERATION_DEFAULTS = {
  platformId: '',
  platform: '',
  model: '',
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

const GENERATION_SETTING_KEYS = ['platformId', 'platform', 'model', 'count', 'quality', 'resolution', 'ratio', 'fitImage', 'customRatioWidth', 'customRatioHeight', 'automaticRatioWidth', 'automaticRatioHeight', 'customWidth', 'customHeight', 'alignTo16'];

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

const LAYOUT_ARRANGE_COLUMN_GAP = 120;
const LAYOUT_ARRANGE_ROW_GAP = 60;
const LAYOUT_ARRANGE_GROUP_GAP = 80;

const PARAM_ICONS = {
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
};

export class NodeManager {
  constructor(state) {
    this.state = state;
    this.theme = readThemeColors();
    this.textNodeStyle = readTextNodeStyle(this.theme);
    this.layer = document.getElementById('node-layer');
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
    this.previewClickTimer = null;
    this.resizing = null;
    this.multiSelectionResizing = null;
    this.promptResizing = null;
    this.editingTextNodeId = null;
    this.generationTimers = new Map();
    this.generationTickerRunning = false;
    this.textGenerationControllers = new Map();
    this.textGenerationTimers = new Map();
    this.openGenerationMenu = null;
    this.openGenerationParamsNodeId = null;
    this.forceOpenGenerationParams = false;
    this.openTextMenu = null;
    this.openTextParamsNodeId = null;
    this.apiSettings = { activePlatformId: '', platforms: [] };
    this.translationConfigured = false;
    this.translationNotice = null;
    this.translationNoticeTimer = null;
    this.inputTextPreview = null;
    this.lastTextSettings = { ...TEXT_DEFAULTS };
    this.lastGenerationSettings = this.getGenerationSettings(GENERATION_DEFAULTS);
    this.lastTextPointerDown = { id: null, time: 0 };
    this.lastGenerationResultPointerDown = { id: null, index: -1, time: 0 };
    this.clipboard = { nodes: [], connections: [] };
    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest('.floating-toolbar')) this.closeFloatingEditMenu();
      if (!event.target.closest('.generation-param-menu, .generation-param-trigger')) this.closeGenerationMenu();
      if (!event.target.closest('.text-node-param-menu, .text-node-param-btn')) this.closeTextMenu();
      // 点击工具条按钮或图片时不清除选中状态
      const clickedToolbarOrTile = event.target.closest('.generation-result-tile.generation-tile-success, .floating-toolbar');
      if (!clickedToolbarOrTile) this.clearGenerationResultSelection();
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
        id: String(platform.id || ''),
        name: String(platform.name || platform.id || '新API'),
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
    return this.translationConfigured ? '' : '请先在 API 配置的“翻译优化”中配置可用的默认模型';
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

  async runTranslationOptimization(button) {
    const id = Number(button.closest('.canvas-node')?.dataset.nodeId);
    const node = this.nodes.get(id);
    const action = button.dataset.translationAction;
    const configError = this.translationConfigError();
    if (!node || !['translate', 'optimize'].includes(action)) return;
    if (configError) return this.showTranslationConfigNotice(button, configError);
    const text = node.type === 'text'
      ? String(node.data.text || '').trim()
      : String(this.ensureGenerationData(node).prompt || '').trim();
    if (!text) return this.showTranslationConfigNotice(button, node.type === 'text' ? '请输入要翻译或优化的文本' : '请输入要翻译或优化的提示词');
    const actionButtons = [...button.closest(".canvas-text-tools, .generation-param-utilities").querySelectorAll("[data-translation-action]")];
    actionButtons.forEach((item) => { item.disabled = true; });
    button.classList.add("is-loading");
    try {
      const response = await fetch('/api/translate-optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, text }),
      });
      if (!response.ok) throw new Error(await responseErrorMessage(response, '翻译优化请求失败'));
      const payload = await response.json().catch(() => ({}));
      if (typeof payload.text !== 'string') throw new Error('翻译优化响应无效');
      if (node.type === 'text') this.setNodeText(id, payload.text);
      else this.setNodePrompt(id, payload.text);
      
      // 触发成功音效
      if (typeof window.playSuccessSound === 'function') {
        window.playSuccessSound();
      }
    } catch (error) {
      this.showTranslationConfigNotice(button, error?.message || '翻译优化请求失败');
    } finally {
      const currentNode = this.nodes.get(id);
      const currentActionButtons = currentNode?.container
        ? [...currentNode.container.querySelectorAll(`[data-translation-action]`)]
        : [];
      currentActionButtons.forEach((item) => { item.disabled = false; });
      currentNode?.container?.querySelector(`[data-translation-action="${action}"]`)?.classList.remove('is-loading');
    }
  }

  platformById(id) {
    return this.apiSettings.platforms.find((platform) => platform.id === id) || null;
  }

  platformModels(platformId, kind) {
    const platform = this.platformById(platformId);
    return platform ? platform[kind === 'text' ? 'textModels' : 'imageModels'] : [];
  }

  platformsForKind(kind) {
    return this.apiSettings.platforms.filter((platform) => this.platformModels(platform.id, kind).length);
  }

  fallbackPlatform(kind) {
    const platforms = this.platformsForKind(kind);
    return platforms.find((platform) => platform.id === this.apiSettings.activePlatformId)
      || platforms[0]
      || this.platformById(this.apiSettings.activePlatformId)
      || this.apiSettings.platforms[0]
      || null;
  }

  defaultPlatformSettings(kind) {
    const platform = this.fallbackPlatform(kind);
    return platform ? {
      platformId: platform.id,
      platform: platform.name,
      model: this.platformModels(platform.id, kind)[0] || '',
    } : { platformId: '', platform: '', model: '' };
  }

  reconcilePlatformData(data, kind) {
    if (!data) return null;
    let platform = this.platformById(data.platformId);
    if (!platform && !data.platformId && data.platform) {
      platform = this.apiSettings.platforms.find((item) => item.name === data.platform) || null;
      if (platform) data.platformId = platform.id;
    }
    if (!platform || !this.platformModels(platform.id, kind).length) platform = this.fallbackPlatform(kind);
    if (!platform) {
      Object.assign(data, { platformId: '', platform: '', model: '' });
      return null;
    }
    data.platformId = platform.id;
    data.platform = platform.name;
    const models = this.platformModels(platform.id, kind);
    if (!models.includes(data.model)) data.model = models[0] || '';
    return platform;
  }

  reconcileNodePlatform(node) {
    if (node?.type === 'text') this.reconcilePlatformData(node.data, 'text');
    if (isGenerationNode(node)) this.reconcilePlatformData(node.data, 'image');
  }

  recentPlatformSettings(settings, kind) {
    const data = { ...settings };
    const platform = this.reconcilePlatformData(data, kind);
    if (!platform) return this.defaultPlatformSettings(kind);
    const models = this.platformModels(platform.id, kind);
    if (!models.includes(data.model)) data.model = models[0] || '';
    return { platformId: data.platformId, platform: data.platform, model: data.model };
  }

  platformLabel(data) {
    const platform = this.platformById(data?.platformId);
    return platform?.name || '暂无 API 平台';
  }

  modelLabel(data, kind) {
    const models = this.platformModels(data?.platformId, kind);
    return models.includes(data?.model) ? data.model : '暂无可用模型';
  }

  generationConfigError(data) {
    const platform = this.platformById(data.platformId);
    if (!platform) return '平台配置已失效，请重新选择';
    const models = this.platformModels(platform.id, 'image');
    if (!models.length) return '当前平台没有可用的生图模型';
    if (!models.includes(data.model)) return '模型配置已失效，请重新选择';
    return '';
  }

  textConfigError(data) {
    const platform = this.platformById(data.platformId);
    if (!platform) return '文本生成平台不可用';
    const models = this.platformModels(platform.id, 'text');
    if (!models.length) return '当前平台没有可用的文本模型';
    if (!models.includes(data.model)) return '文本生成模型不可用';
    return '';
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
      maskNode.w = sourceSize.width;
      maskNode.h = sourceSize.height;
      this.refreshGenerationNode(maskNode);

      const targetId = this.createNode(IMAGE_GENERATION_TYPE, sourceNode.x + sourceNode.w + 80, sourceNode.y);
      const target = this.nodes.get(targetId);
      const targetData = this.ensureGenerationData(target);
      const sourceMeta = source.result?.meta?.request;
      Object.assign(targetData, this.getGenerationSettings({
        ...GENERATION_DEFAULTS,
        ...(sourceMeta || this.getGenerationSettings(this.ensureGenerationData(sourceNode))),
      }));
      const ratio = this.ratioPartsFromDimensions(width, height);
      targetData.count = 1;
      targetData.prompt = LOCAL_REDRAW_PROMPT;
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
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    await this.state.saveProject?.(true);
    return true;
  }

  createFloatingToolbar() {
    const toolbar = document.createElement('div');
    toolbar.className = 'floating-toolbar';
    
    // 创建所有可能的按钮（用 data-button-type 标记）
    const allButtons = [
      { action: 'send-to-agent', iconClass: 'floating-toolbar-icon agent-svg-icon agent-icon-new-chat', title: '发送到对话', types: ['text', 'empty', 'uploaded', 'generated', 'preview', 'multiple'] },
      null,
      { action: 'edit', icon: 'annotation', title: '编辑', types: ['uploaded', 'generated'] },
      { action: 'generate', icon: 'generate', title: '生成', types: ['uploaded'] },
      { action: 'regenerate', icon: 'generate', title: '重新生成', types: ['generated'] },
      { action: 'map', icon: 'img2img', title: '用做参考图', types: ['uploaded', 'generated'] },
      null,
      { action: 'upload', icon: 'upload', title: '上传', types: ['uploaded', 'generated'] },
      { action: 'download', icon: 'preview-download', title: '下载', types: ['uploaded', 'generated'] },
    ];
    
    allButtons.forEach((config) => {
      if (!config) {
        const separator = document.createElement('span');
        separator.className = 'floating-toolbar-separator';
        toolbar.appendChild(separator);
        return;
      }
      const { action, icon, iconClass, title, types } = config;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'floating-toolbar-btn';
      button.dataset.action = action;
      button.dataset.buttonTypes = types.join(',');
      button.title = title;
      if (action === 'edit') {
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
    
    // 绑定事件监听器
    toolbar.addEventListener('click', async (e) => {
      const menuItem = e.target.closest('.floating-edit-menu-item');
      const button = e.target.closest('.floating-toolbar-btn');
      if (!menuItem && !button) return;
      
      const action = menuItem?.dataset.action || button.dataset.action;
      const nodeId = this.selectedId;
      if (!nodeId) return;
      
      const node = this.nodes.get(nodeId);
      if (!node) return;
      
      e.preventDefault();
      e.stopPropagation();

      if (action === 'edit') {
        const isOpen = toolbar.classList.toggle('is-edit-menu-open');
        editMenu.style.left = `${button.offsetLeft}px`;
        button.setAttribute('aria-expanded', String(isOpen));
        return;
      }
      this.closeFloatingEditMenu();
      
      switch (action) {
        case 'send-to-agent':
          this.state.agentPanel?.attachNodes([...this.selectedIds]);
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
        case 'regenerate': {
          const image = this.toolbarImage(node);
          this.applyImageGenerationSettings(node, image?.meta);
          this.refreshGenerationNode(node);
          this.openGenerationParams(nodeId);
          break;
        }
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
          const urls = node.data.results?.filter((result) => result?.status === 'success' && result?.url).map((result) => result.url) || [];
          if (!urls.length && node.data.image) urls.push(node.data.image);
          if (!urls.length) break;
          const timestamp = Date.now();
          if (urls.length === 1) {
            const link = document.createElement('a');
            link.href = urls[0];
            link.download = `image-${timestamp}.png`;
            link.click();
            break;
          }
          try {
            const files = {};
            await Promise.all(urls.map(async (url, index) => {
              const response = await fetch(url);
              if (!response.ok) throw new Error(`下载图片失败：${response.status}`);
              const blob = await response.blob();
              const extension = blob.type.split('/')[1]?.split(';')[0]?.replace('jpeg', 'jpg') || 'png';
              files[`image-${index + 1}.${extension}`] = new Uint8Array(await blob.arrayBuffer());
            }));
            const archive = await new Promise((resolve, reject) => zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data)));
            const link = document.createElement('a');
            link.href = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
            link.download = `images-${timestamp}.zip`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          } catch (error) {
            console.error('批量下载失败', error);
          }
          break;
        }
      }
    }, true); // 使用捕获阶段确保能捕获到事件
    
    document.body.appendChild(toolbar);
    return toolbar;
  }

  closeFloatingEditMenu() {
    if (!this.floatingToolbar) return;
    this.floatingToolbar.classList.remove('is-edit-menu-open');
    this.floatingToolbar.querySelector('[data-action="edit"]')?.setAttribute('aria-expanded', 'false');
  }

  hideFloatingToolbar() {
    if (!this.floatingToolbar) return;
    this.closeFloatingEditMenu();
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

  updateFloatingToolbar() {
    if (!this.floatingToolbar) return;
    if (this.state.isPanning || !this.selectedIds.size) {
      this.hideFloatingToolbar();
      return;
    }

    const selected = [...this.selectedIds].map((id) => this.nodes.get(id)).filter(Boolean);
    if (!selected.length) return this.hideFloatingToolbar();
    const node = selected.length === 1 ? selected[0] : null;
    if (node && this.openGenerationMenu === `${node.id}:resolution`) {
      this.hideFloatingToolbar();
      return;
    }

    let buttonType = 'multiple';
    if (node?.type === 'text') buttonType = 'text';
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
    this.floatingToolbar.querySelectorAll('.floating-toolbar-btn').forEach((button) => {
      button.style.display = button.dataset.buttonTypes.split(',').includes(buttonType) ? '' : 'none';
    });
    this.floatingToolbar.querySelectorAll('.floating-toolbar-separator').forEach((separator) => {
      separator.style.display = ['uploaded', 'generated'].includes(buttonType) ? '' : 'none';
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

  updateTransform() {
    if (!this.layer) return;
    const scale = Math.max(0.1, this.state.scale);
    this.layer.style.transform = `translate(${this.state.position.x}px, ${this.state.position.y}px) scale(${scale})`;
    this.layer.style.setProperty('--multi-selection-stroke', `${1 / scale}px`);
    this.layer.style.setProperty('--multi-selection-handle-size', `${9 / scale}px`);
    this.updateMultiSelectionBounds();
    this.updateFloatingToolbar(); // 画布变换时更新工具条位置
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
      node.x = x;
      node.y = y;
      if (node.container) {
        node.container.style.left = `${x}px`;
        node.container.style.top = `${y}px`;
      }
    });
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
    return Array.from(this.nodes.values()).map((node) => {
      const data = cloneSerializable(node.data);
      return {
        id: node.id,
        type: node.type,
        x: node.x,
        y: node.y,
        w: node.w,
        h: node.h,
        minW: node.minW,
        minH: node.minH,
        data,
      };
    });
  }

  restoreNodes(savedNodes = []) {
    Array.from(this.textGenerationTimers.values()).forEach((timer) => clearTimeout(timer));
    this.textGenerationTimers.clear();
    Array.from(this.textGenerationControllers.values()).forEach((controller) => controller.abort());
    this.textGenerationControllers.clear();
    Array.from(this.generationTimers.keys()).forEach((id) => this.clearGenerationTimer(id));
    this.deselectAll(false);
    this.layer?.replaceChildren();
    this.nodes.clear();
    this.nextId = 1;

    savedNodes.forEach((saved) => {
      const id = Number(saved?.id);
      if (!Number.isFinite(id)) return;
      const type = NODE_CONFIG[saved.type] ? saved.type : 'text';
      const cfg = NODE_CONFIG[type];
      const isGeneration = isGenerationNode({ type });
      const data = {
        text: '',
        prompt: '',
        promptHeight: isGeneration ? 151 : 116,
        image: null,
        status: 'idle',
        ...(isGeneration ? GENERATION_DEFAULTS : TEXT_DEFAULTS),
        ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
        ...cloneSerializable(saved.data || {}),
      };
      const node = {
        id,
        type,
        x: Number(saved.x) || 0,
        y: Number(saved.y) || 0,
        w: Number(saved.w) || cfg.w,
        h: Number(saved.h) || cfg.h,
        minW: isGeneration ? NODE_W : Number(saved.minW) || (type === 'preview' ? 300 : cfg.w),
        minH: isGeneration ? NODE_H : Number(saved.minH) || cfg.h,
        data,
        container: null,
      };
      if (isGeneration) this.ensureGenerationData(node);
      this.reconcileNodePlatform(node);
      node.container = this.createNodeElement(node);
      this.nodes.set(id, node);
      this.layer?.appendChild(node.container);
      this.nextId = Math.max(this.nextId, id + 1);
      if (type === 'text') this.lastTextSettings = this.recentPlatformSettings(data, 'text');
      if (isGeneration) this.lastGenerationSettings = {
        ...this.getGenerationSettings(data),
        ...this.recentPlatformSettings(data, 'image'),
      };
    });

    this.requestMinimapRender();
  }

  createNode(type, x, y) {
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
        text: '', prompt: '', promptHeight: isGeneration ? 151 : 116,
        ...(isGeneration ? this.lastGenerationSettings : this.lastTextSettings),
        ...(isGeneration ? { count: 1 } : {}),
        ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
        image: null, status: 'idle',
      },
      container: null,
    };
    if (isGeneration) this.ensureGenerationData(node);
    this.reconcileNodePlatform(node);
    node.container = this.createNodeElement(node);
    this.nodes.set(id, node);
    this.layer?.appendChild(node.container);
    this.selectNode(id);
    this.requestMinimapRender();
    this.scheduleHistory();
    return id;
  }

  createNodeFromSnapshot(saved, x = saved.x, y = saved.y) {
    const type = NODE_CONFIG[saved.type] ? saved.type : 'text';
    const cfg = NODE_CONFIG[type];
    const isGeneration = isGenerationNode({ type });
    const data = {
      text: '', prompt: '', promptHeight: isGeneration ? 151 : 116, image: null, status: 'idle',
      ...(isGeneration ? GENERATION_DEFAULTS : TEXT_DEFAULTS),
      ...(type === 'preview' ? { columns: PREVIEW_COLUMNS, images: [] } : {}),
      ...cloneSerializable(saved.data || {}),
    };
    if (isGeneration && data.status === 'generating') {
      data.status = 'idle';
      data.elapsed = 0;
      data.results = [];
      data.error = '';
    }
    const node = {
      id: this.nextId++, type, x, y,
      w: Number(saved.w) || cfg.w,
      h: Number(saved.h) || cfg.h,
      minW: isGeneration ? NODE_W : Number(saved.minW) || (type === 'preview' ? 300 : cfg.w),
      minH: isGeneration ? NODE_H : Number(saved.minH) || cfg.h,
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
    return localStorage.getItem('mace-copy-preserve-connections') !== '0';
  }

  selectedSnapshots() {
    return this.serializeNodes().filter((node) => this.selectedIds.has(node.id));
  }

  normalizeCopiedGeneration(snapshot) {
    if (!isGenerationNode(snapshot) || snapshot.data?.status !== 'generating') return snapshot;
    Object.assign(snapshot.data, {
      status: 'idle', results: [], elapsed: 0, error: '', generationJobId: '', generationStartedAt: 0,
      generationBatchId: '', generationPreviewIds: [], generationRequest: null, generationSnapshot: null,
    });
    return snapshot;
  }

  copySelectedNodes() {
    const nodes = this.selectedSnapshots();
    if (!nodes.length) return false;
    const selected = new Set(nodes.map((node) => node.id));
    this.clipboard = {
      nodes: cloneSerializable(nodes).map((node) => this.normalizeCopiedGeneration(node)),
      connections: this.preserveCopiedConnections()
        ? this.state.connectionManager.serializeConnections()
          .filter((connection) => selected.has(connection.fromNodeId) || selected.has(connection.toNodeId))
        : [],
    };
    return true;
  }

  duplicateSnapshots(snapshots, connections, dx, dy, captureHistory = true) {
    if (!snapshots.length) return new Map();
    const idMap = new Map();
    const copies = snapshots.map((snapshot) => {
      const copy = this.createNodeFromSnapshot(snapshot, snapshot.x + dx, snapshot.y + dy);
      idMap.set(snapshot.id, copy.id);
      return copy;
    });
    connections.forEach((connection) => {
      this.state.connectionManager?.createConnection(
        idMap.get(connection.fromNodeId) || connection.fromNodeId,
        idMap.get(connection.toNodeId) || connection.toNodeId,
        false,
      );
    });
    this.deselectAll(false);
    copies.forEach((copy) => {
      this.selectedIds.add(copy.id);
      this.setSelected(copy.id, true);
      this.selectedId = copy.id;
    });
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.updateParamPanels();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    if (captureHistory) this.scheduleHistory();
    return idMap;
  }

  pasteCopiedNodes(x, y) {
    const snapshots = cloneSerializable(this.clipboard.nodes || []);
    if (!snapshots.length) return false;
    const xs = snapshots.map((node) => node.x);
    const ys = snapshots.map((node) => node.y);
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const centerY = (Math.min(...ys) + Math.max(...ys)) / 2;
    this.duplicateSnapshots(snapshots, cloneSerializable(this.clipboard.connections || []), x - centerX, y - centerY);
    return true;
  }

  duplicateSelectedNodes() {
    const snapshots = this.selectedSnapshots();
    if (!snapshots.length) return new Map();
    const selected = new Set(snapshots.map((node) => node.id));
    const connections = this.preserveCopiedConnections()
      ? this.state.connectionManager.serializeConnections()
        .filter((connection) => selected.has(connection.fromNodeId) || selected.has(connection.toNodeId))
      : [];
    return this.duplicateSnapshots(snapshots, connections, 0, 0, false);
  }

  createNodeElement(node) {
    const cfg = NODE_CONFIG[node.type] || NODE_CONFIG.text;
    const el = document.createElement('div');
    el.className = `canvas-node canvas-node-${node.type}`;
    el.classList.toggle('has-image-data', isGenerationNode(node) && Boolean(node.data?.image || node.data?.results?.some((result) => result?.url && result.status !== 'error')));
    el.classList.toggle('has-multiple-images', isGenerationNode(node) && node.data?.results?.filter((result) => result?.url && result.status !== 'error').length > 1);
    el.dataset.nodeId = String(node.id);
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;
    el.style.width = `${node.w}px`;
    el.style.height = `${node.h}px`;

    el.innerHTML = `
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
    if (node.type === 'text') {
      const textEmptyClass = node.data.text?.trim() ? '' : ' is-empty';
      const promptEmptyClass = node.data.prompt?.trim() ? '' : ' is-empty';
      const imageInputCount = this.getGenerationInputs(node).filter((input) => input.kind === 'image' && input.value).length;
      return `
        <div class="canvas-node-content canvas-text-node-content">
          <div class="canvas-text-wrapper">
            <div class="canvas-text-editor${textEmptyClass}" contenteditable="false" data-placeholder="双击输入文本，可使用LLM生成">${renderTextTokens(node.data.text)}</div>
          </div>
          <div class="canvas-text-toolbar">
            <button class="canvas-text-action canvas-text-template" type="button" aria-label="模板库" title="模板库">
              <span class="canvas-node-icon">${this.inlineIcon('template')}</span>
            </button>
            <div class="canvas-text-tools">
              <button class="canvas-icon-action" type="button" data-translation-action="translate" aria-label="翻译" title="翻译">${this.inlineIcon('translate')}</button>
              <button class="canvas-icon-action" type="button" data-translation-action="optimize" aria-label="优化" title="优化">${this.inlineIcon('optimize')}</button>
            </div>
            <span class="canvas-text-toolbar-divider" aria-hidden="true"></span>
            <button class="canvas-text-llm-toggle" type="button" aria-expanded="false" aria-label="LLM 参数设置"><span class="canvas-node-icon">${this.inlineIcon('model')}</span>LLM</button>
          </div>
          <div class="text-node-params-panel">
            <div class="generation-input-list text-node-input-list">${this.renderGenerationInputs(node)}</div>
            <div class="text-node-run-error text-node-image-limit-error" ${imageInputCount > 32 ? '' : 'hidden'}>图片描述最多支持 32 张图片</div>
            <div class="text-node-prompt-box" style="height:${node.data.promptHeight || 116}px">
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

    return `
      <div class="canvas-node-content canvas-simple-node-content">
        <span class="canvas-upload-icon">${this.inlineIcon('preview')}</span>
        <span>预览节点（拖入图像）</span>
      </div>
    `;
  }

  renderPreviewBody(node) {
    const images = Array.isArray(node.data.images) ? node.data.images : [];
    const columns = Math.max(PREVIEW_MIN_COLUMNS, Number(node.data.columns) || PREVIEW_COLUMNS);
    const tiles = images.map((image, index) => {
      if (image.status === 'generating') {
        return `<div class="preview-image-tile is-generating" draggable="false" data-image-id="${escapeHtml(image.id)}" data-batch-id="${escapeHtml(image.batchId || '')}">${this.renderGenerationTile(image, 'generating', image.elapsed, index)}</div>`;
      }
      const ratio = image.width > 0 && image.height > 0 ? image.width / image.height : 1;
      const mediaWidth = Math.min(PREVIEW_TILE_SIZE, PREVIEW_TILE_SIZE * ratio);
      const mediaHeight = Math.min(PREVIEW_TILE_SIZE, PREVIEW_TILE_SIZE / ratio);
      return `
        <div class="preview-image-tile${image.loadError ? ' is-error' : ''}" data-image-id="${escapeHtml(image.id)}">
          <div class="preview-image-media" style="width:${mediaWidth}px;height:${mediaHeight}px">
            <img src="${escapeHtml(image.url)}" alt="预览图片 ${index + 1}" draggable="false" data-image-id="${escapeHtml(image.id)}" onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}">
          </div>
          <div class="preview-image-error"><span>${this.inlineIcon('preview')}</span><span>图片加载失败</span></div>
          <span class="preview-image-elapsed">${this.formatGenerationElapsed(image.elapsed)}</span>
          <button class="preview-image-delete" type="button" data-image-index="${index}" aria-label="删除图片">${this.inlineIcon('template-delete')}</button>
        </div>
      `;
    }).join('');
    return `
      <div class="canvas-node-content canvas-preview-node-content">
        <div class="preview-node-header">
          <div class="preview-node-title-group">
            <span class="preview-node-title">预览</span>
            <span class="preview-node-count">${images.length}</span>
          </div>
          <div class="preview-columns-control">
            <span>自定义列数</span>
            <div class="preview-columns-stepper">
              <button class="preview-columns-button" type="button" data-preview-columns="decrement" aria-label="减少列数">${this.inlineIcon('previewArrowLeft')}</button>
              <span class="preview-columns-value">${columns}</span>
              <button class="preview-columns-button" type="button" data-preview-columns="increment" aria-label="增加列数">${this.inlineIcon('previewArrowRight')}</button>
            </div>
          </div>
        </div>
        ${images.length ? `<div class="preview-image-grid" style="grid-template-columns:repeat(${columns}, ${PREVIEW_TILE_SIZE}px); gap:${PREVIEW_GAP}px">${tiles}</div>` : '<div class="preview-empty">连接图片节点后，生成结果会自动添加到这里</div>'}
      </div>
    `;
  }

  getPreviewWidth(columns) {
    const count = Math.max(PREVIEW_MIN_COLUMNS, Number(columns) || PREVIEW_COLUMNS);
    return PREVIEW_PADDING * 2 + count * PREVIEW_TILE_SIZE + (count - 1) * PREVIEW_GAP;
  }

  getPreviewHeight(node) {
    const columns = Math.max(PREVIEW_MIN_COLUMNS, Number(node.data.columns) || PREVIEW_COLUMNS);
    const images = Array.isArray(node.data.images) ? node.data.images : [];
    const rows = Math.max(1, Math.ceil(images.length / columns));
    return PREVIEW_PADDING * 2
      + PREVIEW_HEADER_HEIGHT
      + PREVIEW_SECTION_GAP
      + rows * PREVIEW_TILE_SIZE
      + (rows - 1) * PREVIEW_GAP;
  }

  updatePreviewSize(node) {
    if (!isPreviewNode(node)) return;
    node.h = this.getPreviewHeight(node);
  }

  fitPreviewSize(node) {
    if (!isPreviewNode(node)) return;
    node.w = node.data.images?.length ? this.getPreviewWidth(node.data.columns) : 512;
    node.h = this.getPreviewHeight(node);
    node.container.style.width = `${node.w}px`;
    node.container.style.height = `${node.h}px`;
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    this.scheduleHistory();
  }

  setPreviewColumns(id, value) {
    const node = this.nodes.get(id);
    if (!isPreviewNode(node)) return;
    node.data.columns = Math.max(PREVIEW_MIN_COLUMNS, Number(value) || PREVIEW_COLUMNS);
    node.w = this.getPreviewWidth(node.data.columns);
    this.updatePreviewSize(node);
    this.refreshNode(node);
    this.scheduleHistory();
  }

  commitPreviewImageOrder(id, grid) {
    const node = this.nodes.get(id);
    if (!isPreviewNode(node) || !grid) return false;
    const images = Array.isArray(node.data.images) ? node.data.images : [];
    const imageById = new Map(images.map((image) => [String(image.id), image]));
    const orderedIds = Array.from(grid.querySelectorAll('.preview-image-tile')).map((tile) => tile.dataset.imageId);
    if (orderedIds.length !== images.length || orderedIds.some((imageId) => !imageById.has(imageId))) return false;
    const nextImages = orderedIds.map((imageId) => imageById.get(imageId));
    const changed = nextImages.some((image, index) => image !== images[index]);
    if (changed) {
      node.data.images = nextImages;
      this.scheduleHistory();
    }
    return changed;
  }

  removePreviewImage(id, index) {
    const node = this.nodes.get(id);
    if (!isPreviewNode(node)) return;
    node.data.images.splice(index, 1);
    if (!node.data.images.length) node.w = 512;
    this.updatePreviewSize(node);
    this.refreshNode(node);
    this.scheduleHistory();
  }

  openPreviewImage(nodeId, imageId, compare, trigger) {
    const node = this.nodes.get(nodeId);
    if (!isPreviewNode(node)) return false;
    const image = node.data.images?.find((item) => String(item.id) === String(imageId));
    if (!image?.url || image.loadError) return false;
    this.state.imageLightbox?.open({
      nodeId,
      imageId,
      images: node.data.images,
      compare: Boolean(compare && (image.compareUrl || image.meta?.refs?.[0]?.url)),
      trigger,
    });
    return true;
  }

  openGenerationResult(nodeId, resultIndex, trigger) {
    const node = this.nodes.get(nodeId);
    if (!isGenerationNode(node)) return false;
    const data = this.ensureGenerationData(node);
    const selected = data.results[resultIndex];
    if (selected?.status !== 'success' || !selected.url) return false;
    const createdAt = selected.receivedAt || Date.now();
    const fallbackMeta = this.getGenerationSnapshot(node, data, createdAt);
    const images = data.results
      .filter((result) => result?.status === 'success' && result.url)
      .map((result) => ({
        id: result.id,
        url: result.url,
        width: Number(result.width) || Number(data.customWidth) || 1,
        height: Number(result.height) || Number(data.customHeight) || 1,
        elapsed: Number(result.elapsed) || Number(data.elapsed) || 0,
        receivedAt: result.receivedAt || createdAt,
        sourceNodeId: node.id,
        sourceResultId: result.id,
        logId: result.logId,
        logOutputId: result.logId ? result.id : undefined,
        meta: result.meta || fallbackMeta,
      }));
    if (!images.some((image) => String(image.id) === String(selected.id))) return false;
    this.state.imageLightbox?.open({
      nodeId,
      imageId: selected.id,
      images,
      compare: false,
      trigger,
    });
    return true;
  }

  getGenerationSnapshot(node, data, createdAt) {
    const inputs = this.getGenerationInputs(node);
    const refs = [];
    const addRef = (url, name) => {
      if (url && !refs.some((ref) => ref.url === url)) refs.push({ url, name });
    };
    addRef(data.image, '参考图1');
    (data.localReferences || []).forEach((url, index) => addRef(url, `参考图${index + 1}`));
    inputs.filter((input) => input.kind === 'image').forEach((input) => addRef(input.value, input.label));
    const request = this.getGenerationSettings(data);
    const prompt = this.getGenerationPrompt(node);
    const platformName = this.platformById(data.platformId)?.name || data.platform || '';
    return {
      createdAt,
      status: 'success',
      platform: platformName,
      nodeType: node.type,
      model: data.model || '',
      request,
      prompt,
      refs,
      runMs: Math.round((Number(data.elapsed) || 0) * 1000),
      run: {
        nodeType: node.type,
        node: { ...request, type: node.type },
        prompt,
        refs,
        taskLabel: data.model || '',
      },
    };
  }

  prepareGenerationPreviewTargets(node) {
    if (!isGenerationNode(node)) return [];
    const connected = (this.state.connectionManager?.connections || [])
      .filter((connection) => connection.fromNodeId === node.id)
      .map((connection) => this.nodes.get(connection.toNodeId))
      .filter(isPreviewNode);
    if (connected.length) return connected.map((preview) => preview.id);
    if (!readSetting('outputToPreview')) return [];
    const preview = this.createNodeFromSnapshot({
      type: 'preview',
      w: 512,
      h: 264,
      minW: 300,
      minH: 264,
      data: { columns: PREVIEW_COLUMNS, images: [], receivedBatches: [] },
    }, node.x + node.w + 80, node.y);
    this.state.connectionManager?.createConnection(node.id, preview.id);
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
    return [preview.id];
  }

  syncGenerationResultsToPreviews(node, batchId, previewIds = []) {
    if (!isGenerationNode(node)) return;
    const generationData = this.ensureGenerationData(node);
    const createdAt = Date.now();
    const snapshot = this.getGenerationSnapshot(node, generationData, createdAt);
    const resultWidth = Math.max(1, Number(generationData.customWidth) || 1);
    const resultHeight = Math.max(1, Number(generationData.customHeight) || 1);
    previewIds
      .map((id) => this.nodes.get(id))
      .filter(isPreviewNode)
      .forEach((preview) => {
        preview.data.images ||= [];
        const batchIndex = preview.data.images.findIndex((image) => image.batchId === batchId);
        const results = generationData.results
          .filter((result) => result?.status === 'generating' || (result?.status === 'success' && result.url))
          .map((result) => ({
            id: `${batchId}-${result.index}`,
            batchId,
            status: result.status,
            url: result.url || '',
            width: Math.max(1, Number(result.width) || resultWidth),
            height: Math.max(1, Number(result.height) || resultHeight),
            elapsed: Number(result.elapsed) || Number(generationData.elapsed) || 0,
            sourceNodeId: node.id,
            sourceResultId: result.id,
            logId: result.logId,
            logOutputId: result.logId ? result.id : undefined,
            receivedAt: createdAt,
            compareUrl: snapshot.refs[0]?.url || '',
            meta: {
              ...snapshot,
              request: { ...snapshot.request },
              refs: snapshot.refs.map((ref) => ({ ...ref })),
              run: {
                ...snapshot.run,
                node: { ...snapshot.run.node },
                refs: snapshot.run.refs.map((ref) => ({ ...ref })),
              },
            },
          }));
        if (batchIndex < 0 && !results.length) return;
        preview.data.images = preview.data.images.filter((image) => image.batchId !== batchId);
        if (results.length) preview.data.images.splice(batchIndex < 0 ? preview.data.images.length : batchIndex, 0, ...results);
        preview.data.receivedBatches ||= [];
        if (generationData.status === 'success' && !preview.data.receivedBatches.includes(batchId)) preview.data.receivedBatches.push(batchId);
        preview.w = preview.data.images.length ? this.getPreviewWidth(preview.data.columns) : 512;
        this.updatePreviewSize(preview);
        this.refreshNode(preview);
      });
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
    for (let column = 0; ; column++) {
      const x = Math.round(startX + column * (width + gap));
      for (let row = 0; row < 20; row++) {
        const y = Math.round(startY + row * (height + gap));
        if (!collides(x, y)) return { x, y };
      }
    }
  }

  async splitGenerationResult(nodeId, index, position = null) {
    const node = this.nodes.get(nodeId);
    const result = isGenerationNode(node) ? this.ensureGenerationData(node).results[index] : null;
    if (!result?.url) return false;
    return this.createPreviewDerivedNode({
      id: result.id,
      url: result.url,
      width: result.width,
      height: result.height,
      elapsed: result.elapsed,
      meta: result.meta,
    }, 'split', { position });
  }

  async splitAllGenerationResults(nodeId) {
    const node = this.nodes.get(nodeId);
    const results = isGenerationNode(node)
      ? this.ensureGenerationData(node).results.filter((result) => result?.url)
      : [];
    if (!results.length) return false;
    const sizes = results.map((result) => this.getIdleGenerationSize(result.width, result.height));
    const cellWidth = Math.max(...sizes.map((size) => size.width));
    const cellHeight = Math.max(...sizes.map((size) => size.height));
    const gap = 32;
    const start = this.findFreeNodePosition(cellWidth * 2 + gap, cellHeight * 2 + gap);
    this.state.beginHistoryBatch?.();
    try {
      for (const [index, result] of results.entries()) {
        await this.splitGenerationResult(nodeId, result.index, {
          x: start.x + (index % 2) * (cellWidth + gap),
          y: start.y + Math.floor(index / 2) * (cellHeight + gap),
        });
      }
      await this.state.saveProject?.(true);
      return true;
    } finally {
      this.state.endHistoryBatch?.();
    }
  }

  showGenerationResultMenu(x, y, nodeId, index) {
    this.closeGenerationResultMenu();
    const menu = document.createElement('div');
    menu.className = 'generation-result-context-menu';
    menu.innerHTML = `<button type="button" data-action="split-one"><span class="menu-icon"><span class="ui-icon">${this.inlineIcon('split')}</span></span><span>拆分</span></button><button type="button" data-action="split-all"><span class="menu-icon"><span class="ui-icon">${this.inlineIcon('split')}</span></span><span>全部拆分</span></button>`;
    menu.style.left = `${Math.min(x, window.innerWidth - 176)}px`;
    menu.style.top = `${Math.min(y, window.innerHeight - 88)}px`;
    menu.addEventListener('click', async (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      this.closeGenerationResultMenu();
      if (button.dataset.action === 'split-all') await this.splitAllGenerationResults(nodeId);
      else await this.splitGenerationResult(nodeId, index);
    });
    document.body.appendChild(menu);
    this.generationResultMenu = menu;
    requestAnimationFrame(() => document.addEventListener('pointerdown', this.closeGenerationResultMenuOnOutside, true));
  }

  closeGenerationResultMenuOnOutside = (event) => {
    if (!this.generationResultMenu?.contains(event.target)) this.closeGenerationResultMenu();
  };

  closeGenerationResultMenu() {
    document.removeEventListener('pointerdown', this.closeGenerationResultMenuOnOutside, true);
    this.generationResultMenu?.remove();
    this.generationResultMenu = null;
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
      const requestWidth = Number(meta.request?.customWidth);
      const requestHeight = Number(meta.request?.customHeight);
      const storedWidth = Number(image.width);
      const storedHeight = Number(image.height);
      console.log('[createPreviewDerivedNode]', {
        mode,
        url: image.url,
        'image.width': image.width,
        'image.height': image.height,
        naturalWidth,
        naturalHeight,
        'measured.width': measured.width,
        'measured.height': measured.height,
        'request.width': requestWidth,
        'request.height': requestHeight,
      });
      const useRequestSize = savedResult && ((requestWidth > 1 && requestHeight > 1) || (storedWidth > 1 && storedHeight > 1));
      const imageWidth = Math.max(1, useRequestSize ? (requestWidth || storedWidth) : (measured.width || storedWidth || Number(naturalWidth) || 1));
      const imageHeight = Math.max(1, useRequestSize ? (requestHeight || storedHeight) : (measured.height || storedHeight || Number(naturalHeight) || 1));
      const imageSize = this.getIdleGenerationSize(imageWidth, imageHeight);
      console.log('[getIdleGenerationSize input]', { imageWidth, imageHeight, 'result': imageSize });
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

  getIdleGenerationSize(imageWidth, imageHeight, currentWidth = NODE_W) {
    const ratio = Math.max(1, Number(imageWidth)) / Math.max(1, Number(imageHeight));
    const width = Math.max(this.getGenerationImageMinWidth(ratio), Number(currentWidth) || NODE_W);
    console.log('[getIdleGenerationSize]', {
      imageWidth,
      imageHeight,
      ratio,
      currentWidth,
      'minWidth': this.getGenerationImageMinWidth(ratio),
      'result.width': width,
      'result.height': width / ratio,
    });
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
    if (replaceResults) {
      data.status = 'idle';
      data.results = [];
      data.selectedResultIndex = -1;
      data.error = '';
      data.elapsed = 0;
    }
    data.image = image.url;
    const size = this.getIdleGenerationSize(image.width, image.height, node.w);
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

  hasConnectedTextInput(node) {
    return (this.state.connectionManager?.connections || []).some((connection) => {
      if (connection.toNodeId !== node?.id) return false;
      const source = this.nodes.get(connection.fromNodeId);
      return source?.type === 'text';
    });
  }

  getGenerationInputs(node) {
    const connections = this.state.connectionManager?.connections || [];
    const localReferences = (node.data.localReferences || []).map((value, index) => ({ id: `local:${index}`, key: `local:${index}`, kind: 'image', value, position: index }));
    const inputs = [...connections
      .filter((connection) => connection.toNodeId === node.id)
      .map((connection) => this.nodes.get(connection.fromNodeId))
      .filter(Boolean)
      .flatMap((source) => {
        if (source.type === 'text') {
          return [{ id: source.id, key: `${source.id}:text`, kind: 'text', value: source.data.text || source.data.prompt || '' }];
        }
        const generated = isGenerationNode(source)
          ? (source.data.results || []).filter((result) => result?.status === 'success' && result.url)
          : [];
        return generated.length
          ? generated.map((result, index) => ({ id: source.id, key: `${source.id}:image:${result.id || index}`, kind: 'image', value: result.url }))
          : [source.data.image ? { id: source.id, key: `${source.id}:image`, kind: 'image', value: source.data.image } : null].filter(Boolean);
      }), ...localReferences];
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
    const modelOptions = this.platformModels(node.data.platformId, 'text').map((model) => ({ value: model, label: model }));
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
    this.layer?.querySelectorAll('.text-node-param-menu').forEach((menu) => menu.remove());
  }

  toggleTextMenu(id, menu) {
    this.openTextMenu = this.openTextMenu === `${id}:${menu}` ? null : `${id}:${menu}`;
    const node = this.nodes.get(id);
    if (node) this.refreshNode(node);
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

  renderGenerationInputs(node) {
    const inputs = this.getGenerationInputs(node);
    if (!inputs.length) return '<span class="generation-input-empty">连接文本或图片节点作为输入来源</span>';
    const items = inputs.map((input) => `
      <div class="generation-input-item" data-source-id="${input.id}" data-input-key="${escapeHtml(input.key)}" data-input-kind="${input.kind}" aria-label="${escapeHtml(input.label)}">
        <div class="generation-input-preview generation-input-${input.kind}">
          ${input.kind === 'text'
            ? this.inlineIcon('textInput')
            : input.value
              ? `<img src="${escapeHtml(input.value)}" alt="" draggable="false" onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}">`
              : this.inlineIcon('preview')}
        </div>
        <span class="generation-input-badge">
          <span class="generation-input-index">${input.index}</span>
          <button class="generation-input-remove" type="button" data-source-id="${input.id}" data-input-key="${escapeHtml(input.key)}" aria-label="删除${escapeHtml(input.label)}">${this.inlineIcon('close')}</button>
        </span>
        <span class="generation-input-label">${escapeHtml(input.label)}</span>
      </div>
    `).join('');
    return items;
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
        ? models.map((value) => option('model', value)).join('')
        : '<button class="generation-param-option" type="button" disabled><span class="generation-option-label">暂无生图模型</span></button>';
    }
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
      const image = result?.url ? `<img src="${escapeHtml(canvasImageSrc(result.url))}" alt="生成结果" draggable="false" data-result-index="${index}"${width && height ? ` width="${width}" height="${height}"` : ''} onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}">` : '<span class="generation-result-placeholder"></span>';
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
      const idleResolution = data.idleImageWidth && data.idleImageHeight ? `${data.idleImageWidth} × ${data.idleImageHeight}` : '';
      stage = `<div class="generation-idle-shell${hasImage ? ' has-image' : ''}">${hasImage
        ? `<div class="generation-idle-preview generation-tile-success"><img src="${escapeHtml(canvasImageSrc(data.image))}" alt="上传图片" draggable="false"${data.idleImageWidth && data.idleImageHeight ? ` width="${data.idleImageWidth}" height="${data.idleImageHeight}"` : ''} onmousedown="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}" onclick="if(event.altKey){event.preventDefault();event.stopPropagation();return false;}"><span class="generation-result-resolution">${idleResolution}</span><button class="generation-idle-image-remove" type="button" aria-label="删除图片" title="删除图片">${this.inlineIcon('template-delete')}</button></div>`
        : `<div class="generation-idle-inner"><span class="generation-idle-icon">${this.inlineIcon('aiEdit')}</span><span>双击可上传素材，可直接生成</span></div>`
      }<input class="generation-idle-file-input" type="file" accept="image/*" hidden></div>`;
    } else if (data.results.length > 1) {
      const results = Array.from({ length: data.results.length }, (_, index) => data.results[index] || null);
      const savedIndex = Number(data.selectedResultIndex);
      const selectedIndex = Number.isInteger(savedIndex) && savedIndex >= 0 && results[savedIndex]?.status === 'success'
        ? savedIndex
        : -1;
      if (savedIndex !== selectedIndex) {
      }
      // 不修改 data.selectedResultIndex，只用于渲染
      const aspectRatio = this.getGenerationDisplayRatio(node);
      stage = `<div class="generation-multi-grid" style="--tile-aspect-ratio:${aspectRatio}">${results.map((result, index) => this.renderGenerationTile(result, data.status, data.elapsed, index, index === selectedIndex)).join('')}</div>`;
    } else {
      stage = `<div class="generation-single-state">${this.renderGenerationTile(data.results[0], data.status, data.elapsed, 0)}</div>`;
    }

    return `
      <div class="canvas-node-content canvas-gen-node-content">
        ${stage}
        <div class="generation-node-params-panel">
          <div class="generation-input-list">${this.renderGenerationInputs(node)}</div>
          <div class="generation-prompt-box" style="height:${data.promptHeight || 151}px">
            <div class="generation-prompt-editor${promptEmptyClass}" contenteditable="${hasConnectedText ? 'false' : 'true'}" data-placeholder="${hasConnectedText ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供'}">${escapeHtmlWithBreaks(data.prompt)}</div>
            <button class="generation-prompt-resize" type="button" aria-label="调整提示词高度"></button>
          </div>
          <div class="generation-params-footer">
            <div class="generation-param-actions">
              ${this.renderGenerationParamGroup(node, 'platform', 'platform', this.platformLabel(data))}
              ${this.renderGenerationParamGroup(node, 'model', 'model', this.modelLabel(data, 'image'))}
              ${this.renderGenerationParamGroup(node, 'resolution', 'resolution', `${data.quality}·${data.resolution}·${ratioLabel}`)}
              ${this.renderGenerationParamGroup(node, 'count', 'count', `${data.count}张`)}
            </div>
            <div class="generation-param-utilities">
              <button class="generation-param-icon-button" type="button" data-action="open-prompt-library" aria-label="提示词模板库" title="提示词模板库"${hasConnectedText ? ' disabled' : ''}>${this.inlineIcon('template')}</button>
              <button class="generation-param-icon-button" type="button" data-translation-action="translate" aria-label="翻译" title="翻译"${hasConnectedText ? ' disabled' : ''}>${this.inlineIcon('translate')}</button>
              <button class="generation-param-icon-button" type="button" data-translation-action="optimize" aria-label="优化" title="优化"${hasConnectedText ? ' disabled' : ''}>${this.inlineIcon('optimize')}</button>
              <button class="generation-run-btn generation-panel-run primary-bubble-effect" type="button" aria-label="生成"><span>${this.inlineIcon('play')}</span></button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  refreshNode(node) {
    if (!node?.container) return;
    const selected = this.selectedIds.has(node.id);
    const oldContainer = node.container;
    const transientButtons = [...oldContainer.querySelectorAll('[data-translation-action]')].map((button) => ({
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
    const fresh = this.createNodeElement(node);
    fresh.classList.toggle('selected', selected);
    fresh.classList.toggle('params-open', selected && this.selectedIds.size === 1);
    node.container.replaceWith(fresh);
    node.container = fresh;
    transientButtons.forEach(({ action, loading, disabled }) => {
      const button = fresh.querySelector(`[data-translation-action="${action}"]`);
      if (!button) return;
      button.classList.toggle('is-loading', loading);
      button.disabled = disabled;
    });
    const textRunButton = fresh.querySelector('.text-node-run-btn');
    if (textRunButton && textRunState?.loading && this.textGenerationControllers.has(node.id)) {
      const showStop = textRunState.stopReady && fresh.matches(':hover');
      textRunButton.classList.toggle('is-loading', textRunState.loading);
      textRunButton.classList.toggle('is-stop', showStop);
      textRunButton.innerHTML = showStop
        ? `<span>${this.inlineIcon('stop')}</span>`
        : '<span class="text-node-loading-icon" aria-hidden="true"></span>';
      textRunButton.disabled = false;
      if (textRunState.stopReady) textRunButton.setAttribute('data-stop-ready', 'true');
      if (textRunState.busy) textRunButton.setAttribute('aria-busy', textRunState.busy);
      textRunButton.setAttribute('aria-label', showStop ? '停止' : textRunState.loading ? '取消' : '运行');
    }
    this.updateParamPanels();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  refreshGenerationNode(node) {
    this.refreshNode(node);
    this.updateFloatingToolbar();
  }

  updateGenerationElapsed(node, batchId = node.data?.generationBatchId, previewIds = node.data?.generationPreviewIds || [], elapsed = this.generationElapsed(node.data)) {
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
      this.clearGenerationTimer(id);
      data.status = 'idle';
      data.elapsed = 0;
      data.results = [];
      data.selectedResultIndex = -1;
      data.error = '';
      data.localReferences = []; // 清空本地引用（上传的图片）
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

  clearGenerationTimer(id) {
    const timers = this.generationTimers.get(id);
    if (!timers) return;
    timers.controller?.abort();
    this.generationTimers.delete(id);
  }

  async stopGeneration(id) {
    const node = this.nodes.get(Number(id));
    if (!node) return false;
    if (node.type === 'text') return this.clearTextGeneration(node.id);
    if (!isGenerationNode(node)) return false;
    const data = this.ensureGenerationData(node);
    const jobId = data.generationJobId;
    this.clearGenerationTimer(node.id);
    if (jobId) {
      try { await fetch(`/api/generate/image/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' }); } catch {}
    }
    data.results = (data.results || []).filter((result) => result?.status === 'success');
    data.status = data.results.length ? 'success' : 'idle';
    data.error = '';
    data.generationJobId = '';
    data.generationStartedAt = 0;
    data.generationRequest = null;
    data.generationSnapshot = null;
    this.applyGenerationRatio(node);
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    void this.state.saveProject?.(true);
    return true;
  }

  recordGenerationFailure(node, data, batchId, startedAt, error) {
    const message = localizeGenerationError(error?.message || String(error || '上游生图接口错误，请重试'));
    const createdAt = Date.now();
    data.elapsed = startedAt ? Math.max(0, (Date.now() - Number(startedAt)) / 1000) : this.generationElapsed(data);
    data.status = 'error';
    data.error = message;
    data.generationJobId = '';
    data.generationStartedAt = 0;
    data.generationRequest = null;
    data.generationSnapshot = null;
    const resultCount = data.results.length || Math.max(1, Number(data.count) || 1);
    data.results = Array.from({ length: resultCount }, (_, index) => {
      const existing = data.results[index];
      return existing?.status === 'success' ? existing : {
        id: `${batchId}-error-${index}`,
        index,
        status: 'error',
        elapsed: data.elapsed,
        error: message,
      };
    });
    const snapshot = this.getGenerationSnapshot(node, data, createdAt);
    this.state.generationLog?.add({
      ...snapshot,
      batchId,
      resultIndex: null,
      resultCount,
      status: 'failed',
      error: message,
      outputs: [],
    });
    this.applyGenerationRatio(node);
    this.refreshGenerationNode(node);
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
    const button = node.container?.querySelector('.text-node-run-btn');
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
      if (useImageToText && imageInputs.length > 32) throw new Error('图片描述最多支持 32 张图片');
      if (!hasImageInput && !prompt) throw new Error('请输入文本生成提示词');
      node.data.textError = '';
      if (button) {
        button.classList.add('is-loading');
        button.innerHTML = '<span class="text-node-loading-icon" aria-hidden="true"></span>';
        button.setAttribute('aria-busy', 'true');
        button.setAttribute('aria-label', '取消');
      }
      this.textGenerationTimers.set(id, setTimeout(() => {
        if (this.textGenerationControllers.get(id) !== controller) return;
        const currentButton = this.nodes.get(id)?.container?.querySelector('.text-node-run-btn');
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
      const currentButton = this.nodes.get(id)?.container?.querySelector('.text-node-run-btn');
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

  generationElapsed(data) {
    const startedAt = Number(data?.generationStartedAt);
    return startedAt ? Math.max(0, (Date.now() - startedAt) / 1000) : Math.max(0, Number(data?.elapsed) || 0);
  }

  startGenerationTimer(node, controller, batchId, previewIds) {
    this.generationTimers.set(node.id, { controller, batchId, previewIds });
    this.updateGenerationElapsed(node, batchId, previewIds, this.generationElapsed(this.ensureGenerationData(node)));
    this.ensureGenerationTicker();
  }

  ensureGenerationTicker() {
    if (this.generationTickerRunning) return;
    this.generationTickerRunning = true;
    const tick = () => {
      for (const [nodeId, timer] of this.generationTimers) {
        const node = this.nodes.get(nodeId);
        if (!node || timer.controller?.signal.aborted) {
          this.clearGenerationTimer(nodeId);
          continue;
        }
        const data = this.ensureGenerationData(node);
        this.updateGenerationElapsed(node, timer.batchId, timer.previewIds, this.generationElapsed(data));
      }
      if (this.generationTimers.size === 0) {
        this.generationTickerRunning = false;
        return;
      }
      setTimeout(tick, 500);
    };
    setTimeout(tick, 500);
  }

  async pollGenerationJob(id, controller, request, batchId, previewIds, snapshot, create = false) {
    const node = this.nodes.get(id);
    const data = node && this.ensureGenerationData(node);
    if (!node || !data?.generationJobId) return;
    let createJob = create;
    while (!controller.signal.aborted && this.nodes.has(id)) {
      const url = `/api/generate/image/jobs/${encodeURIComponent(data.generationJobId)}`;
      const response = await fetch(url, {
        method: createJob ? 'POST' : 'GET',
        headers: createJob ? { 'Content-Type': 'application/json' } : undefined,
        signal: controller.signal,
        body: createJob ? JSON.stringify(request) : undefined,
      });
      if (!response.ok) {
        if (!createJob && response.status === 404 && request) {
          createJob = true;
          continue;
        }
        throw new Error(await responseErrorMessage(response, `图片生成请求失败（HTTP ${response.status}）`));
      }
      const payload = await response.json().catch(() => ({}));
      if (Array.isArray(payload.images) && payload.images.length) {
        await this.applyGenerationProgress(id, controller, payload.images, batchId, previewIds, snapshot);
      }
      if (payload.status === 'generating') {
        createJob = false;
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      if (payload.status === 'success' && Array.isArray(payload.images)) {
        await this.finishGenerationSuccess(id, controller, payload, batchId, previewIds, snapshot);
        return;
      }
      throw new Error(apiErrorMessage(payload, '图片生成响应无效'));
    }
  }

  async applyGenerationProgress(id, controller, images, batchId, previewIds, snapshot) {
    const node = this.nodes.get(id);
    const data = node && this.ensureGenerationData(node);
    if (!node || !data || this.generationTimers.get(id)?.controller !== controller) return;
    let changed = false;
    for (const image of images) {
      const index = Number(image.index);
      if (!Number.isInteger(index) || data.results[index]?.status === 'success') continue;
      const url = this.state.persistImageUrl ? await this.state.persistImageUrl(image.url, 'output') : image.url;
      if (!this.nodes.has(id) || controller.signal.aborted || this.generationTimers.get(id)?.controller !== controller) return;
      const result = {
        id: `${batchId}-${index}`,
        index,
        status: 'success',
        elapsed: Math.max(0, Number(image.elapsed) || this.generationElapsed(data)),
        url,
        width: Math.max(1, Number(image.width) || Number(data.customWidth) || 1),
        height: Math.max(1, Number(image.height) || Number(data.customHeight) || 1),
        receivedAt: Date.now(),
        meta: snapshot,
      };
      data.results[index] = result;
      // 立即添加到日志
      const log = this.state.generationLog?.add({
        ...snapshot,
        batchId,
        resultIndex: result.index,
        resultCount: data.results.length,
        outputs: [{ id: result.id, url: result.url, width: result.width, height: result.height, elapsed: result.elapsed, receivedAt: result.receivedAt }],
      });
      if (log) result.logId = log.id;
      changed = true;
    }
    if (!changed) return;
    this.applyGenerationRatio(node);
    this.refreshGenerationNode(node);
    this.updateFloatingToolbar();
    this.syncGenerationResultsToPreviews(node, batchId, previewIds);
    this.scheduleHistory();
    void this.state.saveProject?.();
  }

  async finishGenerationSuccess(id, controller, payload, batchId, previewIds, snapshot) {
    const node = this.nodes.get(id);
    const data = node && this.ensureGenerationData(node);
    if (!node || !data || this.generationTimers.get(id)?.controller !== controller) return;
    const outputUrls = await Promise.all(payload.images.map(async (image) => {
      const existing = data.results[Number(image.index)];
      if (existing?.status === 'success' && existing.url) return existing.url;
      return this.state.persistImageUrl ? this.state.persistImageUrl(image.url, 'output') : image.url;
    }));
    if (!this.nodes.has(id) || controller.signal.aborted || this.generationTimers.get(id)?.controller !== controller) return;

    this.generationTimers.delete(id);
    data.elapsed = this.generationElapsed(data);
    data.status = 'success';
    data.error = '';
    data.generationJobId = '';
    data.generationStartedAt = 0;
    data.generationRequest = null;
    data.generationSnapshot = null;
    const createdAt = Date.now();
    data.selectedResultIndex = -1;
    data.results = payload.images.map((image, position) => {
      const index = Number(image.index);
      const existing = data.results[index];
      return existing?.status === 'success' ? existing : {
        id: `${id}-${createdAt}-${index}`,
        index,
        status: 'success',
        elapsed: Math.max(0, Number(image.elapsed) || data.elapsed),
        url: outputUrls[position],
        width: Math.max(1, Number(image.width) || Number(data.customWidth) || 1),
        height: Math.max(1, Number(image.height) || Number(data.customHeight) || 1),
        receivedAt: createdAt,
        meta: snapshot,
      };
    });
    [...data.results].reverse().forEach((result) => {
      // 只为还没有 logId 的结果添加日志
      if (result.logId) return;
      const log = this.state.generationLog?.add({
        ...snapshot,
        batchId,
        resultIndex: result.index,
        resultCount: data.results.length,
        outputs: [{ id: result.id, url: result.url, width: result.width, height: result.height, elapsed: result.elapsed, receivedAt: result.receivedAt }],
      });
      if (log) result.logId = log.id;
    });
    this.applyGenerationRatio(node);
    this.refreshGenerationNode(node);
    this.syncGenerationResultsToPreviews(node, batchId, previewIds);
    this.scheduleHistory();
    
    // 触发成功音效
    if (typeof window.playSuccessSound === 'function') {
      window.playSuccessSound();
    }
  }

  resumeGenerations() {
    this.nodes.forEach((node) => {
      if (!isGenerationNode(node)) return;
      const data = this.ensureGenerationData(node);
      if (data.status !== 'generating' || !data.generationJobId || !data.generationRequest) return;
      const batchId = data.generationBatchId || `${node.id}-${data.generationStartedAt || Date.now()}`;
      const previewIds = [...new Set([
        ...(Array.isArray(data.generationPreviewIds) ? data.generationPreviewIds : []),
        ...this.prepareGenerationPreviewTargets(node),
      ])];
      data.generationBatchId = batchId;
      data.generationPreviewIds = previewIds;
      data.elapsed = this.generationElapsed(data);
      if (!data.results.length) {
        data.results = Array.from({ length: Math.max(1, Number(data.count) || 1) }, (_, index) => ({
          id: `${batchId}-generating-${index}`,
          index,
          status: 'generating',
          elapsed: data.elapsed,
        }));
      } else {
        data.results.forEach((result) => {
          if (result?.status === 'generating') result.elapsed = data.elapsed;
        });
      }
      this.applyGenerationRatio(node);
      this.refreshGenerationNode(node);
      this.syncGenerationResultsToPreviews(node, batchId, previewIds);
      this.clearGenerationTimer(node.id);
      const controller = new AbortController();
      this.startGenerationTimer(node, controller, batchId, previewIds);
      this.pollGenerationJob(node.id, controller, data.generationRequest, batchId, previewIds, data.generationSnapshot || this.getGenerationSnapshot(node, data, Date.now()))
        .catch((error) => {
          if (error?.name === 'AbortError' || controller.signal.aborted || !this.nodes.has(node.id)) return;
          if (this.generationTimers.get(node.id)?.controller === controller) this.clearGenerationTimer(node.id);
          this.recordGenerationFailure(node, data, batchId, data.generationStartedAt, error);
          this.syncGenerationResultsToPreviews(node, batchId, previewIds);
          this.scheduleHistory();
        });
    });
  }

  async runGeneration(id) {
    const node = this.nodes.get(id);
    if (!node || !isGenerationNode(node)) return;
    this.clearGenerationTimer(id);
    const data = this.ensureGenerationData(node);
    const startedAt = Date.now();
    const batchId = `${id}-${startedAt}`;
    let previewIds = [];
    let controller = null;
    try {
      const configError = this.generationConfigError(data);
      if (configError) throw new Error(configError);
      controller = new AbortController();
      this.generationTimers.set(id, { controller });
      const automaticRatio = await this.resolveAutomaticGenerationRatio(node);
      if (!this.nodes.has(id) || controller.signal.aborted || this.generationTimers.get(id)?.controller !== controller) return;
      if (automaticRatio) {
        data.automaticRatioWidth = automaticRatio.width;
        data.automaticRatioHeight = automaticRatio.height;
        this.calculateGenerationSize(node);
      }
      previewIds = this.prepareGenerationPreviewTargets(node);
      // 在开始新生成任务前，将之前已完成的结果添加到日志
      const previousSuccessResults = (data.results || []).filter((result) => result?.status === 'success' && result.url && !result.logId);
      if (previousSuccessResults.length > 0) {
        const oldSnapshot = this.getGenerationSnapshot(node, data, Date.now());
        previousSuccessResults.forEach((result) => {
          const log = this.state.generationLog?.add({
            ...oldSnapshot,
            batchId: data.generationBatchId || `${id}-${Date.now()}`,
            resultIndex: result.index,
            resultCount: data.results.length,
            outputs: [{ id: result.id, url: result.url, width: result.width, height: result.height, elapsed: result.elapsed, receivedAt: result.receivedAt }],
          });
          if (log) result.logId = log.id;
        });
      }
      data.generationDisplayWidth = 0;
      data.status = 'generating';
      data.elapsed = 0;
      const snapshot = this.getGenerationSnapshot(node, data, Date.now());
      const request = {
        projectId: this.state.projectId,
        platformId: data.platformId,
        model: data.model,
        prompt: snapshot.prompt,
        count: Number(data.count),
        width: Number(data.customWidth),
        height: Number(data.customHeight),
        quality: data.quality,
        size: data.ratio === '自动' && !automaticRatio ? 'auto' : undefined,
        referenceImages: snapshot.refs.map((ref) => ref.url),
      };
      data.generationJobId = globalThis.crypto?.randomUUID?.() || `${id}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      data.generationStartedAt = startedAt;
      data.generationBatchId = batchId;
      data.generationPreviewIds = previewIds;
      data.generationRequest = request;
      data.generationSnapshot = snapshot;
      data.results = Array.from({ length: Math.max(1, Number(data.count) || 1) }, (_, index) => ({
        id: `${batchId}-generating-${index}`,
        index,
        status: 'generating',
        elapsed: 0,
      }));
      data.error = '';
      this.applyGenerationRatio(node);
      this.refreshGenerationNode(node);
      this.syncGenerationResultsToPreviews(node, batchId, previewIds);
      this.startGenerationTimer(node, controller, batchId, previewIds);
      this.scheduleHistory();
      await this.state.saveProject?.(true);
      await this.pollGenerationJob(id, controller, request, batchId, previewIds, snapshot, true);
    } catch (error) {
      if (controller?.signal.aborted || (controller && this.generationTimers.get(id)?.controller !== controller) || (controller && !this.nodes.has(id))) return;
      if (error?.name === 'AbortError') return;
      if (controller && this.generationTimers.get(id)?.controller === controller) this.clearGenerationTimer(id);
      this.recordGenerationFailure(node, data, batchId, startedAt, error);
      this.syncGenerationResultsToPreviews(node, batchId, previewIds);
      this.scheduleHistory();
    }
  }

  closeGenerationMenu() {
    if (!this.openGenerationMenu) return;
    this.openGenerationMenu = null;
    this.layer?.querySelectorAll('.generation-param-menu').forEach((menu) => menu.remove());
    this.layer?.querySelectorAll('.generation-param-trigger[aria-expanded="true"]').forEach((trigger) => trigger.setAttribute('aria-expanded', 'false'));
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
    if (node) this.refreshGenerationNode(node);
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
    this.openGenerationMenu = keepOpen ? `${id}:resolution` : null;
    this.refreshGenerationNode(node);
    this.scheduleHistory();
    void this.state.saveProject?.(true);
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
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.updateParamPanels();
    this.updateFloatingToolbar();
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
    this.updateFloatingToolbar();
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
      
      node.container?.classList.toggle('params-open', Boolean(node.id === activeId && (textParamsOpen || generationParamsOpen)));
      node.container?.classList.toggle('generation-params-open', generationParamsOpen);
      node.container?.classList.toggle('text-params-open', textParamsOpen);
      node.container?.querySelector('.canvas-text-llm-toggle')?.setAttribute('aria-expanded', String(textParamsOpen));
      if (isImageGenerationNode || isTextNode) {
        node.container?.querySelectorAll('.generation-input-list').forEach((list) => {
          list.innerHTML = this.renderGenerationInputs(node);
        });
      }
      if (isImageGenerationNode) {
        const hasConnectedText = this.hasConnectedTextInput(node);
        const editor = node.container?.querySelector('.generation-prompt-editor');
        if (hasConnectedText && node.data.prompt) node.data.prompt = '';
        editor?.classList.toggle('is-empty', hasConnectedText || !node.data.prompt?.trim());
        if (hasConnectedText && editor) editor.innerHTML = '';
        editor?.setAttribute('contenteditable', String(!hasConnectedText));
        editor?.setAttribute('data-placeholder', hasConnectedText ? '当前提示词已由上游节点提供' : '可直接文字生图，或由上游节点提供');
        node.container?.querySelectorAll('.generation-param-utilities [data-translation-action], .generation-param-utilities [data-action="open-prompt-library"]').forEach((button) => {
          button.disabled = hasConnectedText || button.classList.contains('is-loading');
        });
      }
      if (isTextNode) {
        const limitError = node.container?.querySelector('.text-node-image-limit-error');
        if (limitError) limitError.hidden = this.getGenerationInputs(node).filter((input) => input.kind === 'image' && input.value).length <= 32;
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
    this.updateFloatingToolbar();
    if (refresh) this.requestMinimapRender();
  }

  restoreSelection(ids = []) {
    this.deselectAll(false);
    ids.forEach((id) => {
      if (!this.nodes.has(id)) return;
      this.selectedIds.add(id);
      this.selectedId = id;
      this.setSelected(id, true);
    });
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.updateParamPanels();
    this.requestMinimapRender();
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
    this.scheduleHistory();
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
    if (this.selectedId === id) {
      this.selectedId = null;
    }
    // 删除任何节点时都隐藏悬浮工具条
    this.hideFloatingToolbar();
    this.state.selectedNodeId = this.selectedId;
    this.state.selectedNodeIds = new Set(this.selectedIds);
    this.updateParamPanels();

    if (refresh) this.requestMinimapRender();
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
      node.w = original.w * scale;
      node.h = original.h * scale;
      Object.assign(node.container.style, { left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: `${node.h}px` });
    });
    this.updateMultiSelectionBounds();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  startDrag(id, nodeX, nodeY, pointerX, pointerY) {
    const node = this.nodes.get(id);
    if (!node) return;
    const ids = this.selectedIds.has(id) ? [...this.selectedIds] : [id];
    const items = ids.map((nodeId) => {
      const item = this.nodes.get(nodeId);
      return item && { id: nodeId, x: item.x, y: item.y };
    }).filter(Boolean);
    this.dragging = { id, nodeX, nodeY, pointerX, pointerY, items, container: node.container };
    // 拖动开始时隐藏工具条
    if (this.floatingToolbar) {
      this.floatingToolbar.classList.remove('is-visible');
    }
    
    // 拖动时隐藏工具条
    if (this.floatingToolbar) {
      this.floatingToolbar.classList.remove('is-visible');
    }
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
    this.state.connectionManager?.redraw();
    this.updateMultiSelectionBounds();
    this.requestMinimapRender();
  }

  endDrag() {
    this.requestMinimapRender();
    this.dragging = null;
    this.scheduleHistory();
    this.state.saveProject?.(true);
    // 拖动结束后重新显示工具条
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
    const minW = isPreviewNode(node)
      ? (node.data.images?.length ? this.getPreviewWidth(PREVIEW_MIN_COLUMNS) : 512)
      : isGeneration && ratio
        ? this.resizing.hasOutputLayout
          ? this.getGenerationLayoutCount(node) > 1
            ? this.getGenerationMultiMinWidth(node, ratio)
            : this.getGenerationSingleMinWidth(ratio)
          : this.getGenerationImageMinWidth(ratio)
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
      newH = Math.max(isGeneration ? GENERATION_MIN_SHORT_SIDE : (node.minH || NODE_H), nodeH + (pointerY - py));
      if (this.state.snapEnabled) {
        const grid = this.state.gridSize;
        newW = Math.round(newW / grid) * grid;
        newH = Math.round(newH / grid) * grid;
        newW = Math.max(minW, newW);
        newH = Math.max(isGeneration ? GENERATION_MIN_SHORT_SIDE : (node.minH || NODE_H), newH);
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
    this.updateMultiSelectionBounds();
    this.state.connectionManager?.redraw();
    this.requestMinimapRender();
  }

  endResize() {
    this.requestMinimapRender();
    this.resizing = null;
    this.scheduleHistory();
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
    this.scheduleHistory();
  }

  moveNodes(ids, { x, y, dx = 0, dy = 0, step = 24 } = {}) {
    const clamp = (value) => Math.max(-100000, Math.min(100000, value));
    const absoluteX = Number(x);
    const absoluteY = Number(y);
    ids.forEach((id, index) => {
      const node = this.nodes.get(Number(id));
      if (!node) return;
      node.x = clamp(Number.isFinite(absoluteX) ? absoluteX + index * step : node.x + (Number(dx) || 0));
      node.y = clamp(Number.isFinite(absoluteY) ? absoluteY + index * step : node.y + (Number(dy) || 0));
      if (node.container) {
        node.container.style.left = `${node.x}px`;
        node.container.style.top = `${node.y}px`;
      }
    });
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
    if (node.container) {
      node.container.style.width = `${node.w}px`;
      node.container.style.height = `${node.h}px`;
    }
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
    if (!this.selectedIds.has(id) || this.selectedIds.size !== 1) this.selectNode(id);
    if (this.editingTextNodeId && this.editingTextNodeId !== id) this.finishTextEditing();
    this.openTextParamsNodeId = null;
    this.editingTextNodeId = id;
    node.container.classList.add('text-editing');
    this.updateParamPanels();
    const editor = node.container.querySelector('.canvas-text-editor');
    if (!editor) return;
    editor.contentEditable = 'true';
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
    if (!this.editingTextNodeId) return;
    const node = this.nodes.get(this.editingTextNodeId);
    if (node?.container) {
      const editor = node.container.querySelector('.canvas-text-editor');
      if (editor) {
        node.data.text = textEditorValue(editor);
        editor.contentEditable = 'false';
        editor.innerHTML = renderTextTokens(node.data.text);
        editor.classList.toggle('is-empty', !editor.textContent.trim());
      }
      node.container.classList.remove('text-editing');
    }
    this.editingTextNodeId = null;
    this.updateParamPanels();
    this.scheduleHistory();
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
      editor.innerHTML = renderTextTokens(text);
      editor.classList.toggle('is-empty', !text.trim());
    }
    this.scheduleHistory();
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
      editor.innerHTML = escapeHtmlWithBreaks(prompt);
      editor.classList.toggle('is-empty', !prompt.trim());
    }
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
  bindEvents(container, id) {
    container.addEventListener('contextmenu', (event) => {
      const node = this.nodes.get(id);
      const data = node && isGenerationNode(node) ? this.ensureGenerationData(node) : null;
      const tile = event.target.closest('.generation-result-tile.generation-tile-success[data-result-index]');
      if (!data || !tile || !container.contains(tile) || data.results?.filter((result) => result?.status === 'success' && result.url).length < 2) return;
      event.preventDefault();
      event.stopPropagation();
      this.showGenerationResultMenu(event.clientX, event.clientY, id, Number(tile.dataset.resultIndex));
    }, true);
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
    const idleShell = container.querySelector('.generation-idle-shell');
    const idleFileInput = container.querySelector('.generation-idle-file-input');

    inputPort?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const node = this.nodes.get(id);
      if (!node || (!isGenerationNode(node) && node.type !== 'text')) return;
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.startDrawConnection(id, 'input');
    });

    outputPort?.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.startDrawConnection(id);
    });

    inputPort?.addEventListener('pointerup', (e) => {
      const connectionManager = this.state.connectionManager;
      if (connectionManager?.drawingConnection?.fromNodeId == null) return;
      e.preventDefault();
      e.stopPropagation();
      connectionManager.finishDrawConnection(id);
    });

    outputPort?.addEventListener('pointerup', (e) => {
      const connectionManager = this.state.connectionManager;
      if (connectionManager?.drawingConnection?.toNodeId == null) return;
      e.preventDefault();
      e.stopPropagation();
      connectionManager.finishDrawConnection(id);
    });

    textEditor?.addEventListener('copy', (event) => {
      const selection = window.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!textEditor.contains(range.commonAncestorContainer)) return;
      const copy = document.createElement('div');
      copy.append(range.cloneContents());
      event.preventDefault();
      event.clipboardData?.setData('text/plain', textEditorValue(copy));
    });

    textEditor?.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.startTextEditing(id, e);
    });
    textEditor?.addEventListener('paste', (event) => {
      if (textEditor.contentEditable !== 'true') return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      document.execCommand('insertHTML', false, renderTextTokens(text));
      const node = this.nodes.get(id);
      if (node) node.data.text = textEditorValue(textEditor);
      textEditor.classList.toggle('is-empty', !textEditor.textContent.trim());
      this.scheduleHistory(400);
    });

    idleFileInput?.addEventListener('click', (e) => e.stopPropagation());
    idleFileInput?.addEventListener('change', async (e) => {
      const [file] = e.target.files || [];
      e.target.value = '';
      if (file) await this.setGenerationNodeImageFromFile(id, file);
    });

    container.querySelector('.generation-idle-image-remove')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const node = this.nodes.get(id);
      if (!node) return;
      const data = this.ensureGenerationData(node);
      data.image = null;
      data.idleImageRatio = null;
      data.idleImageWidth = null;
      data.idleImageHeight = null;
      node.w = NODE_W;
      node.h = NODE_H;
      this.refreshGenerationNode(node);
      this.scheduleHistory();
    });

    container.querySelectorAll('.generation-result-delete').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.removeGenerationResult(id, Number(button.dataset.resultIndex));
      });
    });


    container.querySelectorAll('.preview-columns-button').forEach((button) => {
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        if (!this.selectedIds.has(id)) this.selectNode(id, event.shiftKey);
      });
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const node = this.nodes.get(id);
        if (!isPreviewNode(node)) return;
        const current = Math.max(1, Number(node.data.columns) || PREVIEW_COLUMNS);
        const next = button.dataset.previewColumns === 'increment' ? current + 1 : current - 1;
        this.setPreviewColumns(id, next);
      });
    });

    container.querySelectorAll('.preview-image-delete').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.removePreviewImage(id, Number(button.dataset.imageIndex));
      });
    });

    const previewGrid = container.querySelector('.preview-image-grid');
    container.querySelectorAll('.preview-image-tile').forEach((tile) => {
      tile.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || event.target.closest('.preview-image-delete')) return;
        event.stopPropagation();
        this.selectNode(id, event.shiftKey);
      });
      tile.addEventListener('click', (event) => {
        if (event.detail > 1 || event.target.closest('.preview-image-delete')) return;
        event.stopPropagation();
        clearTimeout(this.previewClickTimer);
        const imageId = tile.dataset.imageId;
        this.previewClickTimer = setTimeout(() => this.openPreviewImage(id, imageId, false, tile), 250);
      });
      tile.addEventListener('dblclick', (event) => {
        if (event.target.closest('.preview-image-delete')) return;
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(this.previewClickTimer);
        this.previewClickTimer = null;
        this.openPreviewImage(id, tile.dataset.imageId, true, tile);
      });
      tile.addEventListener('contextmenu', (event) => {
        const node = this.nodes.get(id);
        const results = node ? this.ensureGenerationData(node).results : [];
        if (!tile.classList.contains('generation-tile-success') || results.filter((result) => result?.status === 'success' && result.url).length < 2) return;
        event.preventDefault();
        event.stopPropagation();
        this.showGenerationResultMenu(event.clientX, event.clientY, id, Number(tile.dataset.resultIndex));
      });
      tile.addEventListener('dragstart', (event) => {
        event.stopPropagation();
        clearTimeout(this.previewClickTimer);
        this.previewClickTimer = null;
        tile.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', tile.dataset.imageId || '');
        }
      });
      tile.addEventListener('dragend', (event) => {
        event.stopPropagation();
        if (tile.dataset.dropAccepted === 'true') this.commitPreviewImageOrder(id, previewGrid);
        delete tile.dataset.dropAccepted;
        previewGrid?.querySelectorAll('.is-drop-before, .is-drop-after').forEach((item) => item.classList.remove('is-drop-before', 'is-drop-after'));
        const node = this.nodes.get(id);
        if (node) this.refreshNode(node);
      });
    });
    previewGrid?.addEventListener('dragover', (event) => {
      const draggingTile = previewGrid.querySelector('.preview-image-tile.is-dragging');
      if (!draggingTile) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      previewGrid.querySelectorAll('.is-drop-before, .is-drop-after').forEach((item) => item.classList.remove('is-drop-before', 'is-drop-after'));
      const targetTile = event.target.closest('.preview-image-tile:not(.is-dragging)');
      if (!targetTile) {
        const last = [...previewGrid.querySelectorAll('.preview-image-tile:not(.is-dragging)')].at(-1);
        if (last) last.classList.add('is-drop-after');
        previewGrid.appendChild(draggingTile);
        return;
      }
      const targetRect = targetTile.getBoundingClientRect();
      const beforeTarget = event.clientX < targetRect.left + targetRect.width / 2;
      targetTile.classList.add(beforeTarget ? 'is-drop-before' : 'is-drop-after');
      previewGrid.insertBefore(draggingTile, beforeTarget ? targetTile : targetTile.nextSibling);
    });
    previewGrid?.addEventListener('drop', (event) => {
      const draggingTile = previewGrid.querySelector('.preview-image-tile.is-dragging');
      if (!draggingTile) return;
      event.preventDefault();
      event.stopPropagation();
      draggingTile.dataset.dropAccepted = 'true';
    });

    container.querySelectorAll('.preview-image-media img').forEach((image) => {
      const tile = image.closest('.preview-image-tile');
      const updateLoadState = (failed) => {
        const node = this.nodes.get(id);
        const previewImage = node?.data.images?.find((item) => String(item.id) === image.dataset.imageId);
        if (previewImage) previewImage.loadError = failed;
        tile?.classList.toggle('is-error', failed);
      };
      image.addEventListener('load', () => updateLoadState(false), { once: true });
      image.addEventListener('error', () => updateLoadState(true), { once: true });
      if (image.complete) updateLoadState(!image.naturalWidth);
    });

    container.querySelectorAll('.generation-tile-success img').forEach((image) => {
      const updateResolution = () => {
        if (!image.naturalWidth || !image.naturalHeight) return;
        const index = Number(image.dataset.resultIndex);
        const node = this.nodes.get(id);
        const result = node && this.ensureGenerationData(node).results[index];
        if (result) {
          result.width = image.naturalWidth;
          result.height = image.naturalHeight;
        }
        const label = image.closest('.generation-tile-success')?.querySelector('.generation-result-resolution');
        if (label) label.textContent = `${image.naturalWidth} × ${image.naturalHeight}`;
      };
      if (image.complete) updateResolution();
      else image.addEventListener('load', updateResolution, { once: true });
    });

    textEditor?.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'b') return;
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (!range || range.collapsed || !textEditor.contains(range.commonAncestorContainer)) return;
      event.preventDefault();
      event.stopPropagation();
      const tokens = [...textEditor.querySelectorAll('.canvas-variable-token')]
        .filter((item) => range.intersectsNode(item));
      if (tokens.length === 1 && range.toString() === tokens[0].textContent) {
        const text = tokens[0].textContent;
        const textNode = document.createTextNode(text);
        tokens[0].replaceWith(textNode);
        range.selectNode(textNode);
      } else {
        const text = range.toString();
        if (!text || text.includes('\n')) return;
        const mark = document.createElement('mark');
        mark.className = 'canvas-variable-token';
        mark.textContent = text;
        range.deleteContents();
        range.insertNode(mark);
        range.selectNode(mark);
      }
      selection.removeAllRanges();
      selection.addRange(range);
      const node = this.nodes.get(id);
      if (node) node.data.text = textEditorValue(textEditor);
      this.scheduleHistory(400);
    });

    textEditor?.addEventListener('input', () => {
      const node = this.nodes.get(id);
      if (node) {
        node.data.text = textEditorValue(textEditor);
      }
      textEditor.classList.toggle('is-empty', !textEditor.textContent.trim());
      this.scheduleHistory(400);
    });

    promptEditor?.addEventListener('input', () => {
      const node = this.nodes.get(id);
      if (node) node.data.prompt = promptEditor.innerText || promptEditor.textContent;
      promptEditor.classList.toggle('is-empty', !promptEditor.textContent.trim());
      this.scheduleHistory(400);
    });

    promptEditor?.addEventListener('paste', (event) => {
      if (promptEditor.contentEditable !== 'true') return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      if (!document.execCommand('insertText', false, text)) {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const node = this.nodes.get(id);
      if (node) node.data.prompt = promptEditor.innerText || promptEditor.textContent;
      promptEditor.classList.toggle('is-empty', !promptEditor.textContent.trim());
      this.scheduleHistory(400);
    });

    generationPromptEditor?.addEventListener('paste', (event) => {
      if (generationPromptEditor.contentEditable !== 'true') return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      if (!document.execCommand('insertText', false, text)) {
        const selection = window.getSelection();
        if (!selection?.rangeCount) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      const node = this.nodes.get(id);
      if (node) node.data.prompt = generationPromptEditor.innerText || generationPromptEditor.textContent;
      generationPromptEditor.classList.toggle('is-empty', !generationPromptEditor.textContent.trim());
      this.scheduleHistory(400);
    });
    generationPromptEditor?.addEventListener('drop', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });

    generationPromptEditor?.addEventListener('input', () => {
      const node = this.nodes.get(id);
      if (node && this.hasConnectedTextInput(node)) {
        node.data.prompt = '';
        generationPromptEditor.textContent = '';
      } else if (node) {
        node.data.prompt = generationPromptEditor.innerText || generationPromptEditor.textContent;
      }
      generationPromptEditor.classList.toggle('is-empty', !generationPromptEditor.textContent.trim());
      this.scheduleHistory(400);
    });

    paramsPanel?.addEventListener('pointerdown', (e) => e.stopPropagation());
    paramsPanel?.addEventListener('click', (event) => {
      const button = event.target.closest('.generation-input-remove');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      this.removeGenerationInput(id, button.dataset.inputKey);
      if (!String(button.dataset.inputKey).startsWith('local:')) this.state.connectionManager?.removeConnection(Number(button.dataset.sourceId), id);
    });
    generationPanel?.addEventListener('pointerdown', (e) => e.stopPropagation());
    generationPanel?.addEventListener('click', (event) => {
      const button = event.target.closest('.generation-input-remove');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      this.removeGenerationInput(id, button.dataset.inputKey);
      if (!String(button.dataset.inputKey).startsWith('local:')) this.state.connectionManager?.removeConnection(Number(button.dataset.sourceId), id);
    });

    const bindInputSorting = (panel) => {
      const list = panel?.querySelector('.generation-input-list');
      if (!list) return;
      const clearDropIndicator = () => list.querySelectorAll('.is-drop-before, .is-drop-after').forEach((item) => item.classList.remove('is-drop-before', 'is-drop-after'));
      list.addEventListener('pointerover', (event) => {
        const item = event.target.closest('.generation-input-item[data-input-kind="text"]');
        if (item && !item.contains(event.relatedTarget)) this.showInputTextPreview(item);
      });
      list.addEventListener('pointerout', (event) => {
        const item = event.target.closest('.generation-input-item[data-input-kind="text"]');
        if (item && !item.contains(event.relatedTarget)) this.hideInputTextPreview();
      });
      list.addEventListener('pointerdown', (event) => {
          const item = event.target.closest('.generation-input-item');
          this.hideInputTextPreview();
          if (!item || event.button !== 0 || event.target.closest('.generation-input-remove')) return;
          event.preventDefault();
          event.stopPropagation();
          const startX = event.clientX;
          const startY = event.clientY;
          const pointerId = event.pointerId;
          let sorting = false;
          let dropBefore;
          const move = (moveEvent) => {
            if (moveEvent.pointerId !== pointerId) return;
            if (!sorting && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < 4) return;
            moveEvent.preventDefault();
            moveEvent.stopPropagation();
            if (!sorting) {
              sorting = true;
              item.classList.add('is-dragging');
              list.classList.add('is-sorting');
            }
            const listRect = list.getBoundingClientRect();
            if (moveEvent.clientX < listRect.left + 24) list.scrollLeft -= 8;
            else if (moveEvent.clientX > listRect.right - 24) list.scrollLeft += 8;
            clearDropIndicator();
            const kind = item.dataset.inputKind;
            const siblings = [...list.querySelectorAll(`.generation-input-item[data-input-kind="${kind}"]:not(.is-dragging)`)];
            const target = siblings.find((sibling) => {
              const rect = sibling.getBoundingClientRect();
              return moveEvent.clientX < rect.left + rect.width / 2;
            });
            if (target) {
              target.classList.add('is-drop-before');
              dropBefore = target;
              return;
            }
            const last = siblings.at(-1);
            if (last) {
              last.classList.add('is-drop-after');
              dropBefore = last.nextSibling;
              return;
            }
            const boundary = kind === 'text'
              ? list.querySelector('.generation-input-item[data-input-kind="image"]')
              : [...list.querySelectorAll('.generation-input-item[data-input-kind="text"]')].at(-1);
            if (boundary) boundary.classList.add(kind === 'text' ? 'is-drop-before' : 'is-drop-after');
            dropBefore = kind === 'text' && boundary ? boundary : null;
          };
          const finish = (finishEvent) => {
            if (finishEvent.pointerId !== pointerId) return;
            document.removeEventListener('pointermove', move, true);
            document.removeEventListener('pointerup', finish, true);
            document.removeEventListener('pointercancel', finish, true);
            if (!sorting) return;
            const rect = list.getBoundingClientRect();
            const droppedInside = finishEvent.type === 'pointerup'
              && finishEvent.clientX >= rect.left && finishEvent.clientX <= rect.right
              && finishEvent.clientY >= rect.top && finishEvent.clientY <= rect.bottom;
            if (droppedInside && dropBefore !== undefined) {
              list.insertBefore(item, dropBefore);
              this.commitGenerationInputOrder(id, list);
            }
            clearDropIndicator();
            list.classList.remove('is-sorting');
            const node = this.nodes.get(id);
            if (node) this.refreshNode(node);
          };
          document.addEventListener('pointermove', move, true);
          document.addEventListener('pointerup', finish, true);
          document.addEventListener('pointercancel', finish, true);
      });
    };
    bindInputSorting(paramsPanel);
    bindInputSorting(generationPanel);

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

    container.querySelector('.canvas-text-llm-toggle')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleTextParams(id);
    });

    container.querySelectorAll('.generation-error-copy').forEach((button) => {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.copyGenerationError(button.dataset.errorText, button);
      });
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

    container.querySelector('.text-node-run-btn')?.addEventListener('mouseenter', (event) => {
      const button = event.currentTarget;
      if (!button.classList.contains('is-loading') || !button.hasAttribute('data-stop-ready') || !this.textGenerationControllers.has(id)) return;
      button.classList.add('is-stop');
      button.innerHTML = `<span>${this.inlineIcon('stop')}</span>`;
      button.setAttribute('aria-label', '停止');
    });

    container.querySelector('.text-node-run-btn')?.addEventListener('mouseleave', (event) => {
      const button = event.currentTarget;
      if (!button.classList.contains('is-loading') || !button.classList.contains('is-stop')) return;
      button.classList.remove('is-stop');
      button.innerHTML = '<span class="text-node-loading-icon" aria-hidden="true"></span>';
      button.setAttribute('aria-label', '取消');
    });

    container.querySelector('.text-node-run-btn')?.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.textGenerationControllers.has(id)) this.clearTextGeneration(id);
      else this.runTextGeneration(id);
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
      button.addEventListener('pointerdown', (event) => event.stopPropagation());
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

    resizeHandle?.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const node = this.nodes.get(id);
      if (node) this.fitPreviewSize(node);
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
      this.hideFloatingToolbar();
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
      this.updateFloatingToolbar();
    };

    resizeHandle?.addEventListener('pointerup', finishResize);
    resizeHandle?.addEventListener('pointercancel', finishResize);

    container.addEventListener('pointerdown', (e) => {
      if (this.state.isSpacePanning) return;
      if (e.button !== 0) return;
      if (e.target.closest('.generation-error-copy, .generation-error-text, .canvas-text-template, .canvas-text-llm-toggle, .text-node-params-panel, .generation-node-params-panel, .generation-run-btn, .generation-idle-image-remove, .generation-result-delete, .preview-columns-button, .preview-image-delete, .preview-image-tile')) {
        e.stopPropagation();
        return;
      }
      const generationResultTile = e.target.closest('.generation-result-tile.generation-tile-success[data-result-index]');
      if (generationResultTile) {
        const resultIndex = Number(generationResultTile.dataset.resultIndex);
        const node = this.nodes.get(id);
        if (node?.data?.results?.length > 1) {
          const selected = node.data.selectedResultIndex === resultIndex;
          node.data.selectedResultIndex = selected ? -1 : resultIndex;
          container.querySelectorAll('.generation-result-tile.is-selected').forEach((tile) => tile.classList.remove('is-selected'));
          generationResultTile.classList.toggle('is-selected', !selected);
          this.scheduleHistory();
        }
        const now = performance.now();
        const previous = this.lastGenerationResultPointerDown;
        const isDoubleClick = previous.id === id && previous.index === resultIndex && now - previous.time <= 360;
        this.lastGenerationResultPointerDown = { id, index: resultIndex, time: now };
        if (isDoubleClick) {
          this.lastGenerationResultPointerDown = { id: null, index: -1, time: 0 };
          e.preventDefault();
          e.stopPropagation();
          this.openGenerationResult(id, resultIndex, generationResultTile);
          return;
        }
      }
      const isTextEditorTarget = Boolean(e.target.closest('.canvas-text-editor'));
      if (isTextEditorTarget && !container.classList.contains('text-editing')) {
        const now = performance.now();
        const isDoubleClick = this.lastTextPointerDown.id === id && now - this.lastTextPointerDown.time <= 360;
        this.lastTextPointerDown = { id, time: now };
        if (isDoubleClick) {
          e.preventDefault();
          e.stopPropagation();
          this.startTextEditing(id, e);
          return;
        }
      }
      const isIdleShellTarget = Boolean(e.target.closest('.generation-idle-shell'));
      if (isIdleShellTarget && !e.target.closest('.generation-idle-image-remove')) {
        const now = performance.now();
        const isDoubleClick = this.lastTextPointerDown.id === id && now - this.lastTextPointerDown.time <= 360;
        this.lastTextPointerDown = { id, time: now };
        if (isDoubleClick) {
          e.preventDefault();
          e.stopPropagation();
          const idleNode = this.nodes.get(id);
          const idleData = idleNode ? this.ensureGenerationData(idleNode) : null;
          if (idleData?.image) {
            this.state.imageLightbox?.open({
              nodeId: id,
              imageId: 'idle',
              images: [{
                id: 'idle',
                url: idleData.image,
                width: Number(idleData.idleImageWidth) || 1,
                height: Number(idleData.idleImageHeight) || 1,
                elapsed: 0,
                meta: idleData.idleMeta || null,
              }],
              compare: false,
              trigger: e.currentTarget,
            });
          } else {
            setTimeout(() => idleFileInput?.click(), 0);
          }
          return;
        }
      }
      if (container.classList.contains('text-editing') && isTextEditorTarget) {
        e.stopPropagation();
        return;
      }
      e.target.closest('.generation-tile-success, .generation-idle-preview')?.classList.add('is-drag-source');
      e.preventDefault();
      e.stopPropagation();
      this.state.connectionManager?.clearSelection();

      if (e.shiftKey) {
        this.toggleNodeSelection(id);
      } else if (!this.selectedIds.has(id)) {
        this.selectNode(id);
      }

      let dragId = id;
      if (e.altKey) dragId = this.duplicateSelectedNodes().get(id) || id;
      const node = this.nodes.get(dragId);
      const point = this.clientToWorld(e.clientX, e.clientY);
      this.startDrag(dragId, node.x, node.y, point.x, point.y);
      node.container.classList.add('dragging');
      container.setPointerCapture?.(e.pointerId);
    });

    container.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      const point = this.clientToWorld(e.clientX, e.clientY);
      this.updateDrag(point.x, point.y);
    });

    const finish = (e) => {
      if (!this.dragging) return;
      const dragContainer = this.dragging.container;
      this.endDrag();
      dragContainer?.classList.remove('dragging');
      container.querySelectorAll('.is-drag-source').forEach((element) => element.classList.remove('is-drag-source'));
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
    return { x: node.x, y: node.y + node.h / 2 };
  }

  getOutputPoint(nodeId) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    return { x: node.x + node.w, y: node.y + node.h / 2 };
  }
}

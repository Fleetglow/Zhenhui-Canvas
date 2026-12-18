import { escapeHtml } from './utils.js';

const RATIOS = ['自动', '1:1', '2:3', '3:2', '4:3', '3:4', '16:9', '9:16', '21:9', '9:21', '3:1', '1:3'];

export function generationParamOption(key, value, label, selected) {
  return `<button class="generation-param-option${selected ? ' is-selected' : ''}" type="button" data-key="${key}" data-value="${escapeHtml(value)}" title="${escapeHtml(label)}" aria-pressed="${selected}">
    <span class="generation-option-label">${escapeHtml(label)}</span><span class="generation-option-dot${selected ? ' is-visible' : ''}"></span>
  </button>`;
}

function segment(data, key, title, options) {
  return `<div class="generation-menu-section">
    <span class="generation-menu-title">${title}</span>
    <div class="generation-menu-segment">${options.map(([value, label]) => generationParamOption(key, value, label, String(data[key]) === String(value))).join('')}</div>
  </div>`;
}

export function generationCountMenu(data, { background = true } = {}) {
  return (background ? segment(data, 'background', '透明背景', [['opaque', '默认'], ['transparent', '透明']]) : '')
    + segment(data, 'count', '生成数量', [1, 2, 4].map((value) => [value, value]));
}

export function generationResolutionMenu(data, customRatio = '', customSize = '') {
  const ratios = RATIOS.map((value) => {
    const [width, height] = value === '自动' ? [1, 1] : value.split(':').map(Number);
    const selected = data.ratio === value && !data.fitImage;
    return `<button class="generation-param-option generation-ratio-option${selected ? ' is-selected' : ''}" type="button" data-key="ratio" data-value="${value}" aria-pressed="${selected}">
      <span class="generation-ratio-icon" style="--ratio-value:${width}/${height}"><span class="generation-ratio-shape"></span></span>
      <span>${value}</span>
    </button>`;
  }).join('');
  const options = (values) => values.map((value) => [value, value]);
  return segment(data, 'quality', '质量', options(['自动', '低', '中', '高']))
    + segment(data, 'resolution', '清晰度', options(['1K', '2K', '4K']))
    + `<div class="generation-menu-section">
      <span class="generation-menu-title">比例</span>
      <div class="generation-ratio-grid">${ratios}</div>
      ${customRatio}
    </div>${customSize}`;
}

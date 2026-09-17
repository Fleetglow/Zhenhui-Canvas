// Node constants
export const NODE_W = 300;
export const NODE_H = 200;
export const GENERATION_MIN_LONG_SIDE = 200;
export const GENERATION_MIN_SHORT_SIDE = 160;
export const GENERATION_MULTI_COLUMNS = 2;
export const GENERATION_MULTI_GRID_HORIZONTAL_SPACE = 8;
export const PREVIEW_COLUMNS = 4;
export const PREVIEW_MIN_COLUMNS = 2;
export const PREVIEW_TILE_SIZE = 180;
export const PREVIEW_GAP = 8;
export const PREVIEW_PADDING = 12;
export const PREVIEW_SECTION_GAP = 12;
export const PREVIEW_HEADER_HEIGHT = 28;

export const IMAGE_GENERATION_TYPE = 'image-generation';

export function isGenerationNode(node) {
  return node?.type === IMAGE_GENERATION_TYPE;
}

export function isPreviewNode(node) {
  return node?.type === 'preview';
}

export function isTextNode(node) {
  return node?.type === 'text';
}

export const NODE_CONFIG = {
  text:      { w: NODE_W, h: NODE_H, label: '文本', icon: 'text' },
  [IMAGE_GENERATION_TYPE]: { w: NODE_W, h: NODE_H, label: '图片', icon: 'img2img' },
  preview:   { w: 512, h: 264, label: '预览', icon: 'preview' },
};

export const TEXT_DEFAULTS = {
  platformId: '',
  platform: '',
  model: '',
};

export const GENERATION_DEFAULTS = {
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

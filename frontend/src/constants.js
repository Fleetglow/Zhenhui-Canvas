// Node constants
export const NODE_W = 300;
export const NODE_H = 200;
export const GENERATION_MIN_LONG_SIDE = 200;
export const GENERATION_MIN_SHORT_SIDE = 160;
export const GENERATION_MULTI_COLUMNS = 2;
export const GENERATION_MULTI_GRID_HORIZONTAL_SPACE = 8;
export const PREVIEW_COLUMNS = 4;
export const GROUP_DEFAULT_COLUMNS = 2;
export const COLLECTION_COLORS = ['neutral', 'blue', 'green', 'yellow', 'red'];
export const PREVIEW_MIN_COLUMNS = 2;
export const PREVIEW_TILE_SIZE = 180;
export const PREVIEW_GAP = 8;
export const PREVIEW_PADDING = 12;
export const PREVIEW_SECTION_GAP = 12;
export const PREVIEW_HEADER_HEIGHT = 28;

// 参考图数量上限须与 backend/models/schemas.py 保持一致。
export const MAX_REFERENCE_IMAGES = 32;

export const IMAGE_GENERATION_TYPE = 'image-generation';
export const LAYER_SPLIT_TYPE = 'layer-split';
export const MAX_SPLIT_LAYERS = 8;

export function isGenerationNode(node) {
  return node?.type === IMAGE_GENERATION_TYPE;
}

export function isPreviewNode(node) {
  return node?.type === 'preview';
}

export function isTextNode(node) {
  return node?.type === 'text';
}

export const COLLECTION_TYPE = 'collection';
export const GROUP_TYPE = 'group';

export function isCollectionNode(node) {
  return node?.type === COLLECTION_TYPE;
}

export function isGroupNode(node) {
  return node?.type === GROUP_TYPE;
}

export function isFreeLayoutGroup(node) {
  return isGroupNode(node) && node.data?.layoutMode === 'free';
}

export function isAutoLayoutGroup(node) {
  return isGroupNode(node) && node.data?.layoutMode !== 'free';
}

export function isContainerNode(node) {
  return isCollectionNode(node) || isGroupNode(node);
}

export function memberIdsOf(data) {
  return Array.isArray(data?.memberIds) ? data.memberIds : [];
}

export function storedNodeType(type) {
  if (NODE_CONFIG[type]) return type;
  if (type === GROUP_TYPE) return GROUP_TYPE;
  return 'text';
}

export const NODE_CONFIG = {
  text:      { w: NODE_W, h: NODE_H, label: '文本', icon: 'text' },
  [IMAGE_GENERATION_TYPE]: { w: NODE_W, h: NODE_H, label: '图片', icon: 'img2img' },
  preview:   { w: 512, h: 264, label: '预览', icon: 'preview' },
  junction:  { w: 88, h: 48, label: '转接点', icon: 'split' },
  [LAYER_SPLIT_TYPE]: { w: 220, h: 136, label: '拆分图层', icon: 'layer-split' },
  [COLLECTION_TYPE]: { w: 148, h: 40, label: '收纳', icon: 'folder' },
  [GROUP_TYPE]: { w: 512, h: 264, label: '群组', icon: 'grid' },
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
  background: 'opaque',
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

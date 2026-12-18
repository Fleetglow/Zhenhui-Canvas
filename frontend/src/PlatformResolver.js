import { isGenerationNode } from './constants.js';

export function modelDisplayName(platform, model) {
  return (Object.hasOwn(platform?.modelNames || {}, model) && platform.modelNames[model]) || model;
}

export function generationDisplayNames(platforms, meta) {
  const modelId = meta.model || meta.request?.model || '';
  const platformId = meta.platformId || meta.request?.platformId;
  const platform = platforms.find((item) => item.id === (platformId || meta.platform))
    || (!platformId && platforms.find((item) => item.name === meta.platform));
  return {
    platform: platform?.name || meta.platform || platformId || '',
    model: modelDisplayName(platform, modelId),
    modelId,
  };
}

export class PlatformResolver {
  constructor(nodeManager) {
    this.nm = nodeManager;

  }

  platformById(id) {
    return this.nm.apiSettings.platforms.find((platform) => platform.id === id) || null;
  }

  platformModels(platformId, kind) {
    const platform = this.platformById(platformId);
    return platform ? platform[kind === 'text' ? 'textModels' : 'imageModels'] : [];
  }

  platformsForKind(kind) {
    return this.nm.apiSettings.platforms.filter((platform) => this.platformModels(platform.id, kind).length);
  }

  fallbackPlatform(kind) {
    const platforms = this.platformsForKind(kind);
    return platforms.find((platform) => platform.id === this.nm.apiSettings.activePlatformId)
      || platforms[0]
      || this.platformById(this.nm.apiSettings.activePlatformId)
      || this.nm.apiSettings.platforms[0]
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
    // 旧存档可能只保存了平台名称。仅在名称与型号能唯一确定平台时补齐编号。
    if (!data || this.nm.apiSettings.pending) return null;
    let platform = this.platformById(data.platformId);
    if (!data.platformId && data.platform && data.model) {
      const matches = this.platformsForKind(kind).filter((item) => item.name === data.platform
        && this.platformModels(item.id, kind).includes(data.model));
      if (matches.length === 1) platform = matches[0];
    }
    if (!platform) return null;
    data.platformId = platform.id;
    data.platform = platform.name;
    return platform;
  }

  reconcileNodePlatform(node) {
    if (node?.type === 'text') this.reconcilePlatformData(node.data, 'text');
    if (isGenerationNode(node)) this.reconcilePlatformData(node.data, 'image');
  }

  platformLabel(data) {
    const platform = this.platformById(data?.platformId);
    return platform?.name || '选择平台';
  }

  modelDisplayName(platformId, model) {
    return modelDisplayName(this.platformById(platformId), model);
  }

  modelLabel(data, kind) {
    const models = this.platformModels(data?.platformId, kind);
    return models.includes(data?.model) ? this.modelDisplayName(data.platformId, data.model) : '选择模型';
  }

  imageCapabilities(data) {
    return this.platformById(data?.platformId)?.imageCapabilities?.[data?.model] || {};
  }

  configError(data, kind) {
    if (this.nm.apiSettings.pending) return '正在读取模型配置，请稍后重试';
    const label = kind === 'image' ? '生图模型' : '文本模型';
    if (!this.platformsForKind(kind).length) return `请在设置的「供应商」中添加可用的${label}`;
    if (!data.platformId && !data.platform && !data.model) return '请选择平台和模型';
    if (!this.platformById(data.platformId)) return '平台配置已失效，请重新选择平台和模型';
    if (!this.platformModels(data.platformId, kind).includes(data.model)) return '模型配置已失效，请重新选择平台或模型';
    return '';
  }

  generationConfigError(data) {
    return this.configError(data, 'image');
  }

  textConfigError(data) {
    return this.configError(data, 'text');
  }
}

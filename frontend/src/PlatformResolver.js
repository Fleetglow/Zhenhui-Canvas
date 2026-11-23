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
    if (!data) return null;
    let platform = this.platformById(data.platformId);
    if (!platform && !data.platformId && data.platform) {
      platform = this.nm.apiSettings.platforms.find((item) => item.name === data.platform) || null;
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
}

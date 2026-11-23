export async function fetchApiSettings() {
  const response = await fetch('/api/settings');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Runtime consumers only need configured models and their display information.
export function apiSettingsSnapshot(settings, persistedIds) {
  const platforms = (settings.platforms || [])
    .filter(({ id }) => !persistedIds || persistedIds.has(id))
    .map(({ id, name, imageModels, textModels, modelSettings, baseURL, hasApiKey, imageCapabilities }) => {
      const configured = (model) => /^https?:\/\//.test(modelSettings?.[model]?.baseURL || baseURL || '') && (modelSettings?.[model]?.hasApiKey || hasApiKey);
      return {
        id,
        name,
        imageModels: (imageModels || []).filter(configured),
        textModels: (textModels || []).filter(configured),
        modelNames: Object.fromEntries(Object.entries(modelSettings || {}).map(([model, config]) => [model, config.name || model])),
        imageCapabilities: imageCapabilities || {},
      };
    }).filter((platform) => platform.imageModels.length || platform.textModels.length);
  const translation = settings.translationPlatform;
  return {
    activePlatformId: platforms.some((platform) => platform.id === settings.activePlatformId)
      ? settings.activePlatformId
      : platforms[0]?.id || '',
    platforms,
    translationConfigured: Boolean(translation?.textModels?.[0]?.trim() && (translation.modelSettings?.[translation.textModels[0]]?.hasApiKey || translation.hasApiKey) && /^https?:\/\//.test(translation.modelSettings?.[translation.textModels[0]]?.baseURL || translation.baseURL || '')),
  };
}

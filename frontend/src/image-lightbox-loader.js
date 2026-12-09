import { isVisibleImageTrigger } from './utils.js';

export function createImageLightboxLoader(options, onLoadError) {
  let lightbox;
  let loading;
  let requestId = 0;
  function open(optionsForOpen, isCurrent = () => true) {
    const request = ++requestId;
    const { trigger, resolveTrigger, ...openOptions } = optionsForOpen;
    const show = () => {
      if (request !== requestId || !isCurrent() || lightbox?.isOpen()) return;
      const opener = resolveTrigger ? resolveTrigger() : trigger;
      if ((trigger || resolveTrigger) && !isVisibleImageTrigger(opener)) return;
      lightbox.open({ ...openOptions, trigger: opener });
    };
    if (lightbox) return show();
    loading ??= import('./ImageLightbox.js').catch((error) => {
      loading = undefined;
      throw error;
    });
    return loading.then(({ ImageLightbox }) => {
      if (request !== requestId || !isCurrent()) return;
      lightbox ??= new ImageLightbox(options);
      show();
    }).catch((error) => {
      if (request === requestId && isCurrent()) onLoadError(error);
    });
  }
  return {
    open,
    cancelPending() { ++requestId; },
    close() {
      ++requestId;
      lightbox?.close();
    },
    destroy() {
      ++requestId;
      lightbox?.destroy();
      lightbox = undefined;
    },
    refreshGenerationNames() {
      lightbox?.refreshGenerationNames();
    },
    updateFavorite(id, favorite) {
      lightbox?.updateFavorite(id, favorite);
    },
  };
}

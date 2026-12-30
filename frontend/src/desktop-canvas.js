export function openCanvasUrl(url, openInBrowser = (target) => { location.href = target; }) {
  if (window.zhenhuiDesktop) return window.zhenhuiDesktop.openCanvas(url);
  return openInBrowser(url);
}

let updateListenerBound = false;
let updateState = null;
let updateModal = null;
let loadingModal = false;

export async function openDesktopUpdateModal(incoming) {
  const desktop = window.zhenhuiDesktop;
  if (!desktop) return;
  if (incoming) updateState = incoming;
  if (loadingModal) return;
  if (!updateModal) {
    loadingModal = true;
    try {
      const { createUpdateModal } = await import('./update-modal.js');
      updateModal = createUpdateModal(desktop);
    } catch (error) {
      console.error('升级弹窗加载失败', error);
      return;
    } finally {
      loadingModal = false;
    }
  }
  const latest = updateState || await desktop.getUpdateState?.().catch(() => null);
  if (latest) updateState = latest;
  updateModal.open(updateState);
}

export function initDesktopUpdateListener() {
  const desktop = window.zhenhuiDesktop;
  if (updateListenerBound || !desktop?.onOpenUpdate) return;
  updateListenerBound = true;

  desktop.onUpdateState?.((next) => {
    if (!next) return;
    updateState = next;
    updateModal?.setState(next);
  });

  desktop.onOpenUpdate((incoming) => {
    void openDesktopUpdateModal(incoming);
  });
}

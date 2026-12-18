export function createSettingsPanelLoader({ onLoadError, ...options }) {
  let panel;
  let loading = false;
  return {
    get isOpen() { return Boolean(panel?.root.classList.contains('is-open')); },
    async open(trigger) {
      if (panel) {
        if (!panel.root.classList.contains('is-open')) panel.open(trigger);
        return;
      }
      if (loading) return;
      loading = true;
      trigger?.setAttribute('aria-busy', 'true');
      try {
        const { SettingsPanel } = await import('./SettingsPanel.js');
        if (trigger && (!trigger.isConnected || trigger.closest('[inert]'))) return;
        panel = new SettingsPanel(options);
        panel.open(trigger);
      } catch (error) {
        console.error('设置加载失败', error);
        onLoadError?.('设置加载失败，请稍后重试');
      } finally {
        loading = false;
        trigger?.removeAttribute('aria-busy');
      }
    },
    refreshGeneral() {
      if (panel?.page === 'general' && panel.root.classList.contains('is-open')) {
        panel.render({ preserveScroll: true });
      }
    },
  };
}

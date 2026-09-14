export function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getConfirmationAnchor(trigger, width = 280, estimatedHeight = 156) {
  const rect = trigger.getBoundingClientRect();
  const margin = 8;
  const left = Math.min(window.innerWidth - width - margin, Math.max(margin, rect.right - width));
  const placement = rect.bottom + margin + estimatedHeight > window.innerHeight && rect.top > estimatedHeight
    ? 'above'
    : 'below';
  return {
    left,
    top: placement === 'above' ? rect.top - margin : rect.bottom + margin,
    placement,
  };
}

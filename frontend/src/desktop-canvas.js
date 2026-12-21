export function openCanvasUrl(url, openInBrowser = (target) => { location.href = target; }) {
  if (window.zhenhuiDesktop) return window.zhenhuiDesktop.openCanvas(url);
  return openInBrowser(url);
}

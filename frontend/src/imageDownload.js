// 只读取文件头判定格式；下载仍使用原始 Blob，不转码。
export async function imageDownloadExtension(blob, url) {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  if (header.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'webp';
  if (header.startsWith('BM')) return 'bmp';
  if (header.slice(4, 8) === 'ftyp' && ['avif', 'avis'].includes(header.slice(8, 12))) return 'avif';

  const mime = blob.type.split(';')[0].trim().toLowerCase();
  const mimeMatch = mime.match(/^image\/(png|jpeg|jpg|gif|webp|bmp|avif|svg\+xml)$/);
  if (mimeMatch) return mimeMatch[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg');

  const urlMatch = String(url || '').split(/[?#]/)[0].match(/\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i);
  return urlMatch ? urlMatch[1].toLowerCase().replace('jpeg', 'jpg') : '';
}

export async function downloadDesktopImages(items, getFileStem, signal) {
  if (!items.length) return false;
  const desktop = window.zhenhuiDesktop;
  const batchId = await desktop.beginImageDownload();
  if (batchId === null) return false;
  let saved = 0;
  try {
    for (const [index, item] of items.entries()) {
      signal?.throwIfAborted();
      try {
        const timeout = AbortSignal.timeout(30000);
        const response = await fetch(item.url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        const extension = await imageDownloadExtension(blob, item.url);
        const name = `${getFileStem(item, index)}${extension ? `.${extension}` : ''}`;
        const bytes = await blob.arrayBuffer();
        signal?.throwIfAborted();
        await desktop.saveDownloadedImage(batchId, name, bytes);
        saved++;
      } catch (error) {
        signal?.throwIfAborted();
        console.warn('保存图片失败', error);
      }
    }
  } finally {
    await desktop.endImageDownload(batchId);
  }
  const failed = items.length - saved;
  if (failed === 0) return true;
  if (saved === 0) throw new Error('图片下载失败，请检查网络和保存文件夹后重试');
  throw new Error(`已保存 ${saved} 张图片，${failed} 张下载失败`);
}

export async function downloadImage(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('图片下载失败，请重试');
  const blob = await response.blob();
  const format = await imageDownloadExtension(blob, url);
  signal?.throwIfAborted();
  const link = document.createElement('a');
  const objectUrl = URL.createObjectURL(blob);
  try {
    link.href = objectUrl;
    link.download = `image-${Date.now()}${format ? `.${format}` : ''}`;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

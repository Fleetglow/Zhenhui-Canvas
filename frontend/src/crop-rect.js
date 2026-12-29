export function resizeCropRect(start, handle, dx, dy, constrain, { shift = false, alt = false } = {}) {
  if (handle === 'move') return constrain({ ...start, x: start.x + dx, y: start.y + dy });
  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;
  if (handle.includes('w')) { left += dx; if (alt) right -= dx; }
  if (handle.includes('e')) { right += dx; if (alt) left -= dx; }
  if (handle.includes('n')) { top += dy; if (alt) bottom -= dy; }
  if (handle.includes('s')) { bottom += dy; if (alt) top -= dy; }
  if (shift) {
    const ratio = start.width / start.height;
    const corner = handle.length === 2;
    let width = Math.max(20, Math.abs(right - left));
    let height = Math.max(20, Math.abs(bottom - top));
    if (corner) {
      if (width / height > ratio) height = width / ratio;
      else width = height * ratio;
    } else if (handle === 'e' || handle === 'w') height = width / ratio;
    else width = height * ratio;
    if (handle.includes('w')) left = right - width; else right = left + width;
    if (handle.includes('n')) top = bottom - height; else bottom = top + height;
  }
  if (alt) {
    const centerX = start.x + start.width / 2;
    const centerY = start.y + start.height / 2;
    const width = Math.abs(right - left);
    const height = Math.abs(bottom - top);
    left = centerX - width / 2;
    right = centerX + width / 2;
    top = centerY - height / 2;
    bottom = centerY + height / 2;
  }
  return constrain({ x: Math.min(left, right), y: Math.min(top, bottom), width: Math.abs(right - left), height: Math.abs(bottom - top) });
}

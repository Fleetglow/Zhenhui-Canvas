export function mountInspirationImageView(stage, readout, { frame, canPan } = {}) {
  const controller = new AbortController();
  const { signal } = controller;
  let image;
  let scale = 1;
  let fitted = true;
  let x = 0;
  let y = 0;
  let drag;

  function ready() { return Boolean(image?.naturalWidth); }

  function render() {
    readout.disabled = !ready();
    readout.textContent = ready() ? `${Math.round(scale * 100)}%` : '—';
    stage.classList.toggle('has-image', ready());
    if (!ready()) return;
    const offset = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
    if (frame) {
      // 框选控件与预览共用位置，但保留自身的像素尺寸。
      frame.style.width = `${image.naturalWidth * scale}px`;
      frame.style.height = `${image.naturalHeight * scale}px`;
      frame.style.transform = offset;
    } else {
      image.style.transform = `${offset} scale(${scale})`;
    }
  }

  function fit() {
    if (!ready()) return;
    fitted = true;
    const padding = getComputedStyle(stage);
    const width = Math.max(1, stage.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight));
    scale = Math.min(width / image.naturalWidth, stage.clientHeight / image.naturalHeight);
    x = y = 0;
    render();
  }

  function setImage(next) {
    if (drag) endPan(drag);
    image = next;
    fitted = true;
    render();
    if (!image) return;
    image.addEventListener('load', () => { if (image === next) fit(); }, { signal });
    if (ready()) fit();
  }

  const stacked = matchMedia('(max-width: 720px)');
  stage.addEventListener('wheel', (event) => {
    if (!ready() || !event.deltaY || (stacked.matches && !event.ctrlKey)) return;
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const cursorX = event.clientX - rect.left - rect.width / 2;
    const cursorY = event.clientY - rect.top - rect.height / 2;
    const next = Math.min(8, Math.max(0.1, scale * (event.deltaY > 0 ? 0.9 : 1.1)));
    x = cursorX + (x - cursorX) * next / scale;
    y = cursorY + (y - cursorY) * next / scale;
    scale = next;
    fitted = false;
    render();
  }, { passive: false, signal });

  stage.addEventListener('pointerdown', (event) => {
    if (!ready() || event.button !== 0 || drag || (canPan && !canPan(event))) return;
    stage.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY, x, y };
    stage.classList.add('is-panning');
    event.preventDefault();
  }, { signal });

  stage.addEventListener('pointermove', (event) => {
    if (drag?.pointerId !== event.pointerId) return;
    x = drag.x + event.clientX - drag.clientX;
    y = drag.y + event.clientY - drag.clientY;
    fitted = false;
    render();
  }, { signal });

  function endPan({ pointerId }) {
    if (drag?.pointerId !== pointerId) return;
    drag = null;
    stage.classList.remove('is-panning');
    if (stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId);
  }

  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(name, endPan, { signal });
  const resize = new ResizeObserver(() => { if (fitted) fit(); });
  resize.observe(stage);

  return {
    setImage,
    toggleZoom() {
      if (!ready()) return;
      if (!fitted) { fit(); return; }
      fitted = false;
      scale = 1;
      x = y = 0;
      render();
    },
    destroy() {
      controller.abort();
      resize.disconnect();
    },
  };
}

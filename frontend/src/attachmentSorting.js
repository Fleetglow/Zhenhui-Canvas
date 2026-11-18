export function bindAttachmentSorting(list, selector, onReorder, signal) {
  let cancel = () => {};
  list.addEventListener('dragstart', (event) => event.preventDefault(), { signal });
  list.addEventListener('pointerdown', (event) => {
    const item = event.target.closest(selector);
    if (!item || item.parentElement !== list || event.button !== 0 || event.target.closest('button')) return;
    cancel();
    event.preventDefault();
    event.stopPropagation();
    const items = [...list.children];
    const startX = event.clientX;
    const startY = event.clientY;
    const startScrollLeft = list.scrollLeft;
    const startRect = item.getBoundingClientRect();
    const pointerId = event.pointerId;
    let sorting = false;
    let committed = false;
    const clearIndicator = () => items.forEach((chip) => chip.classList.remove('is-drop-before', 'is-drop-after'));
    const cleanup = () => {
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', finish, true);
      document.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', cleanup);
      signal?.removeEventListener('abort', cleanup);
      clearIndicator();
      item.classList.remove('is-dragging');
      item.style.transform = '';
      list.classList.remove('is-sorting');
      if (!committed && items.every((chip) => chip.parentElement === list)) {
        items.forEach((chip) => list.appendChild(chip));
      }
      cancel = () => {};
    };
    const move = (next) => {
      if (next.pointerId !== pointerId) return;
      if (!item.isConnected) { cleanup(); return; }
      if (!sorting && Math.hypot(next.clientX - startX, next.clientY - startY) < 4) return;
      next.preventDefault();
      next.stopPropagation();
      sorting = true;
      item.classList.add('is-dragging');
      list.classList.add('is-sorting');
      const rect = list.getBoundingClientRect();
      if (next.clientX < rect.left + 24) list.scrollLeft -= 8;
      else if (next.clientX > rect.right - 24) list.scrollLeft += 8;
      item.style.transform = '';
      const slot = item.getBoundingClientRect();
      const inSlot = next.clientX >= slot.left && next.clientX <= slot.right
        && next.clientY >= slot.top && next.clientY <= slot.bottom;
      const remaining = [...list.children].filter((chip) => chip !== item);
      if (!inSlot) {
        const before = remaining.find((chip) => {
          const bounds = chip.getBoundingClientRect();
          return next.clientY < bounds.top || (next.clientY <= bounds.bottom && next.clientX < bounds.left + bounds.width / 2);
        });
        list.insertBefore(item, before || null);
      }
      const position = item.getBoundingClientRect();
      item.style.transform = `translate(${startRect.left + next.clientX - startX + list.scrollLeft - startScrollLeft - position.left}px, ${startRect.top + next.clientY - startY - position.top}px)`;
      clearIndicator();
      if (remaining.length) item.classList.add('is-drop-before');
    };
    const finish = (next) => {
      if (next.pointerId !== pointerId) return;
      const rect = list.getBoundingClientRect();
      const accepted = sorting && next.type === 'pointerup' && item.isConnected
        && next.clientX >= rect.left && next.clientX <= rect.right && next.clientY >= rect.top && next.clientY <= rect.bottom;
      const order = [...list.children].map((chip) => items.indexOf(chip));
      committed = accepted;
      cleanup();
      if (accepted && order.some((index, position) => index !== position)) onReorder(order);
    };
    cancel = cleanup;
    document.addEventListener('pointermove', move, { capture: true, passive: false });
    document.addEventListener('pointerup', finish, true);
    document.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', cleanup);
    signal?.addEventListener('abort', cleanup, { once: true });
  }, { signal });
  return () => cancel();
}

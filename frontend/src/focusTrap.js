// [7.6 / WCAG 2.4.3 A] 模态焦点陷阱 + 背景 inert
//
// 背景：本仓有 6+ 个模态都声明了 `aria-modal="true"`，但**全仓零 Tab 拦截、零 inert** ——
// 这是**虚假声明**：键盘 Tab 能走到模态背后的页面内容上，读屏也能继续读到背景。
// 对键盘/读屏用户来说，模态并没有真正"模态化"。
//
// 做法（两层，互补）：
//   1. **背景 inert**：沿「body → 模态容器」路径，把路径上每一层的**兄弟节点**设为
//      `inert`。这样背景对指针、键盘、读屏同时失效，且不要求模态必须挂在 body 下。
//   2. **Tab 循环兜底**：`inert` 在较旧环境不可用时，靠 keydown 捕获把 Tab 圈在容器内。
//
// 不负责 Escape 出口 —— 各模态都已有自己的 Escape 逻辑，本工具只管"圈焦点"。
//
// 用法：
//   open()  { this.focusTrap = trapFocus(this.root); }
//   close() { this.focusTrap?.release(); this.focusTrap = null; }

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const isVisible = (element) => element.getClientRects().length > 0;

const focusableIn = (container) =>
  Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isVisible);

const NOOP_TRAP = { release() {} };

/**
 * 把键盘焦点圈在 `container` 内，并让其余页面内容 inert。
 * @param {HTMLElement} container 模态根元素
 * @param {{restoreFocus?: boolean}} [options]
 *   restoreFocus=false 用于「模态自己已负责归还焦点」的场景，避免两处争抢。
 * @returns {{release: () => void}} 关闭模态时必须调用 release()
 */
export function trapFocus(container, options = {}) {
  if (!container) return NOOP_TRAP;
  const { restoreFocus = true } = options;

  const previouslyFocused = document.activeElement;

  // 0) 防御：本容器（或其祖先）可能已被**上一个**模态的陷阱设成 inert
  //    （两个模态根同时挂在 body 下时会发生）—— 先解除，否则新模态自己也点不动。
  for (let el = container; el && el !== document.body; el = el.parentElement) {
    el.removeAttribute('inert');
  }

  // 1) 背景 inert：路径上每层的兄弟节点
  const inerted = [];
  let node = container;
  while (node && node !== document.body && node.parentElement) {
    for (const sibling of Array.from(node.parentElement.children)) {
      if (sibling === node || sibling.hasAttribute('inert')) continue;
      sibling.setAttribute('inert', '');
      inerted.push(sibling);
    }
    node = node.parentElement;
  }

  // 2) Tab 循环兜底
  const onKeydown = (event) => {
    // 模板库叠在全屏参数面板上时，下层陷阱不能抢走上层的 Tab。
    if (event.key !== 'Tab' || container.closest('[inert]')) return;
    const focusables = focusableIn(container);
    if (!focusables.length) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    const outside = !container.contains(active);
    if (event.shiftKey) {
      if (outside || active === first) {
        event.preventDefault();
        last.focus();
      }
    } else if (outside || active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', onKeydown, true);

  // 3) 初始焦点：焦点若还在容器外，移到容器内第一个可聚焦元素；
  //    容器内无任何可聚焦元素时，把容器本身设为可聚焦（临时 tabindex=-1）。
  let addedTabindex = false;
  if (!container.contains(document.activeElement)) {
    const firstFocusable = focusableIn(container)[0];
    if (firstFocusable) {
      firstFocusable.focus();
    } else {
      if (!container.hasAttribute('tabindex')) {
        container.setAttribute('tabindex', '-1');
        addedTabindex = true;
      }
      container.focus?.();
    }
  }

  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      document.removeEventListener('keydown', onKeydown, true);
      for (const element of inerted) element.removeAttribute('inert');
      if (addedTabindex) container.removeAttribute('tabindex');
      // 焦点归还给打开模态前的元素（元素可能已从 DOM 移除，故用可选链）。
      // restoreFocus=false 时跳过 —— 由模态自身的 returnFocus 逻辑负责。
      if (restoreFocus) previouslyFocused?.focus?.();
    },
  };
}

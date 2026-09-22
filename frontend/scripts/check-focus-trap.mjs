// [7.6 / WCAG 2.4.3 A] 模态焦点陷阱的行为门禁。
//
// 为什么需要它：focusTrap 接在 4 个模态（GenerationLog / ImageLightbox /
// PromptTemplateLibrary / SettingsPanel）的 open/close 上，一旦 inert 泄漏或
// Tab 循环失效，键盘/读屏用户会被困住或跑到模态背后 —— 而这类回归**静态正则抓不到**，
// 必须把逻辑真正跑起来。本脚本用最小 DOM 桩（vitest 刻意不引 jsdom）执行真实模块。
//
// 覆盖：① 背景 inert 只作用于容器路径之外；② 初始焦点移入容器；
//      ③ Tab / Shift+Tab 在容器内循环；④ release 恢复 inert 与监听器；
//      ⑤ 容器自身曾被上层陷阱设为 inert 时能解除（多模态叠加）；⑥ release 幂等。
import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// 最小 DOM 桩
// ---------------------------------------------------------------------------
const makeElement = (tag = 'div', options = {}) => {
  const element = {
    tagName: String(tag).toUpperCase(),
    children: [],
    parentElement: null,
    attributes: new Map(),
    focusable: options.focusable === true,
    visible: options.visible !== false,
    focusCount: 0,
    listeners: [],
    getClientRects() {
      return element.visible ? [{}] : [];
    },
    setAttribute(name, value) {
      element.attributes.set(name, String(value));
    },
    getAttribute(name) {
      return element.attributes.has(name) ? element.attributes.get(name) : null;
    },
    hasAttribute(name) {
      return element.attributes.has(name);
    },
    removeAttribute(name) {
      element.attributes.delete(name);
    },
    appendChild(child) {
      child.parentElement = element;
      element.children.push(child);
      return child;
    },
    contains(node) {
      if (node === element) return true;
      return element.children.some((child) => child.contains(node));
    },
    focus() {
      element.focusCount += 1;
      documentStub.activeElement = element;
    },
    // 桩不做真正的选择器匹配：把「可聚焦」建模成元素属性，
    // 返回所有可聚焦后代（含自身子树）。这足以驱动陷阱的 Tab 循环逻辑。
    querySelectorAll() {
      const found = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.focusable && child.visible) found.push(child);
          walk(child);
        }
      };
      walk(element);
      return found;
    },
    addEventListener(type, handler) {
      element.listeners.push({ type, handler });
    },
  };
  return element;
};

const documentStub = {
  body: makeElement('body'),
  activeElement: null,
  listeners: [],
  addEventListener(type, handler) {
    documentStub.listeners.push({ type, handler });
  },
  removeEventListener(type, handler) {
    const index = documentStub.listeners.findIndex((e) => e.type === type && e.handler === handler);
    if (index >= 0) documentStub.listeners.splice(index, 1);
  },
};

globalThis.document = documentStub;

const { trapFocus } = await import('../src/focusTrap.js');

const resetDocument = () => {
  documentStub.body = makeElement('body');
  documentStub.activeElement = null;
  documentStub.listeners = [];
};

const fireTab = (shiftKey) => {
  const event = {
    key: 'Tab',
    shiftKey,
    defaultPrevented: false,
    preventDefault() { event.defaultPrevented = true; },
  };
  for (const { type, handler } of [...documentStub.listeners]) {
    if (type === 'keydown') handler(event);
  }
  return event;
};

// ---------------------------------------------------------------------------
// ① 背景 inert：只作用于容器路径之外
// ---------------------------------------------------------------------------
{
  resetDocument();
  const outsideA = makeElement('div');
  const outsideB = makeElement('div');
  const container = makeElement('section');
  documentStub.body.appendChild(outsideA);
  documentStub.body.appendChild(container);
  documentStub.body.appendChild(outsideB);

  const trap = trapFocus(container);

  assert.equal(outsideA.hasAttribute('inert'), true, '容器外的兄弟节点应被设为 inert');
  assert.equal(outsideB.hasAttribute('inert'), true, '容器外的兄弟节点应被设为 inert');
  assert.equal(container.hasAttribute('inert'), false, '模态容器自身不能被 inert');

  trap.release();
  assert.equal(outsideA.hasAttribute('inert'), false, 'release 后应恢复背景');
  assert.equal(outsideB.hasAttribute('inert'), false, 'release 后应恢复背景');
}

// ---------------------------------------------------------------------------
// ② 初始焦点移入容器
// ---------------------------------------------------------------------------
{
  resetDocument();
  const container = makeElement('section');
  documentStub.body.appendChild(container);
  const button = makeElement('button', { focusable: true });
  container.appendChild(button);
  documentStub.activeElement = makeElement('div'); // 焦点在容器外

  const trap = trapFocus(container);

  assert.equal(button.focusCount, 1, '焦点在容器外时，应移入容器内第一个可聚焦元素');
  trap.release();
}

// ---------------------------------------------------------------------------
// ③ Tab / Shift+Tab 在容器内循环
// ---------------------------------------------------------------------------
{
  resetDocument();
  const container = makeElement('section');
  documentStub.body.appendChild(container);
  const first = makeElement('button', { focusable: true });
  const middle = makeElement('input', { focusable: true });
  const last = makeElement('button', { focusable: true });
  container.appendChild(first);
  container.appendChild(middle);
  container.appendChild(last);

  const trap = trapFocus(container);

  documentStub.activeElement = last;
  const forward = fireTab(false);
  assert.equal(forward.defaultPrevented, true, 'Tab 到末尾应被拦截');
  assert.equal(documentStub.activeElement, first, 'Tab 到末尾应回绕到第一个');

  documentStub.activeElement = first;
  const backward = fireTab(true);
  assert.equal(backward.defaultPrevented, true, 'Shift+Tab 到开头应被拦截');
  assert.equal(documentStub.activeElement, last, 'Shift+Tab 到开头应回绕到最后一个');

  documentStub.activeElement = middle;
  const middleForward = fireTab(false);
  assert.equal(middleForward.defaultPrevented, false, '中间元素不应拦截 Tab');

  trap.release();
}

// ---------------------------------------------------------------------------
// ④ release 移除 keydown 监听器
// ---------------------------------------------------------------------------
{
  resetDocument();
  const container = makeElement('section');
  documentStub.body.appendChild(container);
  container.appendChild(makeElement('button', { focusable: true }));

  const before = documentStub.listeners.length;
  const trap = trapFocus(container);
  assert.ok(documentStub.listeners.length > before, 'trap 期间应注册 keydown 监听器');

  trap.release();
  assert.equal(documentStub.listeners.length, before, 'release 后应移除 keydown 监听器');
}

// ---------------------------------------------------------------------------
// ⑤ 多模态叠加：容器自身曾被上一个陷阱设为 inert 时应能解除
// ---------------------------------------------------------------------------
{
  resetDocument();
  const firstModal = makeElement('section');
  const secondModal = makeElement('section');
  documentStub.body.appendChild(firstModal);
  documentStub.body.appendChild(secondModal);
  secondModal.appendChild(makeElement('button', { focusable: true }));

  const firstTrap = trapFocus(firstModal);
  assert.equal(secondModal.hasAttribute('inert'), true, '第一个模态应把第二个模态设为 inert');

  // 第二个模态在上层打开 —— 必须解除自身 inert，否则自己也点不动
  const secondTrap = trapFocus(secondModal);
  assert.equal(secondModal.hasAttribute('inert'), false, '新模态必须解除自身的 inert');

  secondTrap.release();
  firstTrap.release();
}

// ---------------------------------------------------------------------------
// ⑥ release 幂等
// ---------------------------------------------------------------------------
{
  resetDocument();
  const outside = makeElement('div');
  const container = makeElement('section');
  documentStub.body.appendChild(outside);
  documentStub.body.appendChild(container);

  const trap = trapFocus(container);
  trap.release();
  const listenersAfterFirst = documentStub.listeners.length;
  trap.release(); // 再调一次不应报错、不应重复移除
  assert.equal(documentStub.listeners.length, listenersAfterFirst, 'release 应幂等');
}

// ---------------------------------------------------------------------------
// ⑦ 空容器：无任何可聚焦元素时不抛错
// ---------------------------------------------------------------------------
{
  resetDocument();
  const container = makeElement('section');
  documentStub.body.appendChild(container);

  const trap = trapFocus(container);
  assert.equal(container.getAttribute('tabindex'), '-1', '无可聚焦元素时应给容器加 tabindex=-1');
  trap.release();
  assert.equal(container.hasAttribute('tabindex'), false, 'release 应移除临时 tabindex');
}

// ---------------------------------------------------------------------------
// ⑧ container 为 null 时返回空实现
// ---------------------------------------------------------------------------
{
  resetDocument();
  const trap = trapFocus(null);
  assert.equal(typeof trap.release, 'function');
  trap.release(); // 不应抛错
}

console.log('focus trap: background inert + tab cycling + release are wired');

// 项目重命名编辑态生命周期的**行为**门禁。
//
// 为什么需要它：`startEditProjectName` 的监听器泄漏（M-21 / L1）只在"走无 await 分支
// 时 finishEdit 同步跑完、而 addEventListener 还被 setTimeout 包着"这一时序下出现 ——
// 静态正则抓不到，必须把这段实现真正跑起来。本脚本沿用 check-project-save.mjs /
// check-canvas-history.mjs 的手法：取 main.js 源码片段在 VM 里求值，注入可控的
// document / AbortController / renameProject。
//
// 覆盖点：
//   ① Escape（同步分支）结束后，document 上的 pointerdown 监听器必须已被移除
//      —— 修复前它会在 100ms 后由定时器补注册，永久残留并在捕获阶段吞掉所有 pointerdown；
//   ② Enter 且名称变更（异步分支）结束后同样必须移除；
//   ③ 编辑**进行中**时 pointerdown 仍会 stopPropagation（不能修成"永不拦截"）；
//   ④ isFinishing 守卫：重复 finish 不重复调用 renameProject；
//   ⑤ 输入框的选区/焦点被正确初始化。
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const start = source.indexOf('function startEditProjectName() {');
const end = source.indexOf('\nfunction bindEvents() {', start);
assert.ok(start >= 0 && end > start, 'startEditProjectName was not found in main.js');
const implementation = source.slice(start, end);

// ---------------------------------------------------------------------------
// 最小 DOM 桩：只实现被测代码真正用到的成员。
// 关键点是 addEventListener 要**支持 { signal }** —— 修复正是靠 AbortController
// 统一生命周期，桩若不实现 signal 就测不出真伪。
// ---------------------------------------------------------------------------
const makeElement = (tag) => {
  const el = {
    tagName: String(tag).toUpperCase(),
    className: '',
    textContent: '',
    value: '',
    type: '',
    parent: null,
    focused: false,
    selection: null,
    replacedWith: null,
    listeners: new Map(),
    focus() {
      el.focused = true;
    },
    setSelectionRange(from, to) {
      el.selection = [from, to];
    },
    replaceWith(next) {
      if (el.parent) {
        const index = el.parent.children.indexOf(el);
        if (index >= 0) el.parent.children[index] = next;
      }
      next.parent = el.parent;
      el.parent = null;
      el.replacedWith = next;
    },
    addEventListener(type, handler, options = {}) {
      if (!el.listeners.has(type)) el.listeners.set(type, []);
      const entry = { handler, options };
      el.listeners.get(type).push(entry);
      const { signal } = options || {};
      if (signal) {
        signal.addEventListener('abort', () => {
          const list = el.listeners.get(type) || [];
          const index = list.indexOf(entry);
          if (index >= 0) list.splice(index, 1);
        });
      }
    },
    removeEventListener() {
      // 修复后不再使用 removeEventListener；保留空实现以便断言"确实没走这条路"
      el.removedListenerCount = (el.removedListenerCount || 0) + 1;
    },
    fire(type, event = {}) {
      const list = [...(el.listeners.get(type) || [])];
      const evt = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const { handler } of list) handler(evt);
      return evt;
    },
    listenerCount(type) {
      return (el.listeners.get(type) || []).length;
    },
  };
  el.children = [];
  return el;
};

const setup = () => {
  const display = makeElement('span');
  display.className = 'project-name-display';
  display.textContent = '原项目名';

  const documentListeners = [];
  const documentStub = {
    querySelector(selector) {
      return selector === '.project-name-display' ? display : null;
    },
    createElement(tag) {
      return makeElement(tag);
    },
    addEventListener(type, handler, options = {}) {
      const entry = { type, handler, options };
      documentListeners.push(entry);
      const { signal } = options || {};
      if (signal) {
        signal.addEventListener('abort', () => {
          const index = documentListeners.indexOf(entry);
          if (index >= 0) documentListeners.splice(index, 1);
        });
      }
    },
    removeEventListener(type, handler) {
      const index = documentListeners.findIndex((e) => e.type === type && e.handler === handler);
      if (index >= 0) documentListeners.splice(index, 1);
    },
  };

  const renameCalls = [];
  const renameProject = async (name) => {
    renameCalls.push(name);
    return true;
  };

  const sandbox = {
    document: documentStub,
    AbortController, // 用真实的 AbortController，不造假
    renameProject,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${implementation}\nstartEditProjectName();`, sandbox);

  const input = display.replacedWith;
  return { display, input, documentListeners, renameCalls };
};

const pointerDownOn = (target) => {
  let stopped = false;
  return {
    event: {
      target,
      stopPropagation() {
        stopped = true;
      },
    },
    wasStopped: () => stopped,
  };
};

const outsideTarget = { closest: () => null };
const insideTarget = { closest: (sel) => (sel === '.project-name-input' ? {} : null) };

// ---------------------------------------------------------------------------
// ① 初始化
// ---------------------------------------------------------------------------
{
  const { display, input, documentListeners } = setup();
  assert.ok(input, '输入框应当替换掉原显示元素');
  assert.equal(input.tagName, 'INPUT');
  assert.equal(input.className, 'project-name-input');
  assert.equal(input.value, '原项目名', '输入框应预填当前项目名');
  assert.equal(input.focused, true, '输入框应自动获得焦点');
  assert.deepEqual(input.selection, [4, 4], '光标应置于文本末尾（"原项目名" 4 个字符）');
  assert.equal(
    documentListeners.filter((e) => e.type === 'pointerdown').length,
    1,
    '编辑开始时应注册恰好一个 document pointerdown 监听器',
  );
  assert.equal(input.listenerCount('keydown'), 1, '输入框应注册 keydown 监听器');
  assert.equal(display.replacedWith, input);
}

// ---------------------------------------------------------------------------
// ② Escape（同步分支）—— 核心回归断言
// ---------------------------------------------------------------------------
{
  const { input, documentListeners, renameCalls } = setup();

  input.fire('keydown', { key: 'Escape' });

  assert.equal(renameCalls.length, 0, 'Escape 不应调用 renameProject');
  assert.ok(input.replacedWith, 'Escape 后应恢复为显示元素');
  assert.equal(input.replacedWith.textContent, '原项目名', 'Escape 应还原为原名');
  assert.equal(
    documentListeners.filter((e) => e.type === 'pointerdown').length,
    0,
    '❌ Escape 结束后仍残留 document pointerdown 监听器 —— 这正是 M-21 的泄漏形态：'
      + '残留的监听器会在捕获阶段无条件 stopPropagation，吞掉画布的所有 pointerdown',
  );

  // 泄漏的后果验证：残留监听器会把外部点击的 stopPropagation 打上
  const probe = pointerDownOn(outsideTarget);
  for (const { handler } of documentListeners.filter((e) => e.type === 'pointerdown')) {
    handler(probe.event);
  }
  assert.equal(probe.wasStopped(), false, '编辑结束后，外部 pointerdown 不应再被拦截');
}

// ---------------------------------------------------------------------------
// ③ Enter + 名称变更（异步分支）
// ---------------------------------------------------------------------------
await (async () => {
  const { input, documentListeners, renameCalls } = setup();
  input.value = '新项目名';

  input.fire('keydown', { key: 'Enter' });
  // finishEdit 是 async：等微任务队列清空，让 await renameProject 后的分支跑完
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(renameCalls, ['新项目名'], 'Enter 应带着新名字调用一次 renameProject');
  assert.equal(
    documentListeners.filter((e) => e.type === 'pointerdown').length,
    0,
    'Enter 提交后同样必须移除 document pointerdown 监听器',
  );
  assert.equal(input.replacedWith.textContent, '新项目名', '成功时应显示新名字');
})();

// ---------------------------------------------------------------------------
// ④ Enter 但名称未变（另一个同步分支）
// ---------------------------------------------------------------------------
{
  const { input, documentListeners, renameCalls } = setup();
  input.fire('keydown', { key: 'Enter' });

  assert.equal(renameCalls.length, 0, '名称未变时不应调用 renameProject');
  assert.equal(
    documentListeners.filter((e) => e.type === 'pointerdown').length,
    0,
    '名称未变的分支结束后也必须移除监听器',
  );
}

// ---------------------------------------------------------------------------
// ⑤ 编辑**进行中**：外部 pointerdown 仍应被拦截（防止修成"永不拦截"）
// ---------------------------------------------------------------------------
{
  const { input, documentListeners, renameCalls } = setup();

  const outside = pointerDownOn(outsideTarget);
  for (const { handler } of documentListeners.filter((e) => e.type === 'pointerdown')) {
    handler(outside.event);
  }
  assert.equal(outside.wasStopped(), true, '编辑进行中时外部点击应被 stopPropagation');
  // 值未变（仍等于原名）→ 走 else 分支，不应调用 renameProject，但应收起编辑态
  assert.deepEqual(renameCalls, [], '值未变时外部点击不应调用 renameProject');
  assert.ok(input.replacedWith, '外部点击应收起编辑态并还原为显示元素');
  assert.equal(
    documentListeners.filter((e) => e.type === 'pointerdown').length,
    0,
    '外部点击收起编辑态后必须移除监听器',
  );
}

// ---------------------------------------------------------------------------
// ⑥ 编辑**进行中**：点击输入框内部不应触发提交
// ---------------------------------------------------------------------------
{
  const { documentListeners, renameCalls } = setup();

  const inside = pointerDownOn(insideTarget);
  for (const { handler } of documentListeners.filter((e) => e.type === 'pointerdown')) {
    handler(inside.event);
  }
  assert.equal(inside.wasStopped(), false, '点击输入框内部不应被拦截');
  assert.equal(renameCalls.length, 0, '点击输入框内部不应提交');
}

// ---------------------------------------------------------------------------
// ⑦ isFinishing 守卫：重复 finish 不重复提交
// ---------------------------------------------------------------------------
{
  const { input, renameCalls } = setup();
  input.value = '只提交一次';

  input.fire('keydown', { key: 'Enter' });
  input.fire('keydown', { key: 'Enter' });
  input.fire('keydown', { key: 'Escape' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.deepEqual(renameCalls, ['只提交一次'], 'isFinishing 守卫应阻止重复提交');
}

console.log('project rename edit lifecycle is wired (listener cleanup on all finish paths)');

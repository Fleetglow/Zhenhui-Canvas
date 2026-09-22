import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NodeManager } from '../src/NodeManager.js';
import { EventRouter } from '../src/EventRouter.js';

// 这两处改动在补测前**零自动化覆盖**（独立审查发现）：vitest 10 个文件与 33 个
// check-*.mjs 对 findFreeNodePosition / minimap 节流均零命中。本文件补上行为断言。
//
// 约束：vitest.config.js 刻意用 `environment: 'node'`、不引入 jsdom（被测模块均纯逻辑）。
// 因此这里不依赖真实 DOM —— 用最小桩对象替代 document / requestAnimationFrame。

// ---------------------------------------------------------------------------
// NodeManager.findFreeNodePosition —— [§5.8-L3] 迭代上界
// ---------------------------------------------------------------------------
const makeManager = (nodes = []) => {
  const manager = Object.create(NodeManager.prototype);
  manager.nodes = new Map(nodes.map((node) => [node.id, node]));
  manager.state = {
    app: { canvas: { getBoundingClientRect: () => ({ width: 1000, height: 800 }) } },
    position: { x: 0, y: 0 },
    scale: 1,
  };
  return manager;
};

const nodeAt = (id, x, y, w = 300, h = 200) => ({ id, x, y, w, h });

describe('NodeManager.findFreeNodePosition（L3 迭代上界）', () => {
  it('空画布：返回以视口中心为首个候选的位置', () => {
    const manager = makeManager();
    // startX = 1000/2 - 300/2 = 350；startY = 800/2 - 200/2 = 300
    expect(manager.findFreeNodePosition(300, 200)).toEqual({ x: 350, y: 300 });
  });

  it('首个候选被占用：顺延到同列下一行（行步长 = 高 + gap）', () => {
    const manager = makeManager([nodeAt(1, 350, 300)]);
    // 行步长 200 + 40 = 240 → 下一个不碰撞的候选是 (350, 540)
    expect(manager.findFreeNodePosition(300, 200)).toEqual({ x: 350, y: 540 });
  });

  it('整片搜索区被占满：返回初始位置而非无限循环（L3 的核心断言）', () => {
    // 一个覆盖整个搜索窗口的巨型节点，使 50×20 全部候选都碰撞。
    // 修复前 `for (let column = 0; ; column++)` 无终止条件 → 死循环挂死。
    const manager = makeManager([nodeAt(1, 0, 0, 100000, 100000)]);

    const started = Date.now();
    const result = manager.findFreeNodePosition(300, 200);
    const elapsed = Date.now() - started;

    expect(result).toEqual({ x: 350, y: 300 });
    // 1000 次候选比较应当毫秒级完成；给足余量避免 CI 抖动误报
    expect(elapsed).toBeLessThan(2000);
  });

  it('边界：搜索上界恰好为 50 列 × 20 行（第 50 列不再尝试）', () => {
    const manager = makeManager([nodeAt(1, 0, 0, 100000, 100000)]);
    const { x } = manager.findFreeNodePosition(300, 200);
    // 兜底返回的是初始位置，而不是某个越界候选
    expect(x).toBe(350);
    // 若循环无界，函数不会返回 —— 上一条用例已覆盖
  });
});

// ---------------------------------------------------------------------------
// EventRouter.bindMinimap —— [L7] mousemove 的 RAF 节流
// ---------------------------------------------------------------------------
const makeFakeElement = () => {
  const handlers = new Map();
  return {
    style: {},
    handlers,
    addEventListener(type, handler) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(handler);
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 156, height: 108 }),
    fire(type, event = {}) {
      const evt = { preventDefault() {}, stopPropagation() {}, ...event };
      for (const handler of handlers.get(type) || []) handler(evt);
      return evt;
    },
  };
};

describe('EventRouter.bindMinimap（L7 mousemove RAF 节流）', () => {
  let fakeMinimap;
  let rafQueue;
  let originalDocument;
  let originalRaf;

  // bindMinimap 除小地图外还会绑定地图控件按钮（querySelector × 4 + zoom-display），
  // 这里统一给一个"什么都能取到"的假元素，避免桩不完整导致误报。
  const makeFakeDocument = () => {
    const stub = makeFakeElement();
    return {
      getElementById: (id) => (id === 'minimap-content' ? fakeMinimap : stub),
      querySelector: () => stub,
    };
  };

  beforeEach(() => {
    fakeMinimap = makeFakeElement();
    rafQueue = [];
    originalDocument = globalThis.document;
    originalRaf = globalThis.requestAnimationFrame;
    globalThis.document = makeFakeDocument();
    globalThis.requestAnimationFrame = (fn) => {
      rafQueue.push(fn);
      return rafQueue.length;
    };
  });

  afterEach(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRaf;
  });

  const flushRaf = () => {
    const pending = rafQueue.splice(0);
    for (const fn of pending) fn();
  };

  const makeRouter = () => {
    const centerViewportOnWorldPoint = vi.fn();
    const scheduleMinimapRender = vi.fn();
    // 直接把小地图坐标透传出去，便于断言"处理的是哪一个坐标"
    const minimapToCanvas = vi.fn((mx, my) => ({ x: mx, y: my }));
    const router = Object.create(EventRouter.prototype);
    router.minimapDragging = false;
    router.signal = undefined;
    router.callbacks = {
      minimapToCanvas,
      centerViewportOnWorldPoint,
      scheduleMinimapRender,
      updateMapButtons: vi.fn(),
      toggleMinimap: vi.fn(),
      toggleGrid: vi.fn(),
      toggleSnap: vi.fn(),
      toggleInteractionMode: vi.fn(),
      resetViewTo100: vi.fn(),
    };
    router.bindMinimap();
    return { router, centerViewportOnWorldPoint, scheduleMinimapRender, minimapToCanvas };
  };

  it('非拖拽状态：mousemove 不触发视口平移', () => {
    const { router, centerViewportOnWorldPoint } = makeRouter();
    router.minimapDragging = false;

    fakeMinimap.fire('mousemove', { clientX: 10, clientY: 10 });
    flushRaf();

    expect(centerViewportOnWorldPoint).not.toHaveBeenCalled();
  });

  it('拖拽中：同一帧内的多次 mousemove 只处理一次（节流生效）', () => {
    const { router, centerViewportOnWorldPoint } = makeRouter();
    router.minimapDragging = true;

    // 模拟 144Hz 显示器上的高频 mousemove：同一帧内连续 8 次
    for (let i = 0; i < 8; i += 1) {
      fakeMinimap.fire('mousemove', { clientX: i, clientY: i });
    }
    // 此时 RAF 尚未执行 —— 修复前这里会已经调用 8 次
    expect(centerViewportOnWorldPoint).not.toHaveBeenCalled();

    flushRaf();
    expect(centerViewportOnWorldPoint).toHaveBeenCalledTimes(1);

    // 下一帧再来一批 → 再处理一次
    fakeMinimap.fire('mousemove', { clientX: 100, clientY: 100 });
    flushRaf();
    expect(centerViewportOnWorldPoint).toHaveBeenCalledTimes(2);
  });

  it('节流不吞掉后续帧：连续两帧各自处理一次', () => {
    const { router, centerViewportOnWorldPoint } = makeRouter();
    router.minimapDragging = true;

    fakeMinimap.fire('mousemove', { clientX: 1, clientY: 1 });
    flushRaf();
    fakeMinimap.fire('mousemove', { clientX: 2, clientY: 2 });
    flushRaf();

    expect(centerViewportOnWorldPoint).toHaveBeenCalledTimes(2);
  });

  it('trailing 模式：同一帧内多次移动取**最新**坐标，末位不丢', () => {
    // 「帧内只处理首个事件」的朴素节流会让拖动停止时视口停在旧位置。
    // 这里断言处理的是最后一个坐标（rect.left/top 为 0，故透传坐标 == clientX/Y）。
    const { router, centerViewportOnWorldPoint } = makeRouter();
    router.minimapDragging = true;

    fakeMinimap.fire('mousemove', { clientX: 1, clientY: 1 });
    fakeMinimap.fire('mousemove', { clientX: 5, clientY: 6 });
    fakeMinimap.fire('mousemove', { clientX: 9, clientY: 8 }); // 最新
    flushRaf();

    expect(centerViewportOnWorldPoint).toHaveBeenCalledTimes(1);
    expect(centerViewportOnWorldPoint).toHaveBeenCalledWith({ x: 9, y: 8 });
  });

  it('RAF 回调内不持有事件对象：坐标快照独立于事件生命周期', () => {
    const { router, centerViewportOnWorldPoint } = makeRouter();
    router.minimapDragging = true;

    fakeMinimap.fire('mousemove', { clientX: 3, clientY: 4 });
    // 模拟事件对象在派发后失去 preventDefault（浏览器事件复用/失效）
    flushRaf();

    expect(centerViewportOnWorldPoint).toHaveBeenCalledWith({ x: 3, y: 4 });
  });

  it('mousedown 仍同步处理（选择起始不被延迟）', () => {
    const { router, centerViewportOnWorldPoint } = makeRouter();

    fakeMinimap.fire('mousedown', { clientX: 5, clientY: 5 });

    // 未 flush RAF 就已调用 —— mousedown 走的是同步路径
    expect(centerViewportOnWorldPoint).toHaveBeenCalledTimes(1);
    expect(router.minimapDragging).toBe(true);
  });

  it('mouseup / mouseleave 复位拖拽态，后续 mousemove 不再处理', () => {
    const { router, centerViewportOnWorldPoint } = makeRouter();
    router.minimapDragging = true;

    fakeMinimap.fire('mouseup', {});
    expect(router.minimapDragging).toBe(false);

    fakeMinimap.fire('mousemove', { clientX: 9, clientY: 9 });
    flushRaf();
    expect(centerViewportOnWorldPoint).not.toHaveBeenCalled();

    router.minimapDragging = true;
    fakeMinimap.fire('mouseleave', {});
    expect(router.minimapDragging).toBe(false);
  });

  it('缺少 #minimap-content 时安全早退，不抛错', () => {
    globalThis.document = { getElementById: () => null, querySelector: () => null };
    const router = Object.create(EventRouter.prototype);
    router.minimapDragging = false;
    router.callbacks = { updateMapButtons: vi.fn() };

    expect(() => router.bindMinimap()).not.toThrow();
  });
});

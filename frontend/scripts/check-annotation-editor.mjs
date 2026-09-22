// 标注编辑器的行为门禁：预览清屏范围、全局监听解绑、离屏遮罩回收。
//
// 为什么单独一个脚本：E3（rectangle/ellipse 拖动残影）是 7 份审查报告**全部漏报**的
// 可见功能回归 —— R-20 把预览清屏从「整图」收敛到「笔画包围盒」时，strokeBounds 优先走
// points 分支，而 handlePointerDown 给**所有**工具都写 `points: [起点]`，只有 brush/eraser
// 会在 pointermove 里继续 push。于是矩形拖到 300×200 时脏区只有 8×8，上一帧轮廓清不掉。
// 没有断言守着，同类「性能优化」很容易再次把残影带回来。
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'ImageAnnotationEditor.js'), 'utf8');

// 取出一个方法体放进对象字面量求值（strokeBounds 不依赖 this）。
// 用 runInThisContext（同 realm）：跨 context 求值出来的对象原型不同，
// assert 的 deepStrictEqual 会因原型不等而误报。
// 仓库源码是 CRLF，两种换行都要认，否则切片会静默取到空串。
function extractMethod(signature) {
  const start = source.indexOf(`  ${signature} {`);
  assert.ok(start >= 0, `未找到 ${signature}`);
  const ends = [source.indexOf('\n  }\n', start), source.indexOf('\n  }\r\n', start)].filter((index) => index > start);
  assert.ok(ends.length, `未找到 ${signature} 的结束位置`);
  const text = source.slice(start, Math.min(...ends) + 5).trim();
  return vm.runInThisContext(`({ ${text} })`)[signature.slice(0, signature.indexOf('('))];
}

const strokeBounds = extractMethod('strokeBounds(operation)');

// 脏区必须覆盖完整图形（pad = size/2 + 2），而不是只有起点附近。
// 用例的几何全部来自 handlePointerDown 的真实产物：所有工具都带 points: [起点]。
const rectangle = { type: 'rectangle', start: { x: 10, y: 10 }, end: { x: 308, y: 208 }, points: [{ x: 10, y: 10 }], size: 4 };
const rectBounds = strokeBounds(rectangle);
assert.deepEqual(rectBounds, { x: 6, y: 6, w: 306, h: 206 }, `矩形脏区必须覆盖图形本身，实际 ${JSON.stringify(rectBounds)}`);

// 反向拖动（end 在 start 左上）同样要取并集，不能假设 end > start
assert.deepEqual(
  strokeBounds({ type: 'ellipse', start: { x: 100, y: 100 }, end: { x: 20, y: 40 }, points: [{ x: 100, y: 100 }], size: 6 }),
  { x: 15, y: 35, w: 90, h: 70 },
);

// 直线同样只写 points: [起点]
assert.deepEqual(
  strokeBounds({ type: 'line', start: { x: 5, y: 5 }, end: { x: 205, y: 5 }, points: [{ x: 5, y: 5 }], size: 2 }),
  { x: 2, y: 2, w: 206, h: 6 },
);

// 画笔行为不变：points 已含全部采样点，start/end 与其首尾重合
assert.deepEqual(
  strokeBounds({ type: 'brush', points: [{ x: 0, y: 0 }, { x: 50, y: 80 }, { x: 90, y: 20 }], size: 10 }),
  { x: -7, y: -7, w: 104, h: 94 },
);

// 算不出包围盒时返回 null：renderPreview 会退化为整屏清，不会留残影
assert.equal(strokeBounds({ type: 'number', size: 4 }), null, '无几何信息时必须返回 null 交给整屏清兜底');
// 脏点（NaN）不得污染包围盒
assert.deepEqual(
  strokeBounds({ start: { x: NaN, y: 1 }, end: { x: 4, y: 6 }, size: 0 }),
  { x: 2, y: 4, w: 4, h: 4 },
  'NaN 坐标必须整点忽略，不能让脏区退化成 NaN',
);

// 兜底必须是「算不出就整屏清」，而不是「算不出就不清」
assert.match(
  source,
  /const dirty = this\.previewDirtyRect\s*\r?\n?\s*\|\| \{ x: 0, y: 0, w: this\.previewCanvas\.width, h: this\.previewCanvas\.height \};/,
  'renderPreview 必须在没有脏区记录时整屏清，否则 drawAction 抛错会留下残影',
);

// 全局监听（window/document）必须在 close 时解绑并作废 controller
assert.match(source, /this\.listeners\.abort\(\);\s*\r?\n\s*this\.listeners = null;/, 'close() 必须 abort 并置空 controller');
assert.match(source, /this\.listeners\?\.abort\(\);\s*\r?\n\s*const sequence = \+\+this\.openSequence;/, 'open() 必须无条件兜底 abort（close 在 saving 期间会早退）');
assert.match(
  source,
  /if \(this\.maskCanvas\) \{\s*\r?\n\s*this\.maskCanvas\.width = 0;/,
  'close() 必须把 mask canvas 置 0 以释放 backing store',
);

console.log('annotation editor preview/listener lifecycle checks passed');

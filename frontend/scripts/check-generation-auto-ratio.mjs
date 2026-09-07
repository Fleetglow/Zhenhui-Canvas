import assert from 'node:assert/strict';
import { alignGenerationDimension, calculateGenerationDimensions, normalizeRatio, resolveAutomaticRatio } from '../src/generationRatioResolver.js';

const images = [
  { index: 1, width: 1600, height: 900 },
  { index: 2, width: 1200, height: 1600 },
  { index: 3, width: 1000, height: 1000 },
];

assert.deepEqual(resolveAutomaticRatio('先做 16:9，最后改成 5:4', images), { width: 5, height: 4 });
assert.deepEqual(resolveAutomaticRatio('输出尺寸比例 1000:1001', images), { width: 1, height: 1 });
assert.deepEqual(resolveAutomaticRatio('生成一张方形图片', images), { width: 1, height: 1 });
assert.deepEqual(resolveAutomaticRatio('严格保留20:7超宽横幅比例', images), { width: 20, height: 7 });
assert.deepEqual(resolveAutomaticRatio('请按照图2的比例修改内容', images), { width: 3, height: 4 });
assert.deepEqual(resolveAutomaticRatio('参考图2配色，以图1为内容与构图基准', images), { width: 16, height: 9 });
assert.deepEqual(resolveAutomaticRatio('按图2构图，参考图1配色', images), { width: 3, height: 4 });
assert.deepEqual(resolveAutomaticRatio('请修改第二张参考图的背景', images), { width: 3, height: 4 });
assert.deepEqual(resolveAutomaticRatio('修改图2的背景，参考图1的配色', images), { width: 3, height: 4 });
assert.deepEqual(resolveAutomaticRatio('参考图2的风格生成新图', images), { width: 16, height: 9 });
assert.deepEqual(resolveAutomaticRatio('修改图4', images), { width: 16, height: 9 });
assert.deepEqual(resolveAutomaticRatio('', images), { width: 16, height: 9 });
assert.equal(resolveAutomaticRatio('', []), null);
assert.deepEqual(calculateGenerationDimensions(5, 4, 3840, 8294400, true), { width: 3200, height: 2560 });
assert.deepEqual(normalizeRatio(1440, 560), { width: 18, height: 7 });
assert.deepEqual(normalizeRatio(1008, 1344), { width: 3, height: 4 });
assert.equal(alignGenerationDimension(1001), 1008);
assert.equal(alignGenerationDimension(1000), 1008);
assert.equal(alignGenerationDimension(7), 16);

console.log('automatic generation ratio rules are resolved');

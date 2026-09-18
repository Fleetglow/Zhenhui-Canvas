import { describe, it, expect } from 'vitest';
import {
  normalizeRatio,
  alignGenerationDimension,
  calculateGenerationDimensions,
  resolveAutomaticRatio,
} from '../src/generationRatioResolver.js';

// 纯计算模块：零 import、零 DOM 依赖。断言基于实际实现（含取整/化简/近似规则）。

describe('normalizeRatio', () => {
  it('对可整除的常见分辨率化简为最简整数比', () => {
    expect(normalizeRatio(1920, 1080)).toEqual({ width: 16, height: 9 });
    expect(normalizeRatio(3840, 2160)).toEqual({ width: 16, height: 9 }); // 先约分到 16:9
    expect(normalizeRatio(100, 100)).toEqual({ width: 1, height: 1 });
    expect(normalizeRatio(7, 3)).toEqual({ width: 7, height: 3 });
  });

  it('0、负数、NaN 等非法输入回退为 1', () => {
    expect(normalizeRatio(0, 0)).toEqual({ width: 1, height: 1 });
    expect(normalizeRatio(-5, 10)).toEqual({ width: 1, height: 10 });
    expect(normalizeRatio(NaN, NaN)).toEqual({ width: 1, height: 1 });
    expect(normalizeRatio(undefined, undefined)).toEqual({ width: 1, height: 1 });
  });

  it('接受数字字符串', () => {
    expect(normalizeRatio('1920', '1080')).toEqual({ width: 16, height: 9 });
  });

  it('对不可整除的大数在 1..21 内取最接近的比例', () => {
    expect(normalizeRatio(1000, 999)).toEqual({ width: 1, height: 1 });
    expect(normalizeRatio(22, 21)).toEqual({ width: 21, height: 20 });
    expect(normalizeRatio(100, 3)).toEqual({ width: 21, height: 1 });
  });

  it('结果宽高始终在 1..21 之间（不变式）', () => {
    for (const [w, h] of [[999, 2], [37, 41], [1000, 3], [9999, 7], [1024, 1024]]) {
      const r = normalizeRatio(w, h);
      expect(r.width).toBeGreaterThanOrEqual(1);
      expect(r.height).toBeGreaterThanOrEqual(1);
      expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(21);
      expect(Number.isInteger(r.width)).toBe(true);
      expect(Number.isInteger(r.height)).toBe(true);
    }
  });
});

describe('alignGenerationDimension', () => {
  it('向下取整到 16 的倍数（四舍五入），下限 16', () => {
    expect(alignGenerationDimension(16)).toBe(16);
    expect(alignGenerationDimension(17)).toBe(16);
    expect(alignGenerationDimension(24)).toBe(32); // round(1.5)=2
    expect(alignGenerationDimension(33)).toBe(32);
    expect(alignGenerationDimension(48)).toBe(48);
  });

  it('非法/过小输入回退到 16', () => {
    expect(alignGenerationDimension(1)).toBe(16);
    expect(alignGenerationDimension(8)).toBe(16); // round(0.5)=1 -> 16
    expect(alignGenerationDimension(0)).toBe(16);
    expect(alignGenerationDimension(NaN)).toBe(16);
    expect(alignGenerationDimension(-5)).toBe(16);
  });
});

describe('calculateGenerationDimensions', () => {
  it('受长边约束：等比例放大到长边', () => {
    expect(calculateGenerationDimensions(16, 9, 1024, 1e12, true)).toEqual({ width: 1024, height: 576 });
  });

  it('受像素上限约束：长边被压缩以满足总像素', () => {
    // 16:9 上限 3840x2160=8294400，长边约束更宽松（10000），故以像素上限为准
    expect(calculateGenerationDimensions(16, 9, 10000, 8294400, true)).toEqual({ width: 3840, height: 2160 });
  });

  it('alignTo16=false 时不强制 16 对齐', () => {
    expect(calculateGenerationDimensions(16, 9, 1000, 1e9, false)).toEqual({ width: 992, height: 558 });
  });

  it('1:1 比在 alignTo16 下按 16 步长对齐', () => {
    expect(calculateGenerationDimensions(1, 1, 500, 1e12, true)).toEqual({ width: 496, height: 496 });
  });

  it('长边过小时仍保证不小于步长（最小一档）', () => {
    // 16:9 的步长为 16，缩放下限即 step
    expect(calculateGenerationDimensions(16, 9, 1, 1e12, true)).toEqual({ width: 256, height: 144 });
  });

  it('3:2 比按步长 32 对齐', () => {
    expect(calculateGenerationDimensions(3, 2, 900, 1e12, true)).toEqual({ width: 864, height: 576 });
  });

  it('输出与输入比例同向（宽高均为正且比例一致）', () => {
    const { width, height } = calculateGenerationDimensions(16, 9, 4096, 1e12, true);
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    expect(width / height).toBeCloseTo(16 / 9, 5);
  });
});

describe('resolveAutomaticRatio', () => {
  it('优先取提示词中最后出现的显式比例', () => {
    expect(resolveAutomaticRatio('16:9')).toEqual({ width: 16, height: 9 });
    expect(resolveAutomaticRatio('画个16:9再21:9')).toEqual({ width: 7, height: 3 }); // 21:9 -> 7:3
    expect(resolveAutomaticRatio('比例 4x3')).toEqual({ width: 4, height: 3 });
  });

  it('「方形/正方形」识别为 1:1', () => {
    expect(resolveAutomaticRatio('方形')).toEqual({ width: 1, height: 1 });
    expect(resolveAutomaticRatio('做成正方形')).toEqual({ width: 1, height: 1 });
  });

  it('按引用序号选择图片（阿拉伯数字）', () => {
    const images = [
      { index: 1, width: 100, height: 100 },
      { index: 2, width: 1920, height: 1080 },
    ];
    expect(resolveAutomaticRatio('图2 比例', images)).toEqual({ width: 16, height: 9 });
  });

  it('支持中文数字引用序号', () => {
    const images = [
      { index: 1, width: 4, height: 3 },
      { index: 3, width: 16, height: 9 },
    ];
    expect(resolveAutomaticRatio('参考图三的比例', images)).toEqual({ width: 16, height: 9 });
  });

  it('未指定序号时回落到首张有效图片', () => {
    expect(resolveAutomaticRatio('画一张图', [{ width: 800, height: 600 }])).toEqual({ width: 4, height: 3 });
  });

  it('过滤宽高为 0 的图片；无有效图片且无显式比例则返回 null', () => {
    expect(resolveAutomaticRatio('画一张图', [{ width: 0, height: 0 }])).toBeNull();
    expect(resolveAutomaticRatio('画一张图', [])).toBeNull();
  });

  it('显式比例优先于图片比例', () => {
    const images = [{ width: 1920, height: 1080 }];
    expect(resolveAutomaticRatio('请用 1:1 方形构图', images)).toEqual({ width: 1, height: 1 });
  });
});

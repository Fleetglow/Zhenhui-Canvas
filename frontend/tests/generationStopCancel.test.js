// [§3.2 增量复核] GenerationController.stopGeneration 的「取消失败不再静默」。
//
// 为什么必须真跑 fetch stub 而不是读源码：这条修复的全部价值在**两条失败路径**上
//  ① HTTP 非 404 失败（如 500）→ 必须 warn
//  ② 网络抛错（fetch reject）→ 必须 warn
// 只看源码很容易漏掉「`response.ok` 在 mock 里是 undefined」「404 分支写反」这类问题。
// 同时锁定一个更重要的不变量：**取消请求成败都不得中断本地状态清理**
// （节点必须回到 idle，否则用户会卡在「生成中」）。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GenerationController } from '../src/GenerationController.js';

const NODE_ID = 'n1';
const JOB_ID = 'job-1';

function makeController(fetchImpl) {
  const node = { id: NODE_ID, type: 'image-generation' };
  const data = {
    generationJobId: JOB_ID,
    results: [{ status: 'success' }, { status: 'failed' }],
    status: 'generating',
    generationStartedAt: 123,
    generationRequest: { prompt: 'x' },
    generationSnapshot: {},
  };
  // Object.create 绕过 constructor（其依赖 DOM / PixiJS），只测 stopGeneration 的行为。
  const controller = Object.create(GenerationController.prototype);
  controller.nodeManager = {
    nodes: new Map([[NODE_ID, node]]),
    ensureGenerationData: () => data,
    applyGenerationRatio: () => {},
    refreshGenerationNode: () => {},
    scheduleHistory: () => {},
  };
  controller.state = { saveProject: () => {} };
  controller.timers = new Map();
  controller.tickerRunning = false;
  globalThis.fetch = fetchImpl;
  return { controller, data };
}

describe('[§3.2] stopGeneration 取消失败不再静默', () => {
  let warnSpy;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    globalThis.fetch = originalFetch;
  });

  it('① HTTP 非 404 失败（500）→ warn 一条，且指出后端任务可能仍在跑', async () => {
    const { controller } = makeController(async () => ({ ok: false, status: 500 }));

    const result = await controller.stopGeneration(NODE_ID);

    expect(result).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [message] = warnSpy.mock.calls[0];
    expect(message).toContain('停止生成失败');
    expect(message).toContain('500');
    expect(message).toContain('额度');
  });

  it('② 网络抛错 → warn 一条（证明异常没被本地 catch 静默吃掉）', async () => {
    const { controller } = makeController(async () => {
      throw new TypeError('Failed to fetch');
    });

    const result = await controller.stopGeneration(NODE_ID);

    expect(result).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toContain('停止生成请求失败');
  });

  it('③ HTTP 404 → 不 warn（任务已自然结束/被清理，属正常）', async () => {
    const { controller } = makeController(async () => ({ ok: false, status: 404 }));

    await controller.stopGeneration(NODE_ID);

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('④ 成功 200 → 不 warn', async () => {
    const { controller } = makeController(async () => ({ ok: true, status: 200 }));

    await controller.stopGeneration(NODE_ID);

    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('⑤ 不变量：无论取消请求成败，本地状态都必须归零（catch 不得中断清理）', async () => {
    const cases = [
      ['成功', async () => ({ ok: true, status: 200 })],
      ['HTTP 500', async () => ({ ok: false, status: 500 })],
      ['网络抛错', async () => { throw new TypeError('Failed to fetch'); }],
    ];
    for (const [label, fetchImpl] of cases) {
      const { controller, data } = makeController(fetchImpl);
      const result = await controller.stopGeneration(NODE_ID);
      expect(result, label).toBe(true);
      expect(data.generationJobId, label).toBe('');
      expect(data.generationStartedAt, label).toBe(0);
      expect(data.generationRequest, label).toBeNull();
      expect(data.generationSnapshot, label).toBeNull();
      expect(data.status, label).toBe('success'); // 仍保留那一条成功结果
      expect(data.results, label).toEqual([{ status: 'success' }]);
    }
  });

  it('⑥ 请求形状：DELETE + 正确 URL（与 check-agent.mjs 的文本契约同源）', async () => {
    let seen = null;
    const { controller } = makeController(async (url, options) => {
      seen = { url, options };
      return { ok: true, status: 200 };
    });

    await controller.stopGeneration(NODE_ID);

    expect(seen.url).toBe(`/api/generate/image/jobs/${JOB_ID}`);
    expect(seen.options.method).toBe('DELETE');
  });

  it('⑦ 无 jobId 时根本不发请求', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('不应被调用');
    });
    const { controller, data } = makeController(fetchImpl);
    data.generationJobId = '';

    const result = await controller.stopGeneration(NODE_ID);

    expect(result).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

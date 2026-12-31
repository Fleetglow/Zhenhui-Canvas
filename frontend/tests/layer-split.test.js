import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LayerSplitController,
  expandBounds,
  layerGenerationPrompt,
  parseLayerPlan,
} from '../src/LayerSplitController.js';

test('parseLayerPlan 自动模式解析像素坐标与 0-1 归一化坐标并裁剪越界值', () => {
  const raw = JSON.stringify({
    layers: [
      {
        id: 1,
        name: '顶部标题',
        description: '白色手写大标题',
        kind: 'foreground',
        background: 'transparent',
        bounds: { x: 0.1, y: 0.05, width: 0.8, height: 0.2 },
      },
      {
        id: 2,
        name: '人物主体',
        description: '居中人物',
        kind: 'foreground',
        background: 'transparent',
        bounds: { x: -20, y: 300, width: 1200, height: 900 },
      },
      {
        id: 3,
        name: '底图背景',
        description: '晴空与草地',
        kind: 'background',
        background: 'opaque',
      },
    ],
  });

  const plan = parseLayerPlan(raw, { manual: false, count: 0, regions: [], width: 1000, height: 1000 });
  assert.equal(plan.length, 3);
  assert.deepEqual(plan[0].bounds, { x: 100, y: 50, width: 800, height: 200 });
  assert.deepEqual(plan[1].bounds, { x: 0, y: 300, width: 1000, height: 700 });
  assert.deepEqual(plan[2].bounds, { x: 0, y: 0, width: 1000, height: 1000 });
  assert.equal(plan[0].checked, true);
  assert.equal(plan[0].visible, true);
});

test('parseLayerPlan 手动模式保留用户框选区域坐标', () => {
  const raw = JSON.stringify({
    layers: [
      { id: 1, name: '区域文字', description: '标题文字', kind: 'foreground', background: 'transparent' },
    ],
  });
  const regions = [{ id: 1, x: 120, y: 80, width: 320, height: 90 }];
  const plan = parseLayerPlan(raw, { manual: true, count: 0, regions, width: 1000, height: 1000 });
  assert.deepEqual(plan[0].bounds, { x: 120, y: 80, width: 320, height: 90 });
});

test('expandBounds 在红框四周扩展安全边距且不超出画幅', () => {
  assert.deepEqual(expandBounds({ x: 100, y: 100, width: 200, height: 100 }, 1000, 800), {
    x: 84,
    y: 92,
    width: 232,
    height: 116,
  });
  assert.deepEqual(expandBounds({ x: 2, y: 4, width: 998, height: 796 }, 1000, 800), {
    x: 0,
    y: 0,
    width: 1000,
    height: 800,
  });
});

test('resolveVisionCandidates 严格遵循偏好模型优先级并顺延兜底其他可用模型', () => {
  const controller = new LayerSplitController({
    modelPreferences: {
      priority: [
        { platformId: 'p2', modelId: 'm2-b' },
        { platformId: 'p1', modelId: 'invalid-model' },
        { platformId: 'p1', modelId: 'm1-a' },
      ],
    },
    platforms: {
      platformsForKind: () => [{ id: 'p1' }, { id: 'p2' }],
      platformModels: (id) => (id === 'p1' ? ['m1-a', 'm1-b'] : ['m2-a', 'm2-b']),
    },
    textConfigError: ({ platformId, model }) => (platformId === 'p1' && model === 'm1-b' ? '不可用' : ''),
  });

  assert.deepEqual(controller.resolveVisionCandidates(), [
    { platformId: 'p2', model: 'm2-b' },
    { platformId: 'p1', model: 'm1-a' },
    { platformId: 'p2', model: 'm2-a' },
  ]);
});

test('layerGenerationPrompt 按透明或不透明追加且不重复拼接', () => {
  const first = layerGenerationPrompt('保留标题', 'transparent');
  const second = layerGenerationPrompt(first, 'transparent');
  assert.equal(first, second);
  assert.match(first, /真正透明/);
  const switched = layerGenerationPrompt(first, 'opaque');
  assert.match(switched, /输出不透明图像/);
  assert.doesNotMatch(switched, /真正透明/);
});

test('resumeGenerations 切回项目后自动 GET 续接已提交任务并将未提交占位转为可重试', async () => {
  const originalFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, method: options.method });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          status: 'success',
          images: [{ url: '/output/resumed.png', width: 512, height: 512, elapsed: 4.2 }],
        };
      },
    };
  };

  try {
    const splitNode = {
      id: 10,
      type: 'layer-split',
      data: { layerSplit: { status: 'generating', totalCount: 2, completedCount: 0, failedCount: 0 } },
    };
    const previewNode = {
      id: 11,
      type: 'preview',
      data: {
        images: [
          {
            id: 'img-1',
            batchId: 'b1',
            status: 'generating',
            url: '',
            width: 512,
            height: 512,
            layerName: '标题层',
            layerSplitJob: {
              jobId: 'job-123',
              splitNodeId: 10,
              layer: { id: 1, name: '标题层', kind: 'foreground', background: 'transparent', bounds: { x: 0, y: 0, width: 512, height: 512 } },
              generation: { platformId: 'p1', model: 'm1' },
              sourceUrl: '/input/src.png',
              width: 512,
              height: 512,
              targetWidth: 512,
              targetHeight: 512,
              requestWidth: 512,
              requestHeight: 512,
              useCropCompose: false,
              composeBounds: null,
              referenceImages: ['/input/src.png'],
              prompt: '保留标题层',
              startedAt: Date.now() - 2000,
            },
          },
          {
            id: 'img-2',
            batchId: 'b1',
            status: 'generating',
            url: '',
            width: 512,
            height: 512,
            layerName: '未提交层',
            layerSplitRetry: { splitNodeId: 10, layer: { id: 2, name: '未提交层' } },
          },
        ],
      },
    };

    const nodes = new Map([[10, splitNode], [11, previewNode]]);
    const controller = new LayerSplitController({
      nodes,
      state: { projectId: 'proj-1', persistImageUrl: async (url) => url, saveProject: async () => true },
      platformById: () => ({ name: '测试平台' }),
      refreshNode: () => {},
      scheduleHistory: () => {},
      updateGenerationElapsed: () => {},
    });

    controller.resumeGenerations();
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].method, 'GET');
    assert.match(fetchCalls[0].url, /\/api\/generate\/image\/jobs\/job-123$/);
    assert.equal(previewNode.data.images[0].status, 'success');
    assert.equal(previewNode.data.images[0].url, '/output/resumed.png');
    assert.equal(previewNode.data.images[0].layerSplitJob, undefined);
    assert.equal(previewNode.data.images[1].status, 'error');
    assert.match(previewNode.data.images[1].error, /重试/);
    assert.equal(splitNode.data.layerSplit.completedCount, 1);
    assert.equal(splitNode.data.layerSplit.failedCount, 1);
    assert.equal(splitNode.data.layerSplit.status, 'ready');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

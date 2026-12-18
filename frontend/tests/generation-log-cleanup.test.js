import test from 'node:test';
import assert from 'node:assert/strict';
import { applyGenerationLogCleanup, planGenerationLogCleanup } from '../src/generation-log-cleanup.js';
import { generationLogOutputField } from '../src/generation-log-loader.js';
import { GenerationResultManager } from '../src/GenerationResultManager.js';
import { NodeManager } from '../src/NodeManager.js';

const origin = 'http://localhost';
const asset = (name) => `/api/assets/output/${name}.png`;
const output = (name) => ({ id: name, url: asset(name) });

test('清理按图片保留参考图、发送和拆分结果，删除同一批里未使用的图片', () => {
  const reference = output('reference');
  const sent = output('sent');
  const split = output('split');
  const failed = { id: 'failed', status: 'failed', outputs: [] };
  const batch = { id: 'batch', outputs: [reference, sent, split, output('discarded')], prompt: '原提示词' };
  const logs = [batch, { id: 'unused', outputs: [output('unused')] }, failed];
  const project = {
    nodes: [
      { data: { localReferences: [`${origin}/api/projects/${'a'.repeat(32)}/assets/output/reference.png?v=1`] } },
      { data: { results: [sent] } },
      { data: { results: [{ ...split, id: 'derived-split' }] } },
    ],
    generationLogs: logs,
  };

  const { changes, urls, count } = planGenerationLogCleanup(project, origin);
  assert.equal(count, 2);
  assert.deepEqual(urls, new Set([asset('discarded'), asset('unused')]));
  assert.equal(batch.outputs.length, 4);

  const addedWhileSaving = { id: 'new', outputs: [output('new')] };
  logs.unshift(addedWhileSaving);
  applyGenerationLogCleanup(logs, changes);
  assert.deepEqual(logs, [addedWhileSaving, { ...batch, outputs: [reference, sent, split] }, failed]);
});

test('清理后仍能从存量记录的 images 字段读取保留的图片', () => {
  const kept = output('kept');
  const logs = [{ id: 'legacy', outputs: [output('unused')], images: [kept] }];
  const project = { nodes: [{ data: { images: [kept] } }], generationLogs: logs };
  const { changes, count } = planGenerationLogCleanup(project, origin);

  assert.equal(count, 1);
  applyGenerationLogCleanup(logs, changes);
  assert.deepEqual(logs[0][generationLogOutputField(logs[0])], [kept]);
  assert.equal(planGenerationLogCleanup(project, origin).count, 0);
});

test('清理保留同源旧地址及撤销和重做快照中的原图', () => {
  const kept = ['legacy', 'undo', 'redo'].map(output);
  const project = {
    nodes: [{ data: { localReferences: [`//localhost${asset('legacy')}?v=1`] } }],
    generationLogs: [{ id: 'batch', outputs: [...kept, output('unused')] }],
  };
  const historySnapshots = ['undo', 'redo'].map((name) => JSON.stringify({
    nodes: [{ data: { results: [output(name)] } }],
  }));
  const plan = planGenerationLogCleanup(project, origin, historySnapshots);
  applyGenerationLogCleanup(project.generationLogs, plan.changes);
  assert.deepEqual([...plan.urls], [asset('unused')]);
  assert.deepEqual(project.generationLogs[0].outputs, kept);
});

test('同一张图片在多条日志里只计一次，所有对应记录均清理', () => {
  const log = { id: 'one', outputs: [output('duplicate')] };
  const alias = { id: 'two', images: [{ url: `${origin}${asset('duplicate')}?v=1` }] };
  const project = { nodes: [], generationLogs: [log, alias] };
  const plan = planGenerationLogCleanup(project, origin);
  applyGenerationLogCleanup(project.generationLogs, plan.changes);
  assert.equal(plan.count, 1);
  assert.deepEqual(project.generationLogs, []);
});

test('全部拆分在等待图片尺寸期间保持画布批处理保护', async () => {
  let finishMeasure;
  let batchDepth = 0;
  const image = output('split');
  const node = { id: 1, type: 'image-generation', x: 100, y: 120, w: 360, data: { results: [image] } };
  const nodeManager = {
    nodes: new Map([[node.id, node]]),
    ensureGenerationData: (current) => current.data,
    measureImageSize: () => new Promise((resolve) => { finishMeasure = resolve; }),
    getIdleGenerationSize: (width, height) => ({ width, height }),
    async createPreviewDerivedNode(_image, _mode, { position }) {
      assert.deepEqual(position, { x: 540, y: 120 });
      return 2;
    },
    state: {
      beginHistoryBatch() { batchDepth++; },
      endHistoryBatch() { batchDepth--; },
    },
  };
  const splitting = new GenerationResultManager(nodeManager).splitAllGenerationResults(node.id);
  const depthWhileMeasuring = batchDepth;
  finishMeasure({ width: 256, height: 256 });
  assert.equal(await splitting, true);
  assert.equal(depthWhileMeasuring, 1);
  assert.equal(batchDepth, 0);
});

test('正在清理时无法从预览创建引用待删除图片的新节点', async () => {
  const nodeManager = Object.create(NodeManager.prototype);
  nodeManager.state = { cleaningUnusedGenerationLogs: true };
  nodeManager.measureImageSize = async () => assert.fail('清理期间不应开始读取素材');
  assert.equal(await nodeManager.createPreviewDerivedNode(output('pending'), 'split'), false);
});

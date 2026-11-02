import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentPanel } from '../src/AgentPanel.js';

function fixture(count = 3) {
  const panel = Object.create(AgentPanel.prototype);
  const calls = [];
  const nodes = new Map(Array.from({ length: count }, (_, i) => [i + 1, {
    id: i + 1, type: i === 2 ? 'preview' : 'text', x: i * 300, y: 20, w: 100, h: 100,
    data: { text: `secret-${i + 1}`, prompt: 'prompt' },
  }]));
  const links = [{ fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 2, toNodeId: 3 }];
  const manager = {
    nodes, selectedIds: new Set(nodes.keys()), serializeNodes() { assert.equal(this, manager); return [...nodes.values()]; },
    createNode(...args) { assert.equal(this, manager); calls.push(['createNode', ...args]); const id = nodes.size + 1; nodes.set(id, { id, type: args[0], data: {} }); return id; },
    duplicateSnapshots(...args) { assert.equal(this, manager); calls.push(['duplicateSnapshots', ...args]); return new Map([[1, 10], [2, 11]]); },
    async createPreviewDerivedNode(...args) { assert.equal(this, manager); calls.push(['createPreviewDerivedNode', ...args]); return 20 + calls.length; },
  };
  for (const method of ['updateNode', 'deleteNode', 'moveNodes', 'resizeNode', 'restoreSelection', 'setNodeModel', 'stopGeneration']) {
    manager[method] = function (...args) { assert.equal(this, manager); calls.push([method, ...args]); };
  }
  manager.applyLayoutAction = function (...args) { assert.equal(this, manager); calls.push(['applyLayoutAction', ...args]); return true; };
  const connectionManager = { serializeConnections() { assert.equal(this, connectionManager); return links; } };
  for (const method of ['createConnection', 'removeConnection']) connectionManager[method] = function (...args) { assert.equal(this, connectionManager); calls.push([method, ...args]); return true; };
  panel.state = { projectId: 'p', nodeManager: manager, connectionManager, position: { x: 0, y: 0 }, scale: 1,
    app: { canvas: { getBoundingClientRect: () => ({ width: 600, height: 400 }) } }, focusSelection: () => calls.push(['focusSelection']) };
  panel.settings = { textPlatformId: 'tp', textModel: 'tm', imagePlatformId: 'ip', imageModel: 'im' };
  panel.draftAttachments = [];
  panel.activeGenerationIds = new Map([['s', new Set()]]);
  const scope = { mode: 'attachments', allowedNodeIds: [1, 2] };
  const session = { id: 's', messages: [{ role: 'assistant', status: 'executing', agentRequest: { readScope: scope } }] };
  const refs = { first: 1 };
  const allowed = new Set([1, 2, 3]);
  const run = (tool, args = {}, override = null) => panel.executeOperation({ tool, args }, refs, allowed, session, override);
  return { panel, manager, connectionManager, nodes, links, calls, scope, session, refs, allowed, run };
}

test('six reads use latest executing fixed scope, not write grants or live selection', async () => {
  const { run, session, scope } = fixture();
  session.messages.push({ role: 'assistant', status: 'complete', agentRequest: { readScope: { allowedNodeIds: [3] } } });
  for (const tool of ['canvas_get_state', 'canvas_list_nodes', 'canvas_get_node', 'canvas_read_connections', 'canvas_read_selection', 'canvas_list_node_types']) {
    const result = await run(tool, { nodeId: '$1' });
    assert.doesNotMatch(JSON.stringify(result), /secret-3|preview|"toNodeId":3/);
  }
  assert.equal((await run('canvas_get_state')).nodeCount, 2);
  await assert.rejects(run('canvas_get_node', { nodeId: 3 }), { message: '目标节点不存在或不在本轮读取范围' });
  assert.deepEqual(scope.allowedNodeIds, [1, 2]);
});

test('empty request scope never falls back to write grants', async () => {
  const { run, session } = fixture();
  session.messages = [];
  for (const tool of ['canvas_get_state', 'canvas_list_nodes', 'canvas_read_connections', 'canvas_read_selection', 'canvas_list_node_types']) {
    assert.doesNotMatch(JSON.stringify(await run(tool)), /secret-|"fromNodeId"|"type":"text"/);
  }
  assert.equal((await run('canvas_get_state')).nodeCount, 0);
  await assert.rejects(run('canvas_get_node', { nodeId: 1 }), { message: '目标节点不存在或不在本轮读取范围' });
});

test('reads retain pagination, filtering and truncation counts', async () => {
  const { run, scope, links } = fixture(102);
  scope.allowedNodeIds = Array.from({ length: 102 }, (_, i) => i + 1);
  links.splice(0, links.length, ...Array.from({ length: 205 }, () => ({ fromNodeId: 1, toNodeId: 2 })));
  const state = await run('canvas_get_state', { limit: 1000 });
  assert.equal(state.nodes.length, 100); assert.equal(state.omittedNodeCount, 2);
  assert.equal(state.connections.length, 200); assert.equal(state.omittedConnectionCount, 5); assert.equal(state.truncated, true);
  const list = await run('canvas_list_nodes', { offset: 1, limit: 1, type: 'text', selectedOnly: true, keyword: 'SECRET-', nodeIds: ['$1', 2, 3] });
  assert.deepEqual(list.nodes.map(n => n.id), [2]);
  assert.equal(list.total, 2); assert.equal(list.omittedNodeCount, 1); assert.equal(list.truncated, true);
  for (const tool of ['canvas_get_node', 'canvas_read_connections']) {
    const result = await run(tool, { nodeId: 1, nodeIds: ['$2'] });
    assert.equal(result.connections.length, 200); assert.equal(result.omittedConnectionCount, 5); assert.equal(result.truncated, true);
  }
  const selected = await run('canvas_read_selection');
  assert.equal(selected.nodes.length, 100); assert.equal(selected.omittedNodeCount, 2); assert.equal(selected.truncated, true);
});

const writes = [
  ['update_node', { nodeId: '$first', patch: { text: 'new' } }, { nodeId: 1 }, [['updateNode', 1, { text: 'new' }, { textPlatformId: 'tp', textModel: 'tm', imagePlatformId: 'ip', imageModel: 'im' }]]],
  ['delete_nodes', { nodeIds: ['$first', 1, 2] }, { nodeIds: [1, 2] }, [['deleteNode', 1, false], ['deleteNode', 2, false]]],
  ['move_nodes', { nodeIds: ['$first', 1], x: '30', y: 'bad', dx: '4' }, { nodeIds: [1] }, [['moveNodes', [1], { x: 30, y: undefined, dx: 4, dy: 0 }]]],
  ['resize_node', { nodeId: '$first', width: '500', height: 200 }, { nodeId: 1 }, [['resizeNode', 1, '500', 200]]],
  ['connect_nodes', { fromNodeId: '$first', toNodeId: 2 }, { nodeIds: [1, 2] }, [['createConnection', 1, 2, false]]],
  ['disconnect_nodes', { fromNodeId: 1, toNodeId: 2 }, { nodeIds: [1, 2] }, [['removeConnection', 1, 2]]],
  ['layout_nodes', { nodeIds: [1, '$first', 2], action: 'arrange' }, { nodeIds: [1, 2] }, [['restoreSelection', [1, 2]], ['applyLayoutAction', 'arrange']]],
  ['focus_nodes', { nodeIds: ['$first', 2] }, { nodeIds: [1, 2] }, [['restoreSelection', [1, 2]], ['focusSelection']]],
];
for (const [tool, args, expected, expectedCalls] of writes) test(`${tool} keeps manager receiver, arguments, refs, return shape`, async () => {
  const { run, calls } = fixture();
  assert.deepEqual(await run(tool, args), expected);
  assert.deepEqual(calls, expectedCalls);
});

test('duplicate snapshots deduplicate refs and include only internal links; copies grant writes only', async () => {
  const { run, calls, nodes, links, allowed, scope } = fixture();
  assert.deepEqual(await run('duplicate_nodes', { nodeIds: [1, '$first', 2] }), { nodeIds: [10, 11] });
  assert.deepEqual(calls, [['duplicateSnapshots', [nodes.get(1), nodes.get(2)], [links[0]], 32, 32, false]]);
  assert.ok(allowed.has(10) && allowed.has(11)); assert.deepEqual(scope.allowedNodeIds, [1, 2]);
});

test('creation mutates original refs/allowed, preserves patch and placement, never expands reads', async () => {
  const { panel, run, refs, allowed, calls, scope } = fixture();
  panel.draftAttachments = [{ nodeId: 1 }];
  assert.deepEqual(await run('create_node', { type: 'unsupported', ref: '$new', text: 'body', prompt: 'p', params: { count: 2 } }), { nodeId: 4, nodeIds: [4], ref: 'new' });
  assert.equal(refs.new, 4); assert.ok(allowed.has(4)); assert.deepEqual(scope.allowedNodeIds, [1, 2]);
  assert.deepEqual(calls[0], ['createNode', 'image-generation', 520, 20]);
  assert.deepEqual(calls[1].slice(0, 3), ['updateNode', 4, { count: 2, text: 'body', prompt: 'p' }]);
  await assert.rejects(run('canvas_get_node', { nodeId: 4 }), { message: '目标节点不存在或不在本轮读取范围' });
  panel.draftAttachments = [];
  assert.deepEqual(panel.placement(0, { messages: [] }), { x: 150, y: 100 });
});

test('all node-target writes reject unavailable IDs with original error before manager mutation', async () => {
  for (const tool of [...writes.map(row => row[0]), 'duplicate_nodes']) {
    const { run, calls, allowed } = fixture(); allowed.delete(3);
    await assert.rejects(run(tool, { nodeId: 3, nodeIds: [3], fromNodeId: 3, toNodeId: 1 }), { message: '节点不可用：3' });
    assert.deepEqual(calls, []);
  }
  const { run } = fixture();
  await assert.rejects(run('update_node', { nodeId: '$missing' }), { message: '节点不可用：$missing' });
  await assert.rejects(run('__proto__'), { message: '不支持的操作：__proto__' });
});

test('layout whitelist and connection failure errors stay exact', async () => {
  const { run, manager, connectionManager } = fixture();
  for (const action of ['left', 'right', 'top', 'bottom', 'center-x', 'center-y', 'distribute-x', 'distribute-y', 'arrange']) {
    assert.deepEqual(await run('layout_nodes', { nodeIds: [1, 2], action }), { nodeIds: [1, 2] });
  }
  await assert.rejects(run('layout_nodes', { nodeIds: [1], action: 'constructor' }), { message: '布局方式无效' });
  manager.applyLayoutAction = () => false;
  await assert.rejects(run('layout_nodes', { nodeIds: [1], action: 'left' }), { message: '当前节点无法执行该布局' });
  connectionManager.createConnection = connectionManager.removeConnection = () => false;
  await assert.rejects(run('connect_nodes', { fromNodeId: 1, toNodeId: 2 }), { message: '无法创建连线' });
  await assert.rejects(run('disconnect_nodes', { fromNodeId: 1, toNodeId: 2 }), { message: '连线不存在' });
});

test('send images uses explicit IDs or latest batch, awaits each creation, grants no writes', async () => {
  const { run, session, calls, allowed, scope } = fixture();
  const first = { id: 'old', url: '/old.png' }, latest = { id: 'new', url: '/new.png' };
  session.messages.push({ role: 'assistant', images: [first] }, { role: 'assistant', images: [latest] });
  assert.deepEqual(await run('send_images_to_canvas', { imageIds: ['agent-image:old', 'new'] }), { nodeIds: [21, 22] });
  assert.deepEqual(calls, [['createPreviewDerivedNode', first, 'send', { focus: false }], ['createPreviewDerivedNode', latest, 'send', { focus: false }], ['restoreSelection', [21, 22]], ['focusSelection']]);
  calls.length = 0;
  await run('send_images_to_canvas');
  assert.equal(calls[0][1], latest); assert.deepEqual([...allowed], [1, 2, 3]); assert.deepEqual(scope.allowedNodeIds, [1, 2]);
});

test('send images retains 24 limit and original missing/creation failure errors', async () => {
  const { run, session, calls, manager } = fixture();
  await assert.rejects(run('send_images_to_canvas'), { message: '未找到可发送的对话图片，请指定已生成的图片' });
  session.messages.push({ role: 'assistant', images: Array.from({ length: 25 }, (_, i) => ({ id: `${i}`, url: '/x.png' })) });
  await assert.rejects(run('send_images_to_canvas'), { message: '单次最多创建 24 个节点' }); assert.equal(calls.length, 0);
  await assert.rejects(run('send_images_to_canvas', { imageIds: ['missing'] }), { message: '未找到可发送的对话图片，请指定已生成的图片' });
  assert.equal((await run('send_images_to_canvas', { imageIds: Array.from({ length: 24 }, (_, i) => `${i}`) })).nodeIds.length, 24);
  manager.createPreviewDerivedNode = async () => 0;
  await assert.rejects(run('send_images_to_canvas', { imageIds: ['0'] }), { message: '发送图片到画布失败' });
});

test('panel keeps control operations and default conversation generation forwarding override without canvas writes', async () => {
  const { panel, run, session, calls } = fixture();
  const override = { platformId: 'override', model: 'm' }, args = { prompt: 'image' };
  panel.generateImages = async (...values) => { assert.deepEqual(values, [args, session, override]); return { images: [{ url: '/x' }] }; };
  assert.deepEqual(await run('generate_images', args, override), { images: [{ url: '/x' }] }); assert.deepEqual(calls, []);
  assert.deepEqual(await run('plan_update', { items: [{ title: 'step', status: 'bad' }] }), { plan: [{ id: '1', title: 'step', status: 'pending' }], changed: true });
  assert.deepEqual(await run('ask_user', { question: ' why? ', options: [{ label: 'yes' }] }), { question: 'why?', options: ['yes'], allowFreeform: false });
  await assert.rejects(run('ask_user'), { message: '追问内容不能为空' });
});

test('panel generation preserves fallback order, override, active IDs and stop await', async () => {
  const { panel, manager, run, nodes, calls } = fixture();
  const candidates = [{ platformId: 'a', model: 'first' }, { platformId: 'b', model: 'second' }];
  panel.orderedModels = () => candidates;
  manager.runTextGeneration = async function (id) { assert.equal(this, manager); nodes.get(id).data.textError = calls.filter(c => c[0] === 'setNodeModel').length === 1 ? 'retry' : ''; };
  assert.deepEqual(await run('run_text_generation', { nodeId: 1 }), { nodeId: 1, model: candidates[1] });
  assert.deepEqual(calls.splice(0), candidates.map(c => ['setNodeModel', 1, 'text', c.platformId, c.model]));
  nodes.get(2).type = 'image-generation';
  let attempts = 0;
  manager.runGeneration = async function (id) {
    assert.equal(this, manager); assert.ok(panel.activeGenerationIds.get('s').has(id));
    nodes.get(id).data.status = ++attempts === 1 ? 'error' : 'success';
    nodes.get(id).data.results = [{ id: 'i', status: 'success', url: '/x' }, { index: 2, status: 'error', error: 'partial' }];
  };
  const result = await run('run_image_generation', { nodeId: 2 });
  assert.equal(result.model, candidates[1]); assert.equal(result.images[0].url, '/x'); assert.deepEqual(result.failed, [{ index: 2, reason: 'partial' }]);
  assert.deepEqual(calls.splice(0), candidates.map(c => ['setNodeModel', 2, 'image', c.platformId, c.model]));
  assert.equal(panel.activeGenerationIds.get('s').size, 0);
  const override = { platformId: 'o', model: 'only' };
  assert.equal((await run('retry_generation', { nodeId: 2 }, override)).model, override);
  assert.deepEqual(calls.splice(0), [['setNodeModel', 2, 'image', 'o', 'only']]);
  nodes.get(2).data.count = 2; attempts = 0;
  await assert.rejects(run('run_image_generation', { nodeId: 2 }), { message: '图片生成失败' });
  assert.deepEqual(calls.splice(0), [['setNodeModel', 2, 'image', 'a', 'first']]);
  assert.deepEqual(await run('stop_generation', { nodeId: 2 }), { nodeId: 2 });
  assert.deepEqual(calls, [['stopGeneration', 2]]);
});

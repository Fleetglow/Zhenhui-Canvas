import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentPanel } from '../src/AgentPanel.js';

function fixture(count = 3) {
  const panel = Object.create(AgentPanel.prototype);
  const nodes = new Map(Array.from({ length: count }, (_, i) => [i + 1, { id: i + 1, type: i === 2 ? 'preview' : 'text', x: i * 300, y: 0, w: 100, h: 100, data: { text: `secret-${i + 1}`, prompt: 'old' } }]));
  const links = [{ fromNodeId: 1, toNodeId: 2 }, { fromNodeId: 2, toNodeId: 3 }];
  panel.state = { projectId: 'p', nodeManager: { nodes, selectedIds: new Set([2]), serializeNodes: () => [...nodes.values()] }, connectionManager: { serializeConnections: () => links }, position: { x: 0, y: 0 }, scale: 1, app: { canvas: { getBoundingClientRect: () => ({ width: 450, height: 200 }) } } };
  panel.settings = { textPlatformId: 'p', textModel: 'm' };
  panel.persist = panel.render = () => {};
  return { panel, nodes, links };
}

test('scope automatically merges selection and attachments; explicit canvas requests read all and freeze numeric IDs', () => {
  const { panel, nodes } = fixture();
  const attachments = [{ nodeId: 1 }, { nodeId: '3' }, { nodeId: 'local-image-x' }];
  panel.state.nodeManager.selectedIds.clear();
  assert.deepEqual(panel.freezeReadScope(attachments), { mode: 'attachments', allowedNodeIds: [1, 3] });
  assert.deepEqual(panel.freezeReadScope([], '生成一张海报'), { mode: 'attachments', allowedNodeIds: [] });
  assert.deepEqual(panel.freezeReadScope(attachments, '不要读取画布'), { mode: 'attachments', allowedNodeIds: [1, 3] });
  panel.state.nodeManager.selectedIds.add(2);
  const scope = panel.freezeReadScope([{ nodeId: 1 }]);
  assert.equal(scope.mode, 'selection');
  assert.deepEqual(scope.allowedNodeIds, [1, 2]);
  panel.state.nodeManager.selectedIds = new Set([3]);
  nodes.get(1).data.text = 'latest';
  const context = panel.agentCanvasContext(scope);
  assert.deepEqual(context.nodes.map(n => n.id), [1, 2]);
  assert.equal(context.nodes[0].data.text, 'latest');
  assert.deepEqual(context.selectedNodeIds, []);
  assert.equal(context.connections.length, 1);
  const all = panel.freezeReadScope([], '查看画布里有哪些节点');
  assert.deepEqual(all, { mode: 'all', allowedNodeIds: [1, 2, 3] });
  nodes.set(4, { id: 4, type: 'text', data: { text: 'future' } });
  assert.deepEqual(panel.agentCanvasContext(all).nodes.map(n => n.id), [1, 2, 3]);
});

test('context separates allowlist from bounded included IDs and exposes omissions for nodes and links', () => {
  const { panel, links } = fixture(102);
  links.push(...Array.from({ length: 205 }, () => ({ fromNodeId: 1, toNodeId: 2 })));
  const scope = { mode: 'all', allowedNodeIds: Array.from({ length: 102 }, (_, i) => i + 1) };
  const context = panel.agentCanvasContext(scope);
  assert.equal(context.nodes.length, 100);
  assert.equal(context.allowedNodeIds.length, 102);
  assert.equal(context.includedNodeIds.length, 100);
  assert.equal(context.omittedNodeCount, 2);
  assert.equal(context.omittedConnectionCount, 7);
  assert.equal(context.truncated, true);
});

test('all six read tools project through executing request, never through write allowlist', async () => {
  const { panel } = fixture();
  const message = { role: 'assistant', status: 'executing', agentRequest: { readScope: { mode: 'attachments', allowedNodeIds: [1, 2] } } };
  const session = { messages: [message] };
  for (const tool of ['canvas_get_state', 'canvas_list_nodes', 'canvas_read_connections', 'canvas_read_selection', 'canvas_list_node_types']) {
    const result = await panel.executeOperation({ tool, args: {} }, {}, new Set([1, 2, 3]), session);
    assert.doesNotMatch(JSON.stringify(result), /secret-3|preview|"toNodeId":3/);
    if (tool === 'canvas_get_state') assert.equal(result.nodeCount, 2);
  }
  await assert.rejects(panel.executeOperation({ tool: 'canvas_get_node', args: { nodeId: 3 } }, {}, new Set([3]), session), /读取范围/);
  const result = await panel.executeOperation({ tool: 'canvas_get_node', args: { nodeId: 2 } }, {}, new Set(), session);
  assert.equal(result.connections.length, 1);
});

test('read tools bound output and report node/connection omissions without shrinking allowlist', async () => {
  const { panel, links } = fixture(102);
  links.push(...Array.from({ length: 205 }, () => ({ fromNodeId: 1, toNodeId: 2 })));
  panel.state.nodeManager.selectedIds = new Set(Array.from({ length: 102 }, (_, i) => i + 1));
  const message = { role: 'assistant', status: 'executing', agentRequest: { readScope: { mode: 'all', allowedNodeIds: [...panel.state.nodeManager.selectedIds] } } };
  const run = (tool, args = {}) => panel.executeOperation({ tool, args }, {}, new Set(), { messages: [message] });
  const state = await run('canvas_get_state', { limit: 100 });
  assert.equal(state.omittedNodeCount, 2);
  assert.equal(state.omittedConnectionCount, 7);
  for (const tool of ['canvas_get_node', 'canvas_read_connections']) {
    const result = await run(tool, { nodeId: 1 });
    assert.equal(result.connections.length, 200);
    assert.ok(result.omittedConnectionCount > 0);
    assert.equal(result.truncated, true);
  }
  const selection = await run('canvas_read_selection');
  assert.equal(selection.nodes.length, 100);
  assert.equal(selection.omittedNodeCount, 2);
  assert.equal(message.agentRequest.readScope.allowedNodeIds.length, 102);
});

test('failed job preserves metadata and renders it without charging token usage', async () => {
  const { panel } = fixture();
  const meta = { version: 1, capacity: { contextWindow: null, source: 'unknown' }, estimate: { inputTokens: 987 } };
  const old = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'error', error: 'model failed', contextMeta: meta }) });
  const message = { agentJobId: 'j', agentRequest: { protocolVersion: 3 }, usage: { totalTokens: 15 } };
  try {
    await assert.rejects(panel.pollAgentJob(message, new AbortController()), /model failed/);
    assert.deepEqual(message.contextMeta, meta);
    assert.deepEqual(message.usage, { totalTokens: 15 });
  } finally { globalThis.fetch = old; }
});

test('new IDs join scope only after successful real receipt, never from refs or live canvas', async () => {
  const { panel } = fixture();
  const message = { agentRequest: { projectId: 'p', readScope: { mode: 'all', allowedNodeIds: [1] } }, refs: { future: 3 }, pendingSync: [{ operation: { operationId: 'op', tool: 'create_node' }, executionId: 'exec', success: true, result: { nodeId: 2, nodeIds: [2] }, phase: 'receipt' }] };
  panel.reportAgentOperation = async () => { throw new Error('offline'); };
  panel.state.saveProject = async () => true;
  await panel.syncOperationResults(message);
  assert.deepEqual(panel.requestReadScope(message).allowedNodeIds, [1]);
  panel.reportAgentOperation = async () => {};
  await panel.syncOperationResults(message);
  assert.deepEqual(panel.requestReadScope(message).allowedNodeIds, [1, 2]);
  assert.deepEqual(panel.agentCanvasContext(panel.requestReadScope(message)).nodes.map(node => node.id), [1, 2]);
});

test('creation receipt supplies produced-node snapshot without granting it before acknowledgement', async () => {
  const { panel } = fixture();
  const message = { agentJobId: 'job', agentRequest: { readScope: { mode: 'attachments', allowedNodeIds: [1] } } };
  const operation = { operationId: 'op', tool: 'create_node' };
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    assert.deepEqual(panel.requestReadScope(message).allowedNodeIds, [1]);
    return { ok: true };
  };
  try {
    await panel.reportAgentOperation(message, operation, 'exec', true, { nodeId: 2 });
    assert.deepEqual(sent[0].canvasContext.nodes.map(node => node.id), [1, 2]);
    assert.deepEqual(panel.requestReadScope(message).allowedNodeIds, [1]);
    await panel.reportAgentOperation(message, operation, 'failed', false, { nodeId: 2 });
    assert.deepEqual(sent[1].canvasContext.nodes.map(node => node.id), [1]);
  } finally { globalThis.fetch = originalFetch; }
});

test('creation receipt prioritizes produced nodes within bounded snapshot without leaking other nodes', async () => {
  const { panel } = fixture(102);
  const allowedNodeIds = Array.from({ length: 100 }, (_, i) => i + 1);
  const message = { agentJobId: 'job', agentRequest: { readScope: { mode: 'all', allowedNodeIds } } };
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (_url, options) => { sent.push(JSON.parse(options.body)); return { ok: true }; };
  try {
    await panel.reportAgentOperation(message, { tool: 'create_node' }, 'exec', true, { nodeId: 102 });
    const context = sent[0].canvasContext;
    assert.equal(context.nodes.length, 100);
    assert.ok(context.includedNodeIds.includes(102));
    assert.equal(context.includedNodeIds.includes(101), false);
    assert.equal(context.allowedNodeIds.length, 101);
    assert.equal(context.omittedNodeCount, 1);
    assert.equal(context.truncated, true);
    assert.deepEqual(panel.requestReadScope(message).allowedNodeIds, allowedNodeIds);
    await panel.reportAgentOperation(message, { tool: 'update_node' }, 'update', true, { nodeId: 102 });
    assert.equal(sent[1].canvasContext.allowedNodeIds.includes(102), false);
  } finally { globalThis.fetch = originalFetch; }
});

test('legacy request uses only prior sent IDs and attachments, not current selection or readAll', () => {
  const { panel } = fixture();
  const message = { agentRequest: { canvasContext: { readAll: true, nodes: [{ id: 1 }] }, attachments: [{ nodeId: 2 }] } };
  const scope = panel.requestReadScope(message);
  assert.deepEqual(scope.allowedNodeIds, [1, 2]);
  assert.deepEqual(panel.requestReadScope({ agentRequest: { canvasContext: { readAll: true } } }).allowedNodeIds, []);
});

test('history retains >24 raw messages, full tool arguments/results/answers, only image markers and prompts', () => {
  const { panel } = fixture();
  const messages = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `raw-${i}` }));
  messages[1] = { ...messages[1], operations: [{ tool: 'update_node', args: { patch: { text: 'x'.repeat(25000) } } }], results: [{ tool: 'update_node', success: true, nodeId: 1 }], images: [{ id: 'i', url: 'data:image/png;base64,SECRET', meta: { prompt: 'p'.repeat(3000) } }], executionTimeline: [{ type: 'question', question: { question: 'why?' }, answerStatus: 'answered', answer: 'yes' }], agentRequest: { internal: 'never' }, operationPreviews: [{ secret: 'local' }] };
  const history = panel.buildAgentHistory(messages);
  assert.equal(history.length, 30);
  assert.equal(history[1].content, 'raw-1');
  assert.equal(history[1].operations[0].args.patch.text.length, 25000);
  assert.equal(history[1].results[0].nodeId, 1);
  assert.equal(history[1].questionHistory[0].answer, 'yes');
  assert.equal(history[1].images[0].marker, 'agent-image:i');
  assert.equal(history[1].images[0].prompt.length, 3000);
  assert.doesNotMatch(JSON.stringify(history), /SECRET|internal|operationPreviews/);
});

test('history retains intermediate assistant replies after later tool rounds replace visible content', async () => {
  const { panel } = fixture();
  const replies = ['original before tools\n' + 'a'.repeat(21000), 'original final reply'];
  const message = { role: 'assistant', content: '', agentRequest: { protocolVersion: 3 } };
  const session = { id: 's', messages: [{ role: 'user', content: 'request' }, message] };
  panel.revealMessage = async (message, content) => { message.content = content; };
  for (const reply of replies) await panel.applyAgentPayload(session, message, { reply, operations: [] }, new AbortController().signal);
  assert.deepEqual(message.replyHistory, replies);
  const history = panel.buildAgentHistory(session.messages);
  assert.equal(history[1].content.length, replies.join('\n\n').length);
  assert.ok(history[1].content === replies.join('\n\n'));
});

test('context metadata display distinguishes last model, unknown capacity, history omissions and image uncertainty', () => {
  const { panel } = fixture();
  const meta = { version: 1, model: { platformId: 'old', model: 'old-model' }, capacity: { contextWindow: null, source: 'unknown' }, estimate: { inputTokens: 1234, method: 'estimate', imageEstimateUncertain: true }, scope: { mode: 'selection', allowedNodeCount: 5, includedNodeCount: 3, omittedNodeCount: 2 }, history: { omittedTurns: 2 }, warnings: [{ code: 'trimmed', message: '<unsafe>' }] };
  const label = panel.contextMetaLabel(meta);
  assert.match(label, /上次请求上下文估算.*1234/);
  assert.match(label, /容量未知/); assert.doesNotMatch(label, /%/);
  assert.match(label, /old-model/); assert.match(label, /遗漏.*2/); assert.match(label, /图片/);
});

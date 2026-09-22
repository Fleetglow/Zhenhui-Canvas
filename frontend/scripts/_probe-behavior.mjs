import { NodeManager } from '../src/NodeManager.js';
import { GenerationController } from '../src/GenerationController.js';
import { ConnectionManager } from '../src/ConnectionManager.js';
import { IMAGE_GENERATION_TYPE } from '../src/constants.js';

globalThis.document = { activeElement: null, getElementById: () => null };

const nm = Object.create(NodeManager.prototype);
nm.nodes = new Map();
nm.selectedIds = new Set();
nm.selectedId = null;
nm.state = { connectionManager: { connections: [] }, requestMinimapRender() {}, agentPanel: null };
nm.updateFloatingToolbar = () => {};
nm.updateParamPanels = () => {};
nm.scheduleHistory = () => {};
nm.refreshGenerationNode = () => {};
nm.applyGenerationRatio = () => {};
nm.fitGenerationRatioToFirstImage = () => {};

const add = (id, type, extra = {}) => nm.nodes.set(id, { id, type, data: {}, x: 0, y: 0, w: 100, h: 80, ...extra });

// selection
add(1, 'text'); add(2, 'text', { x: 200 }); add(3, IMAGE_GENERATION_TYPE);
nm.selectAllNodes();
console.log('selectAll', [...nm.selectedIds], nm.selectedId);
nm.deselectAll(false);
nm.selectNode(1);
nm.toggleNodeSelection(2);
console.log('toggle add', [...nm.selectedIds], nm.selectedId);
nm.toggleNodeSelection(1);
console.log('toggle remove', [...nm.selectedIds], nm.selectedId);
nm.selectNodesInRect({ x: -10, y: -10, w: 50, h: 50 }, false);
console.log('rect', [...nm.selectedIds]);
nm.selectAllNodes();
nm.restoreSelection([2, 99]);
console.log('restore', [...nm.selectedIds], nm.selectedId);
const removed = [];
nm.state.connectionManager = { connections: [{ fromNodeId: 1, toNodeId: 3 }], removeConnectionsForNode(id) { removed.push(id); } };
console.log('deleteSelected', nm.deleteSelectedNode(), nm.nodes.size, removed);

// generation data
const node = nm.nodes.get(3) || add(3, IMAGE_GENERATION_TYPE);
const data = nm.ensureGenerationData(node);
console.log('defaults', data.count, data.quality, data.resolution, data.ratio, data.customWidth, data.customHeight, data.alignTo16);
console.log('ratio 3:4', nm.getGenerationRatio(node));
node.data.ratio = '自定义'; node.data.customRatioWidth = 2; node.data.customRatioHeight = 1;
console.log('ratio custom', nm.getGenerationRatio(node));
console.log('minWidth', nm.getGenerationImageMinWidth(0.75));
console.log('idleSize', JSON.stringify(nm.getIdleGenerationSize(800, 600)));
node.data.results = [{ status: 'success' }, { status: 'success' }];
console.log('layoutCount', nm.getGenerationLayoutCount(node), 'height', nm.getGenerationHeight(node, 400, 0.75));

// normalizeCopiedGeneration
const snap = { type: IMAGE_GENERATION_TYPE, data: { status: 'generating', generationJobId: 'j', results: [1] } };
console.log('normalize', JSON.stringify(nm.normalizeCopiedGeneration(snap).data));
const snap2 = { type: IMAGE_GENERATION_TYPE, data: { status: 'success', generationJobId: 'keep' } };
console.log('normalize keep', nm.normalizeCopiedGeneration(snap2).data.generationJobId);

// getGenerationInputs
nm.nodes.set(10, { id: 10, type: 'text', data: { text: 'hello' } });
nm.nodes.set(11, { id: 11, type: IMAGE_GENERATION_TYPE, data: { results: [{ status: 'success', url: 'u1', id: 'r1' }, { status: 'error' }] } });
nm.nodes.set(12, { id: 12, type: IMAGE_GENERATION_TYPE, data: { localReferences: ['loc'], inputOrder: [] } });
nm.state.connectionManager = { connections: [{ fromNodeId: 10, toNodeId: 12 }, { fromNodeId: 11, toNodeId: 12 }] };
console.log('inputs', JSON.stringify(nm.getGenerationInputs(nm.nodes.get(12)).map((i) => `${i.kind}:${i.label}:${i.key}`)));

// removeGenerationResult
node.data.results = [{ status: 'success', url: 'a' }, { status: 'success', url: 'b' }];
node.data.selectedResultIndex = 0;
nm.removeGenerationResult(3, 0);
console.log('after splice', node.data.results.length, node.data.status, node.data.selectedResultIndex);
node.data.results = [{ status: 'success', url: 'a' }];
nm.removeGenerationResult(3, 0);
console.log('after last', node.data.status, node.data.results.length, node.w);

// generation controller
const gc = new GenerationController({ nodeManager: nm, state: {} });
console.log('timers', gc.timers instanceof Map);
const n = nm.nodes.get(3);
nm.ensureGenerationData(n);
n.data.generationJobId = 'job-1';
n.data.status = 'generating';
const calls = [];
globalThis.fetch = async (url, opts) => { calls.push([url, opts.method]); return { ok: true, status: 200 }; };
const stopped = await gc.stopGeneration(3);
console.log('stop', stopped, JSON.stringify(calls), gc.timers.size);

// connection manager
const cm = Object.create(ConnectionManager.prototype);
cm.connections = [];
cm.state = { nodeManager: nm, scheduleHistoryCapture() {}, saveProject() {} };
cm.redrawConnection = () => {};
nm.state.connectionManager = cm;
console.log('canConnect preview->gen', cm.canConnectTypes('preview', IMAGE_GENERATION_TYPE));
console.log('canConnect text->gen', cm.canConnectTypes('text', IMAGE_GENERATION_TYPE));
console.log('canConnect gen->preview', cm.canConnectTypes(IMAGE_GENERATION_TYPE, 'preview'));
console.log('create', cm.createConnection(10, 12), cm.connections.length);
console.log('dup', cm.createConnection(10, 12));
console.log('remove', cm.removeConnection(10, 12), cm.connections.length);
cm.connections = [{ fromNodeId: 10, toNodeId: 12 }, { fromNodeId: 11, toNodeId: 99 }];
cm.removeConnectionsForNode(12);
console.log('removeForNode', cm.connections.length);

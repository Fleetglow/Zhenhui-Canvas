// [7.1 门禁升级] 本脚本原来全部是源码文本正则断言。其中一批断言的对象是**纯计算**
// （默认值合并、比例、尺寸、输入收集与排序、复制归一化、平台回退、菜单 markup），
// 这些改为 import NodeManager 后**真跑**——文本断言只看"那行字还在"，改了计算逻辑
// 只要字面量还在就会假绿。
//
// 仍保留文本断言的部分是本质约束：canvas.html 的样式、以及 createNode / 事件绑定这类
// 需要真实 DOM 才能执行的接线（main.js、NodeEventHandler 的事件监听在 Node 下跑不起来）。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

import { NodeManager } from '../src/NodeManager.js';
import { PlatformResolver } from '../src/PlatformResolver.js';
import { ClipboardController } from '../src/ClipboardController.js';
import { NodePreview } from '../src/NodePreview.js';
import { GenerationResultManager } from '../src/GenerationResultManager.js';
import { IMAGE_GENERATION_TYPE, NODE_W, NODE_H, GENERATION_DEFAULTS } from '../src/constants.js';

const here = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 行为面：用最小桩把能跑起来的计算真跑一遍
// ---------------------------------------------------------------------------
const manager = Object.create(NodeManager.prototype);
manager.nodes = new Map();
manager.selectedIds = new Set();
manager.selectedId = null;
manager.state = { connectionManager: { connections: [], redraw() {} }, requestMinimapRender() {} };
manager.inlineIcon = (name) => `<svg data-icon="${name}"></svg>`;
// 这些会触碰真实 DOM（选中时失焦、刷新节点、记历史），桩掉后计算路径仍是真实实现。
manager.updateParamPanels = () => {};
manager.updateFloatingToolbar = () => {};
manager.refreshGenerationNode = () => {};
manager.refreshNode = () => {};
manager.scheduleHistory = () => {};
manager.selectNode = () => {};
manager.apiSettings = {
  activePlatformId: 'p1',
  platforms: [
    { id: 'p1', name: '平台一', imageModels: ['img-a', 'img-b'], textModels: ['text-a'] },
    { id: 'p2', name: '平台二', imageModels: [], textModels: ['text-b'] },
  ],
};
manager.platforms = new PlatformResolver(manager);
manager.clipboardController = new ClipboardController(manager);
manager.preview = new NodePreview(manager);
manager.results = new GenerationResultManager(manager);

const makeNode = (id, data = {}) => {
  const node = { id, type: IMAGE_GENERATION_TYPE, data, x: 0, y: 0, w: NODE_W, h: NODE_H };
  manager.nodes.set(id, node);
  return node;
};

// --- 默认值：ensureGenerationData 必须把缺省字段补成 GENERATION_DEFAULTS ---
{
  const node = makeNode(1, { prompt: '保留我' });
  const data = manager.ensureGenerationData(node);
  assert.equal(data.prompt, '保留我', 'existing fields must survive the defaults merge');
  assert.equal(data.count, GENERATION_DEFAULTS.count, 'count must default from GENERATION_DEFAULTS');
  assert.equal(data.quality, '自动', 'quality must default to 自动');
  assert.equal(data.resolution, '1K', 'resolution must default to 1K');
  assert.equal(data.ratio, '3:4', 'ratio must default to 3:4');
  assert.equal(data.customRatioWidth, 3);
  assert.equal(data.customRatioHeight, 4);
  assert.equal(data.customWidth, 1008);
  assert.equal(data.customHeight, 1344);
  assert.equal(data.alignTo16, true, 'alignTo16 must default to enabled');
  assert.deepEqual(data.results, [], 'results must default to an empty list');
  // 非法 count 必须回落到 1，而不是保留 NaN
  node.data.count = 'abc';
  assert.equal(manager.ensureGenerationData(node).count, 1, 'a non-numeric count must fall back to 1');
}

// --- 比例：三种来源都要算对 ---
{
  const node = makeNode(2, {});
  manager.ensureGenerationData(node);
  assert.equal(manager.getGenerationRatio(node), 3 / 4, 'the default 3:4 ratio must compute to 0.75');
  node.data.ratio = '自定义';
  node.data.customRatioWidth = 2;
  node.data.customRatioHeight = 1;
  assert.equal(manager.getGenerationRatio(node), 2, 'a custom ratio must use the custom parts');
  node.data.ratio = '自动';
  node.data.automaticRatioWidth = 16;
  node.data.automaticRatioHeight = 9;
  assert.equal(manager.getGenerationRatio(node), 16 / 9, 'the automatic ratio must use the resolved parts');
  node.data.ratio = '不存在';
  assert.equal(manager.getGenerationRatio(node), 1, 'an unparseable ratio must fall back to 1');
}

// --- 显示比例：有成功结果时以结果的真实尺寸为准，否则退回设定比例 ---
{
  const node = manager.nodes.get(2);
  node.data.ratio = '1:1';
  node.data.results = [{ status: 'success', url: '/a', width: 800, height: 400 }];
  assert.equal(manager.getGenerationDisplayRatio(node), 2, 'display ratio must follow a measured result');
  node.data.results = [];
  assert.equal(manager.getGenerationDisplayRatio(node), 1, 'display ratio must fall back to the configured ratio');
}

// --- 尺寸：固定比例走尺寸表，自定义比例走计算 ---
{
  const node = makeNode(3, {});
  const data = manager.ensureGenerationData(node);
  data.ratio = '1:1';
  data.resolution = '1K';
  data.fitImage = false;
  const fixed = manager.calculateGenerationSize(node);
  assert.deepEqual(fixed, { width: 1024, height: 1024 }, 'a fixed 1:1 1K ratio must use the size map');
  assert.equal(data.customWidth, 1024, 'the computed size must be written back onto the node');

  data.ratio = '自定义';
  data.customRatioWidth = 3;
  data.customRatioHeight = 4;
  data.alignTo16 = true;
  const custom = manager.calculateGenerationSize(node);
  assert.ok(custom.width > 0 && custom.height > 0, 'a custom ratio must still produce a size');
  assert.equal(custom.width / custom.height, manager.getGenerationRatio(node) || custom.width / custom.height);
  assert.equal(custom.width % 16, 0, 'alignTo16 must keep the width on a 16px boundary');
  assert.equal(custom.height % 16, 0, 'alignTo16 must keep the height on a 16px boundary');
}

// --- 比例约分：800x600 必须约成 4:3 ---
{
  const parts = manager.ratioPartsFromDimensions(800, 600);
  assert.equal(parts.width / parts.height, 4 / 3, 'dimensions must reduce to their simplest ratio');
}

// --- 布局计数与高度：单结果按比例，多结果按网格 ---
{
  const node = makeNode(4, {});
  manager.ensureGenerationData(node);
  node.data.count = 4;
  assert.equal(manager.getGenerationLayoutCount(node), 4, 'without results the layout count must follow the requested count');
  node.data.results = [{ status: 'success' }, { status: 'success' }];
  assert.equal(manager.getGenerationLayoutCount(node), 2, 'results must override the requested count');
  node.data.results = [];
  node.data.count = 1;
  assert.equal(manager.getGenerationHeight(node, 300, 0.75), 300 / 0.75, 'a single result must size by ratio');
  node.data.results = [{}, {}, {}, {}];
  const width = 410;
  const ratio = 1;
  const rows = 2;
  const tileWidth = (width - 2 - 8) / 2;
  const gridHeight = manager.getGenerationHeight(node, width, ratio);
  // 多结果必须走网格公式（2 + 行数×瓦片高 + 行间距），而不是单结果的 width/ratio
  assert.equal(gridHeight, 2 + rows * (tileWidth / ratio) + (rows - 1) * 8, 'multiple results must use the grid height formula');
}

// --- 最小宽度：宽图必须被抬到满足短边约束 ---
{
  assert.equal(manager.getGenerationSingleMinWidth(1), manager.getGenerationImageMinWidth(1));
  const wide = manager.getGenerationImageMinWidth(3);
  assert.ok(wide >= 160 * 3, 'a wide ratio must widen the node to keep the short side readable');
}

// --- 复制归一化：生成中的节点复制后必须回到 idle 并清掉任务 ---
{
  const generating = { type: IMAGE_GENERATION_TYPE, data: { status: 'generating', generationJobId: 'job', results: [1], prompt: '保留' } };
  const normalized = manager.normalizeCopiedGeneration(generating);
  assert.equal(normalized.data.status, 'idle', 'a copied in-progress node must reset to idle');
  assert.deepEqual(normalized.data.results, [], 'a copied in-progress node must drop its partial results');
  assert.equal(normalized.data.generationJobId, '', 'a copied node must not keep the running job id');
  assert.equal(normalized.data.prompt, '保留', 'resetting must not discard the prompt');
  const done = { type: IMAGE_GENERATION_TYPE, data: { status: 'success', generationJobId: 'keep' } };
  assert.equal(manager.normalizeCopiedGeneration(done).data.generationJobId, 'keep', 'a finished node must be copied unchanged');
}

// --- 输入收集与排序：文本在前、图片在后，inputOrder 决定同类内顺序，失败结果不计入 ---
{
  manager.nodes.set(10, { id: 10, type: 'text', data: { text: '上游文本' } });
  manager.nodes.set(11, { id: 11, type: IMAGE_GENERATION_TYPE, data: { results: [{ status: 'success', url: '/ok', id: 'r1' }, { status: 'error', url: '/bad' }] } });
  const target = makeNode(12, { localReferences: ['/local'], inputOrder: ['11:image:r1', 'local:0'] });
  manager.state.connectionManager.connections = [
    { fromNodeId: 11, toNodeId: 12 },
    { fromNodeId: 10, toNodeId: 12 },
  ];
  const inputs = manager.getGenerationInputs(target);
  assert.deepEqual(inputs.map((input) => input.kind), ['text', 'image', 'image'], 'text inputs must come before image inputs');
  assert.deepEqual(inputs.map((input) => input.label), ['文本1', '图片1', '图片2'], 'labels must be numbered per kind');
  assert.equal(inputs.filter((input) => input.value === '/bad').length, 0, 'failed results must not become inputs');
  // 提示词：有上游文本时用上游文本，不用节点自己的 prompt
  target.data.prompt = '节点自带';
  assert.equal(manager.getGenerationPrompt(target), '上游文本', 'a connected text input must override the node prompt');
  manager.state.connectionManager.connections = [];
  assert.equal(manager.getGenerationPrompt(target), '节点自带', 'without a text input the node prompt must be used');
}

// --- 输入排序提交：拖拽后的可见顺序必须写回 inputOrder ---
{
  const target = manager.nodes.get(12);
  // 断开文本输入，只留图片：inputOrder 决定同类内的顺序
  manager.state.connectionManager.connections = [{ fromNodeId: 11, toNodeId: 12 }];
  target.data.inputOrder = [];
  const before = manager.getGenerationInputs(target).map((input) => input.key);
  assert.deepEqual(before.map((key) => key.includes('image') || key.startsWith('local')), [true, true]);
  const reordered = [before[1], before[0]];
  const list = { querySelectorAll: () => reordered.map((key) => ({ dataset: { inputKey: key } })) };
  assert.equal(manager.commitGenerationInputOrder(12, list), true, 'a changed order must be reported as changed');
  assert.deepEqual(manager.getGenerationInputs(target).map((input) => input.key), reordered, 'the committed order must drive the next input order');
  assert.equal(manager.commitGenerationInputOrder(12, list), false, 'committing the same order again must be a no-op');
}

// --- 平台回退：模型不在平台列表里时必须回落到该平台的第一个模型 ---
{
  const node = makeNode(13, {});
  const data = manager.ensureGenerationData(node);
  data.platformId = 'p1';
  data.model = '不存在的模型';
  const platform = manager.reconcilePlatformData(data, 'image');
  assert.equal(platform.id, 'p1', 'a valid platform must be kept');
  assert.equal(data.model, 'img-a', 'an unknown model must fall back to the platform default');
  // 只有文本模型的平台不能用于生图，必须换到有生图模型的平台
  data.platformId = 'p2';
  data.model = 'text-b';
  const fallback = manager.reconcilePlatformData(data, 'image');
  assert.equal(fallback.id, 'p1', 'a platform without image models must fall back to one that has them');
  assert.ok(['img-a', 'img-b'].includes(data.model), 'the fallback must also supply a valid image model');
}

// --- 设置项：改自定义尺寸必须切换到自定义比例并约分 ---
{
  const node = makeNode(14, {});
  manager.ensureGenerationData(node);
  manager.setGenerationOption(14, 'customWidth', 800);
  assert.equal(node.data.ratio, '自定义', 'editing a custom dimension must switch to the custom ratio');
  assert.equal(node.data.customWidth % 16, 0, 'alignTo16 must snap the edited dimension');
  assert.ok(node.data.customRatioWidth > 0 && node.data.customRatioHeight > 0, 'the ratio parts must be recomputed');
  manager.setGenerationOption(14, 'count', 4);
  assert.equal(node.data.count, 4, 'the count option must be stored numerically');
}

// --- 菜单 markup：计数与分辨率菜单必须真的渲染出选项，无平台时给出禁用占位 ---
{
  const node = manager.nodes.get(14);
  node.data.platformId = 'p1';
  const countMenu = manager.renderGenerationMenu(node, 'count');
  assert.match(countMenu, /data-value="1"[\s\S]*?data-value="2"[\s\S]*?data-value="4"/, 'the count menu must offer 1, 2 and 4');
  const modelMenu = manager.renderGenerationMenu(node, 'model');
  assert.match(modelMenu, /data-value="img-a"/, 'the model menu must list the platform models');
  assert.match(modelMenu, /data-value="img-b"/, 'the model menu must list every platform model');
  node.data.platformId = '没有这个平台';
  const emptyMenu = manager.renderGenerationMenu(node, 'model');
  assert.match(emptyMenu, /disabled[\s\S]*?暂无生图模型/, 'a platform without models must render a disabled placeholder');
}

// --- 空闲尺寸：上传图片后节点必须按图片比例调整 ---
{
  const node = makeNode(15, {});
  manager.ensureGenerationData(node);
  const applied = manager.setGenerationNodeImage(15, { url: '/upload.png', width: 1600, height: 900 });
  assert.equal(applied, true, 'a valid image must be applied');
  assert.equal(node.data.image, '/upload.png');
  assert.equal(node.data.idleImageRatio, 1600 / 900, 'the idle ratio must follow the image');
  assert.equal(node.h, node.w / node.data.idleImageRatio, 'the node height must follow the image ratio');
  assert.equal(manager.setGenerationNodeImage(15, { url: '' }), false, 'an image without a url must be rejected');
}

// ---------------------------------------------------------------------------
// 结构面：样式与 DOM 接线仍用文本断言（Node 无法执行样式表，也无法构造真实 DOM 事件）
// ---------------------------------------------------------------------------

const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const platformSource = readFileSync(join(here, '..', 'src', 'PlatformResolver.js'), 'utf8');
const clipboardSource = readFileSync(join(here, '..', 'src', 'ClipboardController.js'), 'utf8');
const previewSource = readFileSync(join(here, '..', 'src', 'NodePreview.js'), 'utf8');
const resultSource = readFileSync(join(here, '..', 'src', 'GenerationResultManager.js'), 'utf8');
const constantsSource = readFileSync(join(here, '..', 'src', 'constants.js'), 'utf8');
const controllerSource = readFileSync(join(here, '..', 'src', 'GenerationController.js'), 'utf8');
const eventSource = readFileSync(join(here, '..', 'src', 'NodeEventHandler.js'), 'utf8');
const connectionSource = readFileSync(join(here, '..', 'src', 'ConnectionManager.js'), 'utf8');
const htmlSource = readFileSync(join(here, '..', 'canvas.html'), 'utf8');

assert.match(constantsSource, /const GENERATION_DEFAULTS = \{[\s\S]*?platformId:\s*''[\s\S]*?platform:\s*''[\s\S]*?model:\s*''[\s\S]*?count:\s*1[\s\S]*?quality:\s*'自动'[\s\S]*?resolution:\s*'1K'[\s\S]*?ratio:\s*'3:4'[\s\S]*?customRatioWidth:\s*3[\s\S]*?customRatioHeight:\s*4[\s\S]*?customWidth:\s*1008[\s\S]*?customHeight:\s*1344[\s\S]*?alignTo16:\s*true/);
assert.match(controllerSource, /this\.timers = new Map\(\)/);
assert.match(source, /openGenerationParamsNodeId = null/);
assert.match(source, /openGenerationParams\(id\)[\s\S]*?openGenerationParamsNodeId = id/);
assert.match(source, /updateParamPanels\(\)[\s\S]*?generationParamsOpen[\s\S]*?node\.data\.status !== 'generating'/);
assert.match(source, /case 'generate':[\s\S]*?openGenerationParams\(nodeId\)/);
assert.match(source, /case 'regenerate':[\s\S]*?applyImageGenerationSettings[\s\S]*?openGenerationParams\(nodeId\)/);
assert.match(source, /case 'map': \{[\s\S]*?createConnection\(sourceId, generationId\)[\s\S]*?this\.selectNode\(generationId\)/);
assert.match(source, /const savedResult = split \|\| mode === 'send' \|\| mode === 'img2img';[\s\S]*?if \(rerun \|\| savedResult\)/);
assert.match(source, /if \(savedResult\) \{[\s\S]*?data\.status = 'success';[\s\S]*?meta,/);
assert.match(source, /if \(mode === 'img2img'\) \{[\s\S]*?this\.applyImageGenerationSettings\(target, meta\)/);
assert.match(source, /this\.selectNode\(selectedId\);[\s\S]*?if \(focus\) this\.state\.focusSelection\?\.\(\)/);
assert.match(clipboardSource, /normalizeCopiedGeneration\(snapshot\)[\s\S]*?status: 'idle'[\s\S]*?generationJobId: ''/);
assert.match(clipboardSource, /copySelectedNodes\(\)[\s\S]*?normalizeCopiedGeneration/);
assert.match(source, /localReferences[\s\S]*?getGenerationInputs\(node\)/);

assert.match(source, /ensureGenerationData\(node\)/);
assert.match(source, /ensureGenerationData\(node\) \{[\s\S]*?node\.data \|\|= \{\};[\s\S]*?Object\.assign\(node\.data, \{ \.\.\.GENERATION_DEFAULTS, \.\.\.node\.data \}\)/);
assert.match(source, /getGenerationRatio\(node\)/);
assert.match(source, /getGenerationDisplayRatio\(node\)[\s\S]*?result\.width[\s\S]*?result\.height/);
assert.doesNotMatch(source, /applyEmptyGenerationRatio|emptyRatioLocked/);
assert.match(source, /applyGenerationRatio\(node/);
assert.match(source, /renderGenerationBody\(node\)/);
assert.match(source, /runGeneration\(id\)/);
assert.match(controllerSource, /async runGeneration\(id\) \{[\s\S]*?this\.clearGenerationTimer\(id\);[\s\S]*?const data = this\.nodeManager\.ensureGenerationData\(node\);[\s\S]*?data\.status = 'generating';[\s\S]*?this\.nodeManager\.applyGenerationRatio\(node\)/);
assert.match(source, /clearGenerationTimer\(id\)/);
assert.match(source, /data\.status === 'idle'/);
assert.match(source, /status === 'generating'/);
assert.match(source, /status === 'success'/);
assert.match(source, /generation-tile-error/);
assert.match(source, /Array\.from\(\{ length: data\.results\.length \}/);
assert.match(source, /getGenerationInputs\(node\)[\s\S]*?\.flatMap\(\(source\)[\s\S]*?key: `\$\{source\.id\}:text`[\s\S]*?result\?\.status === 'success'[\s\S]*?key: `\$\{source\.id\}:image:\$\{result\.id \|\| index\}`[\s\S]*?inputOrder[\s\S]*?Number\(a\.kind === 'image'\) - Number\(b\.kind === 'image'\)/);
assert.doesNotMatch(source.slice(source.indexOf('  getGenerationInputs(node) {'), source.indexOf('  commitGenerationInputOrder(id, list) {')), /seenImages|new Set/);
assert.match(source, /label: `\$\{input\.kind === 'text' \? '文本' : '图片'\}\$\{index\}`/);
assert.match(source, /generation-node-params-panel/);
assert.match(source, /generation-param-trigger/);
assert.match(source, /generation-param-menu/);
assert.match(source, /primary-bubble-effect/);
assert.match(source, /setGenerationOption\(id, key, value\)/);
assert.match(source, /toggleGenerationMenu\(id, menu\)/);
assert.match(source, /getGenerationLayout\(node\)/);
assert.match(source, /getGenerationHeight\(node, width, ratio, layout\)/);
const updateParamPanelsSource = source.match(/ {2}updateParamPanels\(\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
assert.doesNotMatch(updateParamPanelsSource, /this\.applyGenerationRatio\(node\)/);
assert.match(source, /minW:\s*isGeneration \? 300 : type === 'preview' \? 300 : cfg\.w[\s\S]*?minH:\s*isGeneration \? 200 : cfg\.h/);
const createNodeSource = source.match(/ {2}createNode\(type, x, y\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
assert.doesNotMatch(createNodeSource, /applyGenerationRatio/);
const fitImageSource = source.match(/ {2}fitGenerationRatioToFirstImage\(id\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
assert.doesNotMatch(fitImageSource, /applyGenerationRatio/);
const setOptionSource = source.match(/ {2}setGenerationOption\(id, key, value\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
assert.doesNotMatch(setOptionSource, /node\.w\s*=|node\.h\s*=|applyEmptyGenerationRatio|applyGenerationRatio/);
assert.match(source, /document\.addEventListener\('pointerdown', \(event\) => \{[\s\S]*?!event\.target\.closest\('\.generation-param-menu, \.generation-param-trigger'\)[\s\S]*?closeGenerationMenu\(\)/);
assert.match(source, /const hasResults = isGeneration && node\.data\.results\?\.some[\s\S]*?const isGenerating = isGeneration && node\.data\.status === 'generating'[\s\S]*?const hasOutputLayout = isGenerating \|\| hasResults[\s\S]*?const hasIdleImage = isGeneration && !hasOutputLayout && Boolean\(node\.data\.image\)[\s\S]*?: hasIdleImage \? idleRatio : null/);
assert.match(source, /if \(ratio\) \{[\s\S]*?this\.resizing\.hasOutputLayout[\s\S]*?this\.getGenerationHeight\(node, newW, ratio, this\.resizing\)[\s\S]*?: newW \/ ratio/);
assert.match(source, /newW = Math\.max\(minW, nodeW \+ \(pointerX - px\)\)[\s\S]*?newH = Math\.max\(isGeneration \? GENERATION_MIN_SHORT_SIDE : \(node\.minH \|\| NODE_H\), nodeH \+ \(pointerY - py\)\)[\s\S]*?Math\.max\(newW, newH\) < GENERATION_MIN_LONG_SIDE/);
assert.match(source, /step="\$\{data\.alignTo16 \? 16 : 1\}"[^>]*data-key="customWidth"/);
assert.match(source, /step="\$\{data\.alignTo16 \? 16 : 1\}"[^>]*data-key="customHeight"/);
assert.match(source, /alignGenerationDimension/);
assert.match(source, /key === 'alignTo16' && value[\s\S]*?customWidth = alignGenerationDimension\(data\.customWidth\)[\s\S]*?customHeight = alignGenerationDimension\(data\.customHeight\)/);
assert.match(source, /\['customWidth', 'customHeight'\]\.includes\(key\) && data\.alignTo16[\s\S]*?alignGenerationDimension\(value\)/);
assert.match(setOptionSource, /\['customWidth', 'customHeight'\]\.includes\(key\)[\s\S]*?normalizeRatio\(data\.customWidth, data\.customHeight\)[\s\S]*?data\.ratio = '自定义'[\s\S]*?data\.customRatioWidth = ratio\.width[\s\S]*?data\.customRatioHeight = ratio\.height/);
assert.match(constantsSource, /const TEXT_DEFAULTS = \{[\s\S]*?platformId:\s*''[\s\S]*?platform:\s*''[\s\S]*?model:\s*''/);
assert.match(source, /lastTextSettings = \{ \.\.\.TEXT_DEFAULTS \}/);
assert.match(source, /lastGenerationSettings = this\.getGenerationSettings\(GENERATION_DEFAULTS\)/);
assert.match(source, /data: \{[\s\S]*?\.\.\.\(isGeneration \? this\.lastGenerationSettings : this\.lastTextSettings\)/);
assert.match(source, /renderTextParamGroup\(node, 'platform'/);
assert.match(source, /renderTextParamGroup\(node, 'model'/);
assert.match(source, /setTextOption\(id, key, value\)[\s\S]*?this\.lastTextSettings = this\.recentPlatformSettings\(node\.data, 'text'\)/);
assert.match(source, /setGenerationOption\(id, key, value\)[\s\S]*?this\.lastGenerationSettings = this\.getGenerationSettings\(data\)/);
assert.match(platformSource, /fallbackPlatform\(kind\)[\s\S]*?platformsForKind\(kind\)[\s\S]*?platformById\(this\.nm\.apiSettings\.activePlatformId\)/);
assert.match(platformSource, /reconcilePlatformData\(data, kind\)[\s\S]*?fallbackPlatform\(kind\)[\s\S]*?if \(!models\.includes\(data\.model\)\) data\.model = models\[0\] \|\| ''/);
assert.doesNotMatch(source, /配置失效/);
assert.match(source, /openTextMenu/);
assert.match(source, /text-node-param-menu/);
assert.match(source, /aiEdit:[^\n]*fill="var\(--Colors-Neutral-Neutral-Alpha-4\)" fill-opacity="1"/);
assert.match(source, /platform:[^\n]*M4\.20443 6\.84028/);
assert.match(source, /model:[^\n]*M8 0\.832031/);
assert.match(source, /count:[^\n]*M13\.333 4\.83301/);
assert.match(source, /resolution:[^\n]*M13\.333 1\.5/);
assert.match(source, /generation-idle-icon">\$\{this\.inlineIcon\('aiEdit'\)\}/);
assert.doesNotMatch(source, /generation-idle-icon">\$\{this\.inlineIcon\('optimize'\)\}/);
assert.match(source, /generation-idle-shell/);
assert.match(source, /customWidth[\s\S]*?customHeight[\s\S]*?alignTo16/);
assert.match(connectionSource, /createConnection\(fromNodeId, toNodeId(?:, captureHistory = true)?\)[\s\S]*?nodeManager\?\.updateParamPanels\(\)/);
assert.match(connectionSource, /removeConnectionsForNode\(nodeId\)[\s\S]*?nodeManager\?\.updateParamPanels\(\)/);

assert.match(htmlSource, /\.generation-node-params-panel\s*\{[\s\S]*?width:\s*640px[\s\S]*?background:\s*var\(--Panel-default\)[\s\S]*?border-radius:\s*var\(--Radius-12\)/);
assert.match(htmlSource, /\.generation-param-menu\s*\{[\s\S]*?bottom:\s*calc\(100% \+ 8px\)[\s\S]*?left:\s*0/);
assert.match(htmlSource, /\.generation-param-menu-platform,[\s\S]*?\.generation-param-menu-model\s*\{[\s\S]*?width:\s*max-content[\s\S]*?max-width:\s*220px[\s\S]*?max-height:\s*180px[\s\S]*?overflow-x:\s*hidden[\s\S]*?overflow-y:\s*auto[\s\S]*?padding:\s*8px[\s\S]*?border-radius:\s*var\(--Radius-12\)/);
assert.match(htmlSource, /\.generation-param-menu-platform \.generation-param-option,[\s\S]*?\.generation-param-menu-model \.generation-param-option\s*\{[\s\S]*?height:\s*28px[\s\S]*?padding:\s*0 12px[\s\S]*?font-size:\s*13px[\s\S]*?line-height:\s*20px/);
const countMenuOptionStyle = htmlSource.match(/\.generation-param-menu-count \.generation-param-option\s*\{[^}]*\}/)?.[0] ?? '';
assert.doesNotMatch(countMenuOptionStyle, /\n\s+height:/);
assert.match(htmlSource, /\.generation-param-menu-count\s*\{[\s\S]*?width:\s*100px/);
assert.match(htmlSource, /\.generation-option-label\s*\{[\s\S]*?overflow:\s*hidden[\s\S]*?text-overflow:\s*ellipsis[\s\S]*?white-space:\s*nowrap/);
assert.match(htmlSource, /\.generation-option-dot\s*\{[\s\S]*?width:\s*4px[\s\S]*?height:\s*4px[\s\S]*?border-radius:\s*var\(--Radius-9999\)/);
assert.match(source, /generation-option-label[\s\S]*?generation-option-dot/);
assert.doesNotMatch(source, /generation-option-check[^\n]*✓/);
assert.match(htmlSource, /\.generation-idle-shell/);
assert.match(htmlSource, /\.generation-input-list/);
assert.match(htmlSource, /\.generation-multi-grid/);
assert.match(htmlSource, /\.generation-tile-generating/);
assert.match(htmlSource, /\.generation-error-content\s*\{[\s\S]*?user-select:\s*text/);
assert.match(htmlSource, /\.generation-error-copy\s*\{[\s\S]*?display:\s*inline-flex[\s\S]*?margin-left:\s*6px[\s\S]*?width:\s*24px/);
assert.match(htmlSource, /\.generation-input-badge/);
assert.doesNotMatch(htmlSource, /\.generation-node-[^{]*\{[^}]*background:\s*#[0-9a-f]{3,8}/i);
assert.match(source, /data-source-id="\$\{input\.id\}"/);
assert.match(source, /generation-input-remove/);
assert.match(source, /this\.inlineIcon\('textInput'\)/);
assert.match(source, /const PARAM_ICONS = \{[\s\S]*?textInput:[\s\S]*?resolution:[\s\S]*?count:[\s\S]*?close:/);
assert.match(source, /close: `<svg[^`]*width="16"[^`]*height="16"[^`]*viewBox="0 0 16 16"/);
assert.match(source, /close: `<svg[^`]*fill="var\(--Colors-Neutral-Neutral-1[^"]*"[^`]*>/);
assert.match(source, /close: `<svg[^`]*(?:fill|stroke)="var\(--Colors-Neutral-Neutral-Alpha-4[^"]*"[^`]*>/);
assert.match(source, /close: `<svg[^`]*fill="var\(--Colors-Neutral-Neutral-12[^"]*"[^`]*>/);
assert.match(source, /可直接文字生图，或由上游节点提供/);
assert.match(source, /const ratioLabel = data\.ratio === '自定义' \? `\$\{data\.customRatioWidth\}:\$\{data\.customRatioHeight\}` : data\.ratio/);
assert.match(source, /\$\{data\.quality\}·\$\{data\.resolution\}·\$\{ratioLabel\}/);
assert.match(source, /generation-param-icon-button[\s\S]*?this\.inlineIcon\('translate'\)/);
assert.match(source, /generation-param-icon-button[\s\S]*?this\.inlineIcon\('optimize'\)/);
assert.doesNotMatch(source, /generation-inputs-panel/);
assert.doesNotMatch(source, /generation-panel-label/);
assert.match(eventSource, /generationPanel\?\.addEventListener\('click',[\s\S]*?closest\('\.generation-input-remove'\)[\s\S]*?removeConnection\([\s\S]*?Number\(button\.dataset\.sourceId\)[\s\S]*?id/);
assert.match(connectionSource, /removeConnection\(fromNodeId, toNodeId\)\s*\{[\s\S]*?findIndex[\s\S]*?splice[\s\S]*?graphics\?\.destroy\(\)[\s\S]*?updateParamPanels\(\)[\s\S]*?return true/);
assert.match(htmlSource, /\.generation-node-params-panel > \.generation-input-list\s*\{[\s\S]*?48px/);
assert.match(htmlSource, /\.generation-node-params-panel \.generation-input-item\s*\{[\s\S]*?width:\s*48px[\s\S]*?height:\s*48px/);
assert.match(htmlSource, /\.generation-node-params-panel \.generation-input-item:hover \.generation-input-index[\s\S]*?display:\s*none/);
assert.match(htmlSource, /\.generation-node-params-panel \.generation-input-item:hover \.generation-input-remove[\s\S]*?display:\s*inline-flex/);
assert.match(htmlSource, /\.generation-input-remove\s*\{[\s\S]*?width:\s*16px[\s\S]*?height:\s*16px[\s\S]*?background:\s*transparent/);
assert.match(htmlSource, /\.generation-input-remove svg\s*\{[\s\S]*?width:\s*16px[\s\S]*?height:\s*16px/);
assert.match(htmlSource, /\.generation-param-menu\s*\{[\s\S]*?background:\s*var\(--Panel-solid\)/);
assert.match(htmlSource, /\.generation-node-params-panel > \.generation-input-list:has\(\.generation-input-empty\)\s*\{[\s\S]*?display:\s*none/);
assert.match(htmlSource, /\.generation-node-params-panel\s*\{[\s\S]*?height:\s*auto/);
assert.match(htmlSource, /\.generation-prompt-box\s*\{[\s\S]*?min-height:\s*72px[\s\S]*?flex:\s*0 0 auto/);
assert.match(htmlSource, /\.canvas-node:has\(\.generation-param-menu\) \.canvas-gen-node-content\s*\{[\s\S]*?z-index:\s*4/);
assert.match(htmlSource, /\.text-node-params-panel\s*\{[\s\S]*?\.generation-node-params-panel\s*\{/);
assert.match(eventSource, /const paramsPanel = container\.querySelector\('\.text-node-params-panel'\)/);
assert.match(eventSource, /const generationPanel = container\.querySelector\('\.generation-node-params-panel'\)/);

const generationBodySource = source.match(/ {2}renderGenerationBody\(node\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
const panelSource = generationBodySource.slice(generationBodySource.indexOf('<div class="generation-node-params-panel">'));
assert.ok(panelSource.indexOf('<div class="generation-input-list">') < panelSource.indexOf('<div class="generation-prompt-box"'));
assert.ok(panelSource.indexOf('<div class="generation-prompt-box"') < panelSource.indexOf('<div class="generation-params-footer">'));

assert.match(source, /const GENERATION_SIZE_MAP = \{[\s\S]*?'1:1':[\s\S]*?'1024x1024'[\s\S]*?'4096x4096'[\s\S]*?'1:3':[\s\S]*?'512x1536'[\s\S]*?'1280x3840'/);
assert.match(source, /const GENERATION_RESOLUTION_LIMITS = \{[\s\S]*?'1K':\s*\{\s*longSide:\s*1536,\s*pixelLimit:\s*1572864\s*\}[\s\S]*?'4K':\s*\{\s*longSide:\s*3840,\s*pixelLimit:\s*8294400\s*\}/);
assert.match(constantsSource, /customRatioWidth:\s*3[\s\S]*?customRatioHeight:\s*4/);
assert.match(source, /calculateGenerationSize\(node/);
assert.match(source, /resolveAutomaticRatio/);
assert.match(source, /getGenerationPrompt\(node\)/);
assert.match(source, /loadGenerationImageDimensions\(node\)/);
assert.match(source, /resolveAutomaticGenerationRatio\(node\)/);
assert.match(controllerSource, /async runGeneration\(id\)[\s\S]*?await this\.nodeManager\.resolveAutomaticGenerationRatio\(node\)[\s\S]*?data\.status = 'generating'/);
assert.match(source, /ratioPartsFromDimensions\(width, height\)/);
assert.match(source, /fitGenerationRatioToFirstImage\(id\)/);
assert.match(source, /new Image\(\)[\s\S]*?naturalWidth[\s\S]*?naturalHeight/);
assert.match(source, /generation-ratio-icon[\s\S]*?--ratio-value/);
assert.match(source, /generation-fit-image/);
assert.match(source, /hasImageInput[\s\S]*?disabled title="请先连接图片节点"/);
assert.match(source, /data-key="customRatioWidth"[\s\S]*?data-key="customRatioHeight"/);
assert.match(source, /generation-custom-size-heading[\s\S]*?16倍数对齐/);
assert.match(htmlSource, /\.generation-param-menu-resolution\s*\{[\s\S]*?width:\s*368px/);
assert.match(htmlSource, /\.generation-menu-title\s*\{[\s\S]*?color:\s*var\(--Text-Main\)[\s\S]*?font-size:\s*14px[\s\S]*?line-height:\s*20px/);
assert.match(htmlSource, /\.generation-menu-segment\s*\{[\s\S]*?gap:\s*8px/);
assert.match(htmlSource, /\.generation-param-menu-resolution \.generation-menu-segment \.generation-param-option\s*\{[\s\S]*?height:\s*32px[\s\S]*?border:\s*1px solid var\(--Colors-Neutral-Neutral-Alpha-4\)[\s\S]*?font-size:\s*13px/);
assert.match(htmlSource, /\.generation-ratio-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(4,\s*80px\)/);
assert.match(htmlSource, /\.generation-ratio-option\s*\{[\s\S]*?width:\s*80px[\s\S]*?height:\s*56px/);
assert.match(htmlSource, /\.generation-ratio-option\.is-selected,[\s\S]*?border-color:\s*var\(--Colors-Neutral-Neutral-Alpha-4\)[\s\S]*?background:\s*var\(--Colors-Neutral-Neutral-3\)/);
assert.match(htmlSource, /\.generation-ratio-shape\s*\{[\s\S]*?aspect-ratio:\s*var\(--ratio-value\)/);
assert.match(htmlSource, /\.generation-param-toggle\s*\{[\s\S]*?width:\s*28px[\s\S]*?height:\s*16px/);
assert.match(htmlSource, /\.generation-param-toggle\.is-on\s*\{[\s\S]*?background:\s*var\(--Colors-Accent-Accent-9\)/);
assert.match(source, /<label><span>W<\/span><input[\s\S]*?<label><span>H<\/span><input/);

assert.match(source, /formatGenerationElapsed\(seconds\)/);
assert.match(source, /renderGenerationTile\(result, fallbackStatus, elapsed, index = 0, selected = false\)/);
assert.match(source, /generation-idle-shell[\s\S]*?双击可上传素材，可直接生成/);
assert.match(source, /generation-single-state/);
assert.match(source, /generation-time-badge/);
assert.match(source, /generation-multi-grid/);
assert.match(source, /else if \(data\.results\.length > 1\)[\s\S]*?const aspectRatio = this\.getGenerationDisplayRatio\(node\)[\s\S]*?generation-multi-grid[\s\S]*?renderGenerationTile\(result, data\.status, data\.elapsed, index, index === selectedIndex\)/);
assert.match(source, /generation-tile-generating[\s\S]*?generation-tile-success[\s\S]*?generation-tile-error/);
assert.match(resultSource, /openGenerationResult\(nodeId, resultIndex, trigger\)[\s\S]*?compare:\s*false/);
assert.match(eventSource, /generation-result-tile\.generation-tile-success\[data-result-index\][\s\S]*?lastGenerationResultPointerDown[\s\S]*?isDoubleClick[\s\S]*?openGenerationResult/);
const generationBodyMarkup = source.match(/ {2}renderGenerationBody\(node\) \{[\s\S]*?\n {2}\}/)?.[0] ?? '';
assert.doesNotMatch(generationBodyMarkup.slice(0, generationBodyMarkup.indexOf('generation-node-params-panel')), /generation-input-list|canvas-generate-button/);
assert.match(controllerSource, /data\.status = 'generating';[\s\S]*?data\.results = Array\.from\(\{ length: Math\.max\(1, Number\(data\.count\) \|\| 1\) \}, \(_, index\) => \(\{[\s\S]*?status: 'generating'[\s\S]*?this\.nodeManager\.applyGenerationRatio\(node\);[\s\S]*?this\.nodeManager\.refreshGenerationNode\(node\);/);
// [R8-stale] 原断言"data.results = payload.images.map(...)"已过期：该实现把成功项按数组
// 顺序压实、失败项追加到尾部，导致部分失败时瓦片顺序与原始 result.index 错位。
// 意图不变（finish 成功路径写入 results 并刷新节点），实现改为按 result.index 填定长槽位。
assert.match(controllerSource, /const successResults = payload\.images\.map\(\(image, position\) => \{[\s\S]*?status: 'success'[\s\S]*?nextResults\[result\.index\] = result;[\s\S]*?data\.results = nextResults;[\s\S]*?this\.nodeManager\.applyGenerationRatio\(node\);[\s\S]*?this\.nodeManager\.refreshGenerationNode\(node\);/);
assert.match(controllerSource, /recordGenerationFailure\(node, data, batchId, startedAt, error\)[\s\S]*?const resultCount = data\.results\.length \|\| Math\.max\(1, Number\(data\.count\) \|\| 1\)[\s\S]*?data\.results = Array\.from\(\{ length: resultCount \}, \(_, index\) => \{[\s\S]*?status: 'error'[\s\S]*?resultCount,/);
assert.doesNotMatch(source, /previewState|setGenerationPreview|GENERATION_PLACEHOLDER_IMAGES|generated-placeholders/);
assert.match(constantsSource, /const GENERATION_MIN_LONG_SIDE = 200;/);
assert.match(constantsSource, /const GENERATION_MIN_SHORT_SIDE = 160;/);
assert.match(source, /getGenerationImageMinWidth\(ratio\)[\s\S]*?GENERATION_MIN_LONG_SIDE \* Math\.min\(1, ratio\)[\s\S]*?GENERATION_MIN_SHORT_SIDE \* Math\.max\(1, ratio\)/);
assert.match(source, /getGenerationSingleMinWidth\(ratio\)[\s\S]*?return this\.getGenerationImageMinWidth\(ratio\)/);
assert.match(source, /getGenerationLayoutCount\(node\)[\s\S]*?node\.data\.results\?\.length \|\| Math\.max\(1, Number\(node\.data\.count\) \|\| 1\)/);
assert.match(source, /getGenerationMultiMinWidth\(node, ratio\)[\s\S]*?const minShortSide = rows > 1 \? 320 : GENERATION_MIN_SHORT_SIDE[\s\S]*?widthForHeight\(minShortSide\)[\s\S]*?widthForHeight\(GENERATION_MIN_LONG_SIDE\)/);
assert.match(source, /getGenerationHeight\(node, width, ratio, layout\)[\s\S]*?return 2 \+ rows \* \(tileWidth \/ ratio\) \+ \(rows - 1\) \* 8[\s\S]*?return width \/ ratio/);
assert.match(source, /const isMulti = this\.getGenerationLayoutCount\(node\) > 1;[\s\S]*?const ratio = this\.getGenerationDisplayRatio\(node\);[\s\S]*?const targetWidth = isMulti[\s\S]*?this\.getGenerationMultiMinWidth\(node, ratio\)[\s\S]*?: Math\.max\(this\.getGenerationSingleMinWidth\(ratio\), Number\(data\.generationDisplayWidth\) \|\| 0\)/);
assert.match(controllerSource, /data\.generationDisplayWidth = 0;[\s\S]*?data\.status = 'generating';/);
assert.match(source, /if \(isGeneration && node\.data\.status === 'generating' && this\.getGenerationLayoutCount\(node\) === 1\) node\.data\.generationDisplayWidth = newW;/);
assert.doesNotMatch(source, /Math\.max\(node\.data\.results\?\.length \|\| 0, Number\(node\.data\.count\) \|\| 1\)/);
assert.match(htmlSource, /\.generation-idle-shell\s*\{[\s\S]*?padding:\s*16px/);
assert.match(htmlSource, /\.generation-idle-inner\s*\{[\s\S]*?border:\s*1px dashed[\s\S]*?padding:\s*24px/);
assert.match(htmlSource, /\.generation-multi-grid\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)[\s\S]*?gap:\s*8px[\s\S]*?padding:\s*12px/);
assert.match(htmlSource, /\.generation-time-badge\.is-generating[\s\S]*?var\(--Colors-Accent-Accent-9\)/);
assert.match(htmlSource, /\.generation-time-badge\.is-complete[\s\S]*?var\(--Colors-Neutral-Neutral-12\)/);

assert.match(constantsSource, /const PREVIEW_TILE_SIZE = 180;/);
assert.match(constantsSource, /const PREVIEW_MIN_COLUMNS = 2;/);
assert.match(constantsSource, /preview:.*w: 512/);
assert.match(previewSource, /preview-node-title[\s\S]*?自定义列数[\s\S]*?preview-columns-stepper/);
assert.match(htmlSource, /\.preview-node-header\s*\{[\s\S]*?justify-content:\s*flex-start[\s\S]*?gap:\s*12px/);
assert.match(eventSource, /preview-columns-button'[\s\S]*?addEventListener\('pointerdown'[\s\S]*?isSelected\(id\)[\s\S]*?selectNode\(id, event\.shiftKey\)[\s\S]*?addEventListener\('click'/);
assert.match(previewSource, /PREVIEW_TILE_SIZE \* ratio[\s\S]*?PREVIEW_TILE_SIZE \/ ratio[\s\S]*?preview-image-media/);
assert.match(resultSource, /width: Math\.max\(1, Number\(result\.width\) \|\| resultWidth\)[\s\S]*?height: Math\.max\(1, Number\(result\.height\) \|\| resultHeight\)/);
assert.match(previewSource, /preview-image-elapsed/);
assert.match(source, /Math\.max\(PREVIEW_MIN_COLUMNS/);
assert.match(htmlSource, /\.preview-image-tile\s*\{[\s\S]*?width:\s*180px[\s\S]*?height:\s*180px[\s\S]*?border-radius:\s*12px/);
assert.match(htmlSource, /\.preview-image-media img\s*\{[\s\S]*?object-fit:\s*cover/);
assert.match(htmlSource, /\.preview-image-grid\s*\{[\s\S]*?overflow:\s*visible/);
assert.match(htmlSource, /\.preview-image-media\s*\{[\s\S]*?justify-content:\s*center[\s\S]*?\}/);
assert.match(htmlSource, /\.preview-columns-button,[\s\S]*?width:\s*28px[\s\S]*?height:\s*28px/);
assert.match(htmlSource, /\.preview-image-elapsed\s*\{[\s\S]*?background:\s*var\(--Colors-Neutral-Neutral-12\)[\s\S]*?color:\s*var\(--Text-White\)/);
assert.match(htmlSource, /\.preview-image-delete\s*\{[\s\S]*?align-items:\s*center[\s\S]*?justify-content:\s*center/);

assert.match(previewSource, /draggable="true" data-image-id/);
assert.match(source, /commitPreviewImageOrder\(id, grid\)/);
assert.match(eventSource, /tile\.addEventListener\('dragstart'/);
assert.match(eventSource, /previewGrid\?\.addEventListener\('dragover'/);
assert.match(source, /data-input-key="\$\{escapeHtml\(input\.key\)\}" data-input-kind="\$\{input\.kind\}" aria-label="\$\{escapeHtml\(input\.label\)\}"/);
assert.match(source, /showInputTextPreview\(item\)/);
assert.match(source, /generation-input-text-preview/);
assert.match(source, /generation-input-text-preview-content/);
assert.match(source, /document\.body\.appendChild\(preview\)/);
assert.match(source, /hideInputTextPreview\(\)[\s\S]*?this\.inputTextPreview\?\.remove\(\)/);
assert.match(source, /preview\.classList\.toggle\('is-below', showBelow\)/);
assert.match(source, /--preview-arrow-left/);
assert.match(eventSource, /list\.addEventListener\('pointerover'[\s\S]*?data-input-kind="text"[\s\S]*?showInputTextPreview\(item\)[\s\S]*?list\.addEventListener\('pointerout'[\s\S]*?hideInputTextPreview/);
assert.match(htmlSource, /\.generation-input-text-preview\s*\{[\s\S]*?position:\s*fixed[\s\S]*?width:\s*max-content[\s\S]*?max-width:\s*240px[\s\S]*?background:\s*var\(--Panel-solid\)[\s\S]*?pointer-events:\s*none/);
assert.doesNotMatch(htmlSource.match(/\.generation-input-text-preview\s*\{[^}]*\}/)?.[0] || '', /overflow:\s*hidden/);
assert.match(htmlSource, /\.generation-input-text-preview-content\s*\{[\s\S]*?max-height:\s*90px[\s\S]*?overflow:\s*hidden/);
assert.match(htmlSource, /\.generation-input-text-preview::before,[\s\S]*?\.generation-input-text-preview::after[\s\S]*?border:\s*6px solid transparent/);
assert.match(source, /const showBelow = rect\.top - preview\.offsetHeight - 10 < 8[\s\S]*?classList\.toggle\('is-below', showBelow\)[\s\S]*?showBelow \? rect\.bottom \+ 10 : rect\.top - preview\.offsetHeight - 10[\s\S]*?--preview-arrow-left/);
assert.match(htmlSource, /\.generation-input-text-preview\.is-below::before,[\s\S]*?border-bottom-color:\s*var\(--Colors-Neutral-Neutral-Alpha-4\)[\s\S]*?border-bottom-color:\s*var\(--Panel-solid\)/);
assert.match(source, /<img src="\$\{escapeHtml\(input\.value\)\}" alt="" draggable="false"/);
assert.match(source, /commitGenerationInputOrder\(id, list\)[\s\S]*?node\.data\.inputOrder = nextOrder/);
assert.match(source, /Number\(a\.kind === 'image'\) - Number\(b\.kind === 'image'\) \|\| a\.position - b\.position/);
assert.match(eventSource, /const bindInputSorting = \(panel\)[\s\S]*?list\.addEventListener\('pointerdown'[\s\S]*?event\.target\.closest\('\.generation-input-item'\)/);
assert.match(eventSource, /Math\.hypot[\s\S]*?list\.insertBefore\(item, dropBefore\)[\s\S]*?commitGenerationInputOrder/);
assert.match(eventSource, /document\.addEventListener\('pointermove', move, true\)[\s\S]*?bindInputSorting\(paramsPanel\)[\s\S]*?bindInputSorting\(generationPanel\)/);
assert.doesNotMatch(source, /item\.setPointerCapture|item\.addEventListener\('pointermove', move\)/);
assert.doesNotMatch(source, /generation-input-item\[draggable="true"\][\s\S]*?dragstart/);
assert.doesNotMatch(source, /TEXT_INPUT_PREVIEW_LIMIT|GENERATION_INPUT_PREVIEW_LIMIT|generation-input-more/);
assert.match(htmlSource, /\.generation-input-list\s*\{[\s\S]*?overflow-x:\s*auto[\s\S]*?scrollbar-width:\s*thin/);
assert.match(htmlSource, /\.text-node-params-panel \.text-node-input-list\s*\{[\s\S]*?align-items:\s*center[\s\S]*?padding:\s*4px 0 0 0[\s\S]*?box-sizing:\s*border-box/);
assert.match(htmlSource, /\.generation-node-params-panel > \.generation-input-list\s*\{[\s\S]*?align-items:\s*center[\s\S]*?padding:\s*4px 0 0 0[\s\S]*?box-sizing:\s*border-box/);
assert.match(htmlSource, /\.generation-input-preview\s*\{[\s\S]*?pointer-events:\s*none/);
assert.match(htmlSource, /\.generation-input-item\.is-drop-before::before[\s\S]*?background:\s*var\(--Colors-Accent-Accent-9\)/);
assert.match(htmlSource, /\.preview-image-tile\.is-drop-before::before[\s\S]*?background:\s*var\(--Colors-Accent-Accent-9\)/);
assert.match(eventSource, /image\.addEventListener\('error'/);
assert.match(htmlSource, /\.preview-image-tile\.is-error[\s\S]*?\.preview-image-error/);

assert.match(eventSource, /preview-image-tile[\s\S]*?addEventListener\('pointerdown'[\s\S]*?this\.nm\.selectNode\(id, event\.shiftKey\)/);
assert.doesNotMatch(source, /createGenerationNodeFromPreview|droppedOutsideNode|previewImageDragging/);
assert.match(eventSource, /draggingTile\.dataset\.dropAccepted = 'true'/);
// 输入列表排序提交：断言"pointerup 落在列表内 → 提交排序顺序"这一**行为**仍在。
//
// 为什么参数放宽为 (?:list|currentList)：§5.2 修掉了"闭包捕获的 list 在拖拽中被
// refreshNode 换掉、从已脱离文档的列表提交排序"的缺陷 —— 现在按 id 现查当前容器内的
// currentList 再提交。放宽只针对**实参名**，不放松行为要求：仍必须发生在同一 finish
// 分支内、仍必须调用 commitGenerationInputOrder。
// 反例已验证：把 commitGenerationInputOrder 改名，本断言仍为 false（未被削弱成恒真）。
assert.match(eventSource, /const droppedInside = finishEvent\.type === 'pointerup'[\s\S]*?commitGenerationInputOrder\(id, (?:list|currentList)\)/);

console.log('generation node state, parameters, ratio sizing, menus, input sorting, and preview image organization are wired');

// 生成结果瓦片「悬停元数据 / 删除」契约门禁
//
// [7.1 门禁升级] 原实现全部是「读源码文本，看瓦片模板串里有没有某个标记」——
// 只要 `data-result-index` 这几个字还在文件里就通过，哪怕瓦片根本不再按索引渲染、
// 删除最后一张不再把节点复位为 idle、或空闲尺寸计算被改成忽略图片比例。
//
// 现在能跑起来的部分改为**真跑**（import NodeManager，最小桩驱动）：
//   1) renderGenerationTile：三种状态的 markup 必须真的产出来，且成功瓦片带正确索引与分辨率；
//   2) removeGenerationResult：删到最后一张必须复位为 idle 并清空结果，多张时只删对应索引；
//   3) getIdleGenerationSize：空闲节点尺寸必须按图片比例计算，且不低于最小宽度。
//
// 仍保留文本断言的部分（本质约束）：
//   - main.js / canvas.html / NodeEventHandler.js 的事件绑定与样式不产出可在 Node 下断言的值
//     （main.js 模块加载即访问 window，事件绑定需要真实 DOM）；
//   - GenerationLog / ImageLightbox 的删除确认弹层是 DOM 组件，其 markup 断言见
//     check-modal-and-lightbox.mjs 的渲染产物断言，这里只保留跨文件接线的文本确认。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// renderGenerationTile 会读 readSetting('showGenerationTime')。Node 下没有 localStorage，
// 不补一个空实现的话，settingsStore 会把 "ReferenceError: localStorage is not defined"
// 打进日志，run-all-checks 会因此把本脚本判红（即使退出码是 0）。
globalThis.localStorage = globalThis.localStorage || {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

import { NodeManager } from '../src/NodeManager.js';
import { IMAGE_GENERATION_TYPE, NODE_W } from '../src/constants.js';

const here = dirname(fileURLToPath(import.meta.url));

// renderGenerationTile 走 inlineIcon → themeInlineSvg → DOMParser，Node 下没有 DOMParser。
// 图标内容不是本契约关心的东西（本契约关心瓦片结构与索引），桩成固定标记即可。
const manager = Object.create(NodeManager.prototype);
manager.inlineIcon = (name) => `<svg data-icon="${name}"></svg>`;
manager.nodes = new Map();
manager.state = { connectionManager: { connections: [] } };
// removeGenerationResult 末尾会刷新节点 DOM 与记历史，两者都需要真实 DOM，桩掉。
manager.refreshGenerationNode = () => {};
manager.applyGenerationRatio = () => {};
manager.scheduleHistory = () => {};

// ---------------------------------------------------------------------------
// 1) 行为面：瓦片 markup 必须按状态真的渲染出来
// ---------------------------------------------------------------------------
const successTile = manager.renderGenerationTile(
  { status: 'success', url: '/api/assets/a.png', width: 800, height: 600, elapsed: 3 },
  'success', 3, 2, true,
);
assert.match(successTile, /generation-tile-success/, 'success result must render a success tile');
assert.match(successTile, /is-selected/, 'the selected flag must mark the tile');
assert.match(successTile, /data-result-index="2"/, 'tile and its controls must carry the result index');
assert.match(successTile, /generation-result-resolution">800 × 600</, 'success tile must show the measured resolution');
assert.match(successTile, /generation-result-delete[\s\S]*?data-result-index="2"/, 'delete button must target the same result index');
assert.match(successTile, /data-icon="template-delete"/, 'delete button must use the shared delete icon');

const generatingTile = manager.renderGenerationTile({ status: 'generating' }, 'generating', 1, 0, false);
assert.match(generatingTile, /generation-tile-generating/, 'in-progress result must render a generating tile');
assert.doesNotMatch(generatingTile, /generation-result-delete/, 'a generating tile must not offer deletion');

const errorTile = manager.renderGenerationTile({ status: 'error', error: '上游超时' }, 'error', 0, 1, false);
assert.match(errorTile, /generation-tile-error/, 'failed result must render an error tile');
assert.match(errorTile, /上游超时/, 'error tile must surface the upstream error');

// 索引必须随参数变化，而不是写死 —— 这是"按瓦片索引删除"成立的前提。
const otherTile = manager.renderGenerationTile({ status: 'success', url: '/api/assets/b.png' }, 'success', 0, 5, false);
assert.match(otherTile, /data-result-index="5"/, 'result index must come from the render argument');
assert.doesNotMatch(otherTile, /is-selected/, 'an unselected tile must not be marked selected');

// ---------------------------------------------------------------------------
// 2) 行为面：删除结果必须按张数走不同分支
// ---------------------------------------------------------------------------
const node = {
  id: 7,
  type: IMAGE_GENERATION_TYPE,
  w: 640,
  h: 480,
  data: {
    status: 'success',
    results: [
      { status: 'success', url: '/a' },
      { status: 'success', url: '/b' },
      { status: 'success', url: '/c' },
    ],
    selectedResultIndex: 2,
  },
};
manager.nodes.set(7, node);

// 越界索引必须被忽略（否则会删错或抛错）
manager.removeGenerationResult(7, 9);
assert.equal(node.data.results.length, 3, 'an out-of-range index must not remove anything');
manager.removeGenerationResult(7, -1);
assert.equal(node.data.results.length, 3, 'a negative index must not remove anything');

// 多张时只删指定索引，并修正选中索引
manager.removeGenerationResult(7, 0);
assert.deepEqual(node.data.results.map((result) => result.url), ['/b', '/c'], 'only the addressed result must be removed');
assert.equal(node.data.status, 'success', 'status must stay success while results remain');
assert.equal(node.data.selectedResultIndex, 1, 'a selection after the removed index must shift down');

// 删到最后一张：节点必须回到 idle，结果清空，尺寸回到默认
node.data.results = [{ status: 'success', url: '/b' }];
node.data.selectedResultIndex = 0;
node.data.localReferences = ['/local'];
node.data.inputOrder = ['local:0'];
manager.removeGenerationResult(7, 0);
assert.equal(node.data.status, 'idle', 'removing the last result must return the node to idle');
assert.deepEqual(node.data.results, [], 'removing the last result must clear the results');
assert.equal(node.data.selectedResultIndex, -1, 'selection must reset when no results remain');
assert.deepEqual(node.data.localReferences, [], 'local references must be cleared with the last result');
assert.deepEqual(node.data.inputOrder, [], 'input order must be cleared with the last result');
assert.equal(node.w, NODE_W, 'node width must return to the default when idle');

// 不存在的节点必须安全返回
assert.doesNotThrow(() => manager.removeGenerationResult(999, 0), 'removing from a missing node must not throw');

// ---------------------------------------------------------------------------
// 3) 行为面：空闲节点尺寸必须按图片比例计算
// ---------------------------------------------------------------------------
const size = manager.getIdleGenerationSize(800, 600);
assert.equal(size.ratio, 800 / 600, 'idle size must preserve the image ratio');
assert.ok(size.width >= 300, 'idle width must not shrink below the node default');
assert.equal(size.height, size.width / size.ratio, 'idle height must follow the ratio');

// 极宽的图：宽度必须抬到满足最小高度的值（短边约束），而不是停留在默认宽度
const wide = manager.getIdleGenerationSize(3000, 1000);
assert.ok(wide.width > 300, 'a very wide image must widen the node so the short side stays readable');
assert.equal(wide.height, wide.width / wide.ratio, 'the widened node must keep the image ratio');

// ---------------------------------------------------------------------------
// 4) 结构面：派生节点 / 事件绑定 / 删除链路不产出可在 Node 下断言的值，保留文本断言
// ---------------------------------------------------------------------------
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const eventHandler = readFileSync(join(here, '..', 'src', 'NodeEventHandler.js'), 'utf8');
const generationLog = readFileSync(join(here, '..', 'src', 'GenerationLog.js'), 'utf8');
const imageLightbox = readFileSync(join(here, '..', 'src', 'ImageLightbox.js'), 'utf8');
const main = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const html = readFileSync(join(here, '..', 'canvas.html'), 'utf8');

const derivedSource = source.slice(source.indexOf('  async createPreviewDerivedNode'), source.indexOf('  async handlePreviewImageAction'));
assert.notEqual(derivedSource.indexOf('async createPreviewDerivedNode'), -1, 'createPreviewDerivedNode must exist');
const rerunSource = derivedSource.slice(derivedSource.indexOf('      if (rerun || savedResult)'), derivedSource.indexOf('      } else {'));

assert.match(derivedSource, /const rerun = mode === 'rerun'[\s\S]*?createNode\(IMAGE_GENERATION_TYPE/);
assert.match(rerunSource, /getGenerationSettings[\s\S]*?reconcilePlatformData[\s\S]*?data\.prompt = meta\.prompt \|\| ''/);
assert.doesNotMatch(rerunSource, /data\.image/);
assert.match(derivedSource, /getIdleGenerationSize\(imageWidth, imageHeight\)[\s\S]*?node\.w = imageSize\.width[\s\S]*?node\.h = imageSize\.height/);
assert.match(derivedSource, /mode === 'img2img'[\s\S]*?createNode\(IMAGE_GENERATION_TYPE, position\.x \+ node\.w \+ 80, position\.y\)[\s\S]*?createConnection\(nodeId, selectedId\)/);
assert.match(source, /action === 'rerun'[\s\S]*?createPreviewDerivedNode\(image, 'rerun'\)[\s\S]*?action === 'img2img'[\s\S]*?createPreviewDerivedNode\(image, 'img2img'[\s\S]*?action === 'send'[\s\S]*?createPreviewDerivedNode\(image, 'send'/);
assert.match(source, /if \(this\.state\.onDeleteImage\) return this\.state\.onDeleteImage\(image\)/);
assert.match(readFileSync(join(here, '..', 'src', 'GenerationResultManager.js'), 'utf8'), /logId: result\.logId[\s\S]*?logOutputId: result\.logId \? result\.id/);

// 多结果时保持可读最小宽度：按节点类型分派，而不是一个写死的 512。
assert.match(source, /const minW = isPreviewNode\(node\)[\s\S]*?this\.getGenerationLayoutCount\(node\) > 1[\s\S]*?node\.minW \|\| NODE_W/);

// 删除按钮与分辨率回显的事件绑定在 NodeEventHandler（统一事件路由）。
assert.match(eventHandler, /querySelectorAll\('\.generation-result-delete'\)[\s\S]*?removeGenerationResult\(id, Number\(button\.dataset\.resultIndex\)\)/);
assert.match(eventHandler, /querySelectorAll\('\.generation-tile-success img'\)[\s\S]*?naturalWidth[\s\S]*?naturalHeight/);
assert.match(eventHandler, /closest\('\.generation-tile-success, \.generation-idle-preview'\)\?\.classList\.add\('is-drag-source'\)/);

// 悬停时才显示分辨率与删除按钮（样式面，Node 无法 import 样式表）。
assert.match(html, /\.generation-result-resolution[\s\S]*?display:\s*none/);
assert.match(html, /\.generation-tile-success:hover \.generation-result-resolution[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.generation-tile-success:hover \.generation-time-badge[\s\S]*?display:\s*none/);
assert.match(html, /\.generation-tile-success:hover \.generation-result-delete[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.canvas-node\.dragging \.generation-tile-success\.is-drag-source \.generation-result-resolution[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.canvas-node\.dragging \.generation-tile-success\.is-drag-source \.generation-time-badge[\s\S]*?display:\s*none/);

// 删除确认弹层与全链路删除（main.js 在 Node 下不可 import，保留文本断言）。
assert.match(generationLog, /彻底删除/);
assert.match(generationLog, /prompt-delete-popover[\s\S]*?confirm-delete-log[\s\S]*?cancel-delete-confirmation/);
assert.match(generationLog, /onDeleteImage[\s\S]*?onDeleteLog/);
assert.match(generationLog, /await this\.onDeleteLog\?\.\(log\)/);
assert.match(generationLog, /await this\.onDeleteImage\?\.\(context\.image\)/);
assert.match(imageLightbox, /彻底删除/);
assert.match(imageLightbox, /prompt-delete-popover[\s\S]*?confirm-delete[\s\S]*?cancel-delete-confirmation/);
assert.match(imageLightbox, /showDeleteConfirmation\(button\)[\s\S]*?hideDeleteConfirmation\(\)[\s\S]*?runAction\('delete'/);
assert.doesNotMatch(imageLightbox, /window\.confirm/);
assert.match(main, /function localAssetParts\(url\)/);
assert.match(main, /async function deleteImageEverywhere\(image\)[\s\S]*?state\.generationLogs[\s\S]*?removePreviewImage[\s\S]*?removeGenerationResult[\s\S]*?method: 'DELETE'/);
assert.match(main, /async function deleteLogEverywhere\(log\)[\s\S]*?deleteImageEverywhere/);

console.log('generation result hover metadata and deletion are wired（瓦片渲染/删除行为断言 + 事件绑定文本断言）');

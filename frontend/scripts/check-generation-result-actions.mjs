import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', 'src', 'NodeManager.js'), 'utf8');
const generationLog = readFileSync(join(here, '..', 'src', 'GenerationLog.js'), 'utf8');
const imageLightbox = readFileSync(join(here, '..', 'src', 'ImageLightbox.js'), 'utf8');
const main = readFileSync(join(here, '..', 'src', 'main.js'), 'utf8');
const html = readFileSync(join(here, '..', 'canvas.html'), 'utf8');
// [R8-stale] 生成结果瓦片的 DOM 事件绑定已从 NodeManager.js 迁入 NodeEventHandler.js
// （统一事件路由），删除按钮的点击处理在 NodeEventHandler.js:135-141。
const eventHandler = readFileSync(join(here, '..', 'src', 'NodeEventHandler.js'), 'utf8');

// [R8-stale] 原断言签名无第 5 参已过期：renderGenerationTile 新增 selected = false
// （NodeManager.js:2622），用于多图网格的选中态瓦片渲染（:2636 is-selected class）。
assert.match(source, /renderGenerationTile\(result, fallbackStatus, elapsed, index = 0, selected = false\)/);
assert.match(source, /generation-result-resolution[\s\S]*?data-result-index="\$\{index\}"/);
assert.match(source, /generation-result-delete[\s\S]*?data-result-index="\$\{index\}"/);
assert.match(source, /inlineIcon\('template-delete'\)/);
const derivedSource = source.slice(source.indexOf('  async createPreviewDerivedNode'), source.indexOf('  async handlePreviewImageAction'));
// [R8-stale] 原切片边界 `if (rerun)` 已过期：设置应用分支现合并 savedResult 场景
// （split/send/img2img 复用同一路径，NodeManager.js:1983 `if (rerun || savedResult)`）。
const rerunSource = derivedSource.slice(derivedSource.indexOf('      if (rerun || savedResult)'), derivedSource.indexOf('      } else {'));
// [R8-stale] 原断言 createNode('generation') 已过期：节点类型字面量已提取为
// constants.js 的 IMAGE_GENERATION_TYPE 常量（NodeManager.js:12 导入，:1979 使用）。
assert.match(derivedSource, /const rerun = mode === 'rerun'[\s\S]*?createNode\(IMAGE_GENERATION_TYPE/);
assert.match(rerunSource, /getGenerationSettings[\s\S]*?reconcilePlatformData[\s\S]*?data\.prompt = meta\.prompt \|\| ''/);
assert.doesNotMatch(rerunSource, /data\.image/);
assert.match(derivedSource, /getIdleGenerationSize\(imageWidth, imageHeight\)[\s\S]*?node\.w = imageSize\.width[\s\S]*?node\.h = imageSize\.height/);
// [R8-stale] 原断言 createNode('generation', position.x + node.w + 80, ...) 已过期：
// img2img 目标节点同样改用 IMAGE_GENERATION_TYPE 常量（NodeManager.js:2018）。
assert.match(derivedSource, /mode === 'img2img'[\s\S]*?createNode\(IMAGE_GENERATION_TYPE, position\.x \+ node\.w \+ 80, position\.y\)[\s\S]*?createConnection\(nodeId, selectedId\)/);
assert.match(source, /getIdleGenerationSize\(imageWidth, imageHeight, currentWidth = NODE_W\)[\s\S]*?getGenerationImageMinWidth\(ratio\)[\s\S]*?Number\(currentWidth\) \|\| NODE_W/);
assert.match(source, /action === 'rerun'[\s\S]*?createPreviewDerivedNode\(image, 'rerun'\)[\s\S]*?action === 'img2img'[\s\S]*?createPreviewDerivedNode\(image, 'img2img'[\s\S]*?action === 'send'[\s\S]*?createPreviewDerivedNode\(image, 'send'/);
assert.match(source, /if \(this\.state\.onDeleteImage\) return this\.state\.onDeleteImage\(image\)/);
assert.match(source, /logId: result\.logId[\s\S]*?logOutputId: result\.logId \? result\.id/);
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
assert.match(source, /removeGenerationResult\(id, index\)[\s\S]*?data\.results\.length <= 1[\s\S]*?data\.status = 'idle'[\s\S]*?data\.results = \[\][\s\S]*?data\.results\.splice\(index, 1\)/);
// [R8-stale] 原断言锚定 NodeManager.js 内 querySelectorAll('.generation-result-delete')
// 点击绑定已过期：事件绑定迁入 NodeEventHandler.js:135-141（经 this.nm 委托回
// removeGenerationResult）。意图不变：删除按钮按瓦片索引删除对应结果。
assert.match(eventHandler, /querySelectorAll\('\.generation-result-delete'\)[\s\S]*?removeGenerationResult\(id, Number\(button\.dataset\.resultIndex\)\)/);
// [R8-stale] 原断言锚定 NodeManager.js 内 .generation-tile-success img 的分辨率
// 回显已过期：图片加载回调迁入 NodeEventHandler.js:258-261（经 image.naturalWidth/
// naturalHeight 更新 data-result-index 对应瓦片的分辨率角标）。意图不变。
assert.match(eventHandler, /querySelectorAll\('\.generation-tile-success img'\)[\s\S]*?naturalWidth[\s\S]*?naturalHeight/);
assert.match(html, /\.generation-result-resolution[\s\S]*?display:\s*none/);
assert.match(html, /\.generation-tile-success:hover \.generation-result-resolution[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.generation-tile-success:hover \.generation-time-badge[\s\S]*?display:\s*none/);
assert.match(html, /\.generation-tile-success:hover \.generation-result-delete[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.canvas-node\.dragging \.generation-tile-success\.is-drag-source \.generation-result-resolution[\s\S]*?display:\s*inline-flex/);
assert.match(html, /\.canvas-node\.dragging \.generation-tile-success\.is-drag-source \.generation-time-badge[\s\S]*?display:\s*none/);
// [R8-stale] 原断言锚定 NodeManager.js 的拖拽源标记已过期：pointerdown 处理迁入
// NodeEventHandler.js:747（按住结果瓦片/空闲预览拖出时加 is-drag-source 标记）。
assert.match(eventHandler, /closest\('\.generation-tile-success, \.generation-idle-preview'\)\?\.classList\.add\('is-drag-source'\)/);
// [R8-stale] 原断言 `minW = ... results?.length > 1 ? 512 ... node.minW || NODE_W` 已过期：
// 最小宽度计算演进为按节点类型分派（NodeManager.js:3339-3347）——预览节点多图用
// getPreviewWidth(PREVIEW_MIN_COLUMNS)（512 兜底），生成节点按 ratio 与输出布局
// （getGenerationLayoutCount > 1 → 多列最小宽）计算，其余回落 node.minW || NODE_W。
// 意图不变：多结果时保持 512px 可读最小宽度。
assert.match(source, /const minW = isPreviewNode\(node\)[\s\S]*?this\.getGenerationLayoutCount\(node\) > 1[\s\S]*?node\.minW \|\| NODE_W/);

console.log('generation result hover metadata and deletion are wired');

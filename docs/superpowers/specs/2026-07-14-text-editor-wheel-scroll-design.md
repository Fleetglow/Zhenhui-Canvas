# 文本编辑态滚轮滚动设计

日期：2026-07-14

## 目标

文本节点双击进入编辑状态后，在文本内容区域使用滚轮时上下滚动节点文本，不再缩放画布。退出编辑状态后，节点上的滚轮继续缩放画布。

## 根因

main.js 在 document 捕获阶段监听 wheel。当前 handleCanvasWheel() 将所有 .canvas-node 都视为画布缩放目标，并立即调用 preventDefault()，导致 .canvas-text-editor 已有的 overflow: auto 无法执行浏览器原生滚动。

## 方案

在画布滚轮目标判断中排除编辑态文本区域：

- 当事件目标位于 .canvas-node.text-editing .canvas-text-editor 内时，不进入画布缩放逻辑。
- 不调用 preventDefault()，让浏览器原生滚动 .canvas-text-editor。
- 非编辑态文本节点、其他节点和画布区域维持现有缩放行为。
- 不在 NodeManager 中增加手动 scrollTop 逻辑，避免重复实现浏览器原生能力。

## 验证

- 增加回归检查，确认编辑态文本区域会绕过画布滚轮缩放。
- 运行相关画布交互检查。
- 运行 npm run build。
- 浏览器手动验证：编辑态滚动文本，非编辑态缩放画布。

## 影响范围

仅修改画布滚轮目标判断及对应回归检查，不改变节点编辑、拖动、缩放或文本存储逻辑。

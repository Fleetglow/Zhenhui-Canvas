# 生成节点 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有 DOM/SVG 画布中完成生成节点六状态、本地模拟生成、参数浮层、输入来源分类序号、上方左对齐菜单、比例自适应和等比 resize。

**Architecture:** 继续由 `NodeManager` 统一持有节点数据和 DOM 渲染，使用一个带默认值补齐的 generation data 模型驱动六种状态，不复制节点类型。连接来源从 `ConnectionManager.connections` 派生；参数菜单和生成计时器均由 `NodeManager` 管理，生成结果使用本地 CSS 占位视觉。

**Tech Stack:** 原生 JavaScript、CSS、DOM/SVG、PixiJS 连接层、Node.js 静态回归脚本、Vite

## Global Constraints

- 不接入真实生成接口，不增加第三方依赖。
- 生成节点初始尺寸为 300×200；运行时按比例调整，成功或失败不二次跳变。
- 生成节点 resize 按当前参数比例等比缩放，其他节点保持自由缩放。
- 文本与图片来源分别从 1 连续编号，编号表示序号而非数量。
- 参数菜单显示在按钮正上方并与按钮左边缘对齐；同时只打开一个。
- 运行按钮复用 `primary-bubble-effect`。
- 使用项目 CSS 设计变量，不写死主题颜色。
- `.cache/` 不纳入版本控制。

---

### Task 1: 生成节点回归检查

**Files:**
- Create: `mace-canvas/frontend/scripts/check-generation-node.mjs`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Consumes: `NodeManager.js`、`ConnectionManager.js`、`index.html` 源码文本。
- Produces: 针对 generation 默认数据、六状态、计时器、输入序号、菜单定位、比例 resize 和主题变量的静态断言。

- [ ] **Step 1: 写入失败检查**

```javascript
assert.match(nodeManagerSource, /GENERATION_DEFAULTS/);
assert.match(nodeManagerSource, /getGenerationInputs\(node\)/);
assert.match(nodeManagerSource, /runGeneration\(id\)/);
assert.match(nodeManagerSource, /generationTimers = new Map\(\)/);
assert.match(nodeManagerSource, /getGenerationRatio\(node\)/);
assert.match(nodeManagerSource, /node\.type === 'generation'[\s\S]*?newH = newW \/ ratio/);
assert.match(htmlSource, /\.generation-node-params-panel[\s\S]*?width:\s*640px/);
assert.match(htmlSource, /\.generation-param-menu[\s\S]*?bottom:\s*calc\(100% \+ 8px\)[\s\S]*?left:\s*0/);
```

- [ ] **Step 2: 运行检查确认 RED**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs`

Expected: FAIL，首个缺失符号为 `GENERATION_DEFAULTS` 或 generation 参数浮层选择器。

- [ ] **Step 3: 保留检查作为后续任务的验收门**

每完成一个实现任务都重新运行同一脚本，直到所有断言通过。

### Task 2: 默认数据与比例尺寸工具

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Produces: `GENERATION_DEFAULTS`、`ensureGenerationData(node)`、`getGenerationRatio(node)`、`applyGenerationRatio(node, options)`。

- [ ] **Step 1: 定义默认数据**

```javascript
const GENERATION_DEFAULTS = {
  platform: 'APIQIK 主站',
  model: 'gpt-image-2',
  count: 1,
  quality: '自动',
  resolution: '2K',
  ratio: '16:9',
  fitImage: false,
  customWidth: 1024,
  customHeight: 1024,
  alignTo16: true,
  elapsed: 0,
  results: [],
  error: '',
};
```

- [ ] **Step 2: 创建节点时补齐 generation 数据和更小的最小尺寸**

生成节点使用 `minW: 180`、`minH: 120`，旧节点通过 `ensureGenerationData` 合并默认字段。

- [ ] **Step 3: 实现比例解析与尺寸应用**

`自动` 返回当前宽高比；自定义返回 `customWidth / customHeight`；其他值解析 `W:H`。参数改变保留宽度计算高度，运行前应用一次，结果阶段不重复应用。

- [ ] **Step 4: 运行生成节点检查**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs`

Expected: 默认数据和比例工具相关断言 PASS，其余仍 FAIL。

### Task 3: 六状态与本地模拟生成

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Produces: `renderGenerationBody(node)`、`refreshGenerationNode(node)`、`runGeneration(id)`、`clearGenerationTimer(id)`。

- [ ] **Step 1: 将 generation 与 img2img 渲染分派到统一方法**

`idle` 渲染虚线占位区；`generating` 渲染 1、2 或 4 个加载结果格；`success` 渲染同数量结果；`error` 渲染错误文案。耗时徽标随状态切换样式。

- [ ] **Step 2: 实现本地模拟流程**

运行时清理旧 timer、重置错误和结果、应用当前比例、进入 `generating`，每 100ms 更新耗时，固定约 1200ms 后写入稳定结果数组并进入 `success`。

- [ ] **Step 3: 删除节点与重新运行时清理 timer**

`deleteNode` 调用 `clearGenerationTimer(id)`，重新运行先清理旧 timer。

- [ ] **Step 4: 运行生成节点检查**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs`

Expected: 六状态、数量布局、模拟流程与 timer 清理断言 PASS。

### Task 4: 参数浮层与输入来源分类序号

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Modify: `mace-canvas/frontend/src/ConnectionManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Produces: `getGenerationInputs(node)`、`renderGenerationInputs(node)`；连接变化调用 `nodeManager.updateParamPanels()`。

- [ ] **Step 1: 渲染选中节点参数浮层**

浮层包含来源缩略项、可编辑提示词、提示词 resize、平台/模型/分辨率/数量按钮、翻译、优化和运行按钮。

- [ ] **Step 2: 按连接稳定顺序生成来源项**

遍历 `connections.filter(conn => conn.toNodeId === node.id)`，文本类型和图片类型分别维护计数器，输出 `文本 1`、`图片 1`、`文本 2`、`图片 2`。

- [ ] **Step 3: 连接创建和删除后刷新浮层**

`createConnection` 和 `removeConnectionsForNode` 完成后调用 `this.state.nodeManager?.updateParamPanels()`。

- [ ] **Step 4: 运行生成节点与连接检查**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs && node scripts/check-connections.mjs`

Expected: 两个脚本均 PASS。

### Task 5: 四类上方左对齐菜单

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Modify: `mace-canvas/frontend/index.html`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Produces: `openGenerationMenu` 状态、`toggleGenerationMenu(id, menu)`、`closeGenerationMenu()`、`setGenerationOption(id, key, value)`。

- [ ] **Step 1: 渲染平台、模型、数量和分辨率菜单**

平台选项为 APIQIK 主站、柏拉图AI、Pixel API、65535、APIMART、Tellme API；模型为 gpt-image-2、gpt-image-1、kling-omni-image；数量为 1、2、4；分辨率包含质量、清晰度、比例、自定义尺寸和开关。

- [ ] **Step 2: 绑定菜单开关和选项更新**

普通单选后关闭；分辨率多项设置保持菜单打开。再次点击当前按钮、点击菜单外、取消选中时关闭。

- [ ] **Step 3: 比例参数变化立即更新节点高度**

`ratio`、`customWidth`、`customHeight` 变化后调用 `applyGenerationRatio(node)`；数量只改变内部网格。

- [ ] **Step 4: 运行生成节点检查**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs`

Expected: 菜单、数据更新、定位规则和摘要断言 PASS。

### Task 6: generation 专用等比 resize

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Consumes: `getGenerationRatio(node)`。
- Produces: `updateResize` 中 generation/img2img 的等比分支。

- [ ] **Step 1: 记录 resize 起始比例**

`startResize` 对生成节点保存当前参数比例，避免拖动过程中因 DOM 变化改变比例。

- [ ] **Step 2: 等比计算宽高**

生成节点以横向变化计算 `newW`，使用 `newH = newW / ratio`，再同时满足 `minW` 和 `minH`；其他节点保留原有自由 resize。

- [ ] **Step 3: 运行生成节点和交互检查**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs && node scripts/check-canvas-interactions.mjs`

Expected: 两个脚本均 PASS。

### Task 7: Figma 样式和主题变量

**Files:**
- Modify: `mace-canvas/frontend/index.html`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

**Interfaces:**
- Produces: `.generation-node-*`、`.generation-param-*`、状态网格、耗时徽标、菜单和浮层样式。

- [ ] **Step 1: 添加节点状态样式**

使用 `var(--Panel-default)`、Neutral/Accent/Error 变量、`var(--Radius-12)` 和 `var(--Radius-8)`，不写死主题色。

- [ ] **Step 2: 添加 640px 参数浮层和菜单定位**

浮层宽度 640px、padding 12px、gap 8px；菜单 `position: absolute; bottom: calc(100% + 8px); left: 0;`。

- [ ] **Step 3: 保证参数浮层交互不触发节点拖拽**

浮层和菜单使用合适的 `pointer-events`、`z-index`，事件绑定中对交互元素停止传播。

- [ ] **Step 4: 运行生成节点检查**

Run: `cd mace-canvas/frontend && node scripts/check-generation-node.mjs`

Expected: 所有 generation 静态断言 PASS。

### Task 8: 全量验证

**Files:**
- Verify only.

**Interfaces:**
- Produces: 构建和回归证据。

- [ ] **Step 1: 运行静态回归脚本**

```powershell
node scripts/check-generation-node.mjs
node scripts/check-dom-node-rendering.mjs
node scripts/check-canvas-interactions.mjs
node scripts/check-connections.mjs
node scripts/check-node-delete.mjs
node scripts/check-text-node-style.mjs
```

Expected: 每个脚本 exit 0。

- [ ] **Step 2: 运行构建和 diff 检查**

```powershell
npm run build
git diff --check
```

Expected: 两个命令 exit 0。

- [ ] **Step 3: 浏览器验证 `http://127.0.0.1:3004/`**

检查选中浮层显示/隐藏、四菜单上方左对齐、文本/图片独立序号、1/2/4 张布局、16:9/1:1/2:3 自动尺寸、等比 resize、成功后不跳尺寸，以及拖动/连接/缩放未回归。

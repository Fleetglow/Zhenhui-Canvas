# 生成节点六状态视觉重构 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 Figma `1253:5043` 完整还原生成节点的未生成、单张生成中/成功/失败、多张生成中/结果六种状态。

**Architecture:** 继续由 `NodeManager.renderGenerationBody` 按 `status` 和 `count` 渲染，不复制节点类型。节点主体只负责状态内容，输入来源与运行入口保留在参数浮层；单图运行态以 300px 为基准，多图运行态切换为 512px 两列布局。

**Tech Stack:** 原生 JavaScript、CSS、DOM、Node.js 静态回归脚本、Vite

---

### Task 1: 六状态回归门

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 添加失败断言**

断言 idle 使用 `generation-idle-shell` 和 Figma 文案；单图状态使用独立 Badge；多图使用 `generation-multi-grid`、独立 tile 状态；主体不含输入来源条和运行按钮；多图运行尺寸为 512px。

- [ ] **Step 2: 运行确认 RED**

Run: `rtk node scripts/check-generation-node.mjs`
Expected: FAIL，首个缺失选择器为 `generation-idle-shell` 或 `generation-multi-grid`。

### Task 2: 状态 DOM

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 新增时间格式化**

`formatGenerationElapsed(seconds)` 输出 `0s`、`1m 56s` 等 Badge 文案。

- [ ] **Step 2: 渲染独立结果项**

`renderGenerationTile(result, fallbackStatus, elapsed)` 按 generating/success/error 渲染 loading、图片/占位和错误；每项拥有独立 Badge。

- [ ] **Step 3: 重写主体状态**

idle 仅渲染虚线占位；count=1 渲染单图状态；count>1 渲染 2/4 个 tile。移除主体输入来源条和生成按钮，参数浮层保持不变。

- [ ] **Step 4: 运行检查确认 DOM GREEN**

Run: `rtk node scripts/check-generation-node.mjs`
Expected: DOM 相关断言 PASS。

### Task 3: 尺寸状态机

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 运行时应用单图/多图尺寸**

`applyGenerationRatio` 在 count=1 时宽 300px；count>1 时宽 512px。高度由单图内容或两列 tile 比例计算，最小 200px。

- [ ] **Step 2: 状态流转保留尺寸**

`runGeneration` 在 status 设为 generating 后应用尺寸；成功只替换结果数据，不再次计算外框。

- [ ] **Step 3: resize 保持布局规则**

idle 自由 resize，运行态按比例 resize；多图保持两列，卡片宽度随外框同步变化。

- [ ] **Step 4: 运行检查确认尺寸 GREEN**

Run: `rtk node scripts/check-generation-node.mjs && rtk node scripts/check-canvas-interactions.mjs`
Expected: exit 0。

### Task 4: Figma CSS

**Files:**
- Modify: `mace-canvas/frontend/index.html`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 未生成态**

外框 16px padding；虚线区填满、8px 圆角、24px padding、32px 图标、12px 文案。

- [ ] **Step 2: 单图生成中/成功/失败**

生成中 Accent/3，32px loading，右上 Accent Badge；成功铺满结果图并使用深色 Badge；失败居中 Error/10 文本并使用深色 Badge。

- [ ] **Step 3: 多图状态**

外框 12px padding、8px gap、两列；tile 圆角 12px、边框 Neutral Alpha/4、按比例计算高度。

- [ ] **Step 4: 运行检查确认 CSS GREEN**

Run: `rtk node scripts/check-generation-node.mjs && rtk node scripts/check-theme-support.mjs`
Expected: exit 0。

### Task 5: 验证和文档

**Files:**
- Modify: `mace-canvas/docs/DEVLOG.zh-CN.md`
- Modify: `mace-canvas/docs/AGENT_HANDOVER.zh-CN.md`

- [ ] **Step 1: 运行临时专项验证**

在系统临时目录创建 `hermes-verify-*.mjs`，检查六状态 DOM、单图/多图尺寸和 Figma 样式，执行后删除。

- [ ] **Step 2: 运行构建和相关回归**

Run: `rtk node --check src/NodeManager.js && rtk node scripts/check-generation-node.mjs && rtk node scripts/check-theme-support.mjs && rtk node scripts/check-dom-node-rendering.mjs && rtk node scripts/check-canvas-interactions.mjs && rtk node scripts/check-connections.mjs && rtk npm run build && rtk git diff --check`
Expected: exit 0。

- [ ] **Step 3: 浏览器视觉复核**

在 3004 服务创建生成节点，检查 idle、单图生成中/成功和多图 512px 布局，无控制台错误。

- [ ] **Step 4: 更新日志和交接**

记录 Figma `1253:5043` 六状态结构、尺寸规则和验证结果。

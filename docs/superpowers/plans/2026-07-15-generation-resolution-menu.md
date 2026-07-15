# 生成节点分辨率菜单 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按 Figma `305:9790` 重做生成节点分辨率菜单，并实现预设比例、适配首张图片、自定义比例、1K/2K/4K 与自定义尺寸联动。

**Architecture:** 继续由 `NodeManager` 持有 generation 数据和菜单 DOM。预设比例使用 Cat Canvas 固定尺寸表，自定义比例及 21:9/9:21 使用最长边与像素上限公式计算；比例图标由 CSS 根据比例绘制，不引入 SVG 资源或第三方依赖。

**Tech Stack:** 原生 JavaScript、CSS、DOM、Node.js 静态回归脚本、Vite

---

### Task 1: 回归检查

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 添加失败断言**

检查 `GENERATION_SIZE_MAP`、`GENERATION_RESOLUTION_LIMITS`、`customRatioWidth/Height`、`calculateGenerationSize`、`fitGenerationRatioToFirstImage`、比例图标与 Figma 网格样式。

- [ ] **Step 2: 确认 RED**

Run: `rtk node scripts/check-generation-node.mjs`
Expected: FAIL，提示缺少尺寸表或新方法。

### Task 2: 尺寸模型与计算

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 增加数据字段和固定尺寸表**

默认数据增加 `customRatioWidth`、`customRatioHeight`，预设比例尺寸沿用 Cat Canvas 的 1K/2K/4K 表。

- [ ] **Step 2: 实现动态尺寸计算**

自定义比例、21:9、9:21 使用 `RES_LONG_SIDE` 和 `RES_PIXEL_LIMIT`，开启对齐时向下取 16 倍数，最小边 64。

- [ ] **Step 3: 选择比例或清晰度时同步尺寸**

比例变化同步比例输入并更新 W/H；清晰度变化只重新计算 W/H；手动 W/H 不反向修改比例。

- [ ] **Step 4: 确认 GREEN**

Run: `rtk node scripts/check-generation-node.mjs`
Expected: 逻辑断言 PASS。

### Task 3: 适配首张图片

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 从 generation 输入中找到第一张有效图片**

按连接稳定顺序读取第一个 image 输入，使用已有图片 URL。

- [ ] **Step 2: 读取 naturalWidth/naturalHeight 并近似比例**

比例分子分母最大为 21；成功后写入自定义比例并重新计算尺寸，失败或无图时保持旧值。

- [ ] **Step 3: 确认 GREEN**

Run: `rtk node scripts/check-generation-node.mjs`
Expected: 适配图片断言 PASS。

### Task 4: Figma 菜单视觉

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js`
- Modify: `mace-canvas/frontend/index.html`
- Test: `mace-canvas/frontend/scripts/check-generation-node.mjs`

- [ ] **Step 1: 比例项改为 80×56 卡片**

每项包含 16×16 图标区和比例文字，比例矩形由 CSS `aspect-ratio` 绘制。

- [ ] **Step 2: 增加适配图片与自定义比例行**

适配图片为普通按钮；右侧使用两个 number 输入和冒号分隔。

- [ ] **Step 3: 自定义尺寸区对齐 Figma**

标题同行显示 16 倍数开关，下方显示 W/H 输入。

- [ ] **Step 4: 确认 GREEN**

Run: `rtk node scripts/check-generation-node.mjs`
Expected: 所有新旧断言 PASS。

### Task 5: 全量验证

**Files:**
- Verify only.

- [ ] **Step 1: 运行静态检查**

Run: `rtk node scripts/check-generation-node.mjs && rtk node scripts/check-theme-support.mjs && rtk node scripts/check-dom-node-rendering.mjs && rtk node scripts/check-canvas-interactions.mjs && rtk node scripts/check-connections.mjs && rtk node scripts/check-node-delete.mjs && rtk node scripts/check-text-node-style.mjs`
Expected: 全部 exit 0。

- [ ] **Step 2: 运行语法、构建与 diff 检查**

Run: `rtk node --check src/NodeManager.js && rtk npm run build && rtk git diff --check`
Expected: 全部 exit 0。

- [ ] **Step 3: 浏览器验证**

验证比例图标、预设尺寸、自定义比例、适配首图、1K/2K/4K、16 倍数开关、亮暗主题和菜单层级。

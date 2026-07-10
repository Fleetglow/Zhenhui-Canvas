# 模板分组横向滚动导航 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为溢出的模板分组 tabs 增加可发现、可操作且能保持位置的横向滚动导航。

**Architecture:** 在现有分类栏外增加滚动容器和覆盖式左右按钮，显示状态从 DOM 滚动尺寸实时计算。继续使用原生事件委托，复用已有箭头图标，并把横向位置纳入现有滚动保存机制。

**Tech Stack:** 原生 JavaScript、CSS、DOM 事件委托、Node.js 静态与方法级回归、Vite。

## Global Constraints

- “管理分组”按钮保持固定，不参与滚动。
- 分组 tabs 不换行，不显示原生滚动条。
- 不新增图标文件或第三方依赖。
- 中文搜索输入行为不得回归。
- Git 提交使用中文，不推送远程仓库。

---

### Task 1: 分组横向滚动导航

**Files:**
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Consumes: `.prompt-template-categories`、`template-chevron-down`、`captureScrollPositions()`、`addGroup()`。
- Produces: `updateCategoryScrollControls()`、`scrollCategories(direction)`、`ensureCategoryVisible(groupId)`、`handleCategoryWheel(event)`。

- [ ] **Step 1: 写入失败检查**

```js
assert.match(component, /prompt-category-scroller/);
assert.match(component, /data-action="scroll-categories"[^>]*data-direction="-1"/);
assert.match(component, /data-action="scroll-categories"[^>]*data-direction="1"/);
assert.match(component, /updateCategoryScrollControls\(\)/);
assert.match(component, /ensureCategoryVisible\(groupId\)/);
assert.match(component, /handleCategoryWheel\(event\)/);
assert.match(component, /categoryScroll:\s*this\.root\.querySelector\('\.prompt-template-categories'\)\?\.scrollLeft/);
assert.match(css, /\.prompt-category-scroll-button/);
assert.match(css, /\.prompt-category-scroller\.can-scroll-right/);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，提示缺少 `prompt-category-scroller` 或滚动方法。

- [ ] **Step 3: 实现滚动结构与事件**

分类行渲染为滚动容器、左右按钮和 tabs；构造函数增加捕获阶段 `scroll`、非 passive `wheel` 和 `resize` 监听。点击箭头调用：

```js
categories.scrollBy({ left: direction * categories.clientWidth * 0.7, behavior: 'smooth' });
```

- [ ] **Step 4: 实现位置与可见性同步**

`captureScrollPositions()` 保存 `categoryScroll`，`restoreScrollPositions()` 恢复后调用 `updateCategoryScrollControls()`。`ensureCategoryVisible(groupId)` 使用 `scrollIntoView({ block: 'nearest', inline: 'nearest' })`，新增分组通过 `pendingCategoryId` 执行一次滚入。

- [ ] **Step 5: 添加覆盖式箭头与渐隐样式**

`.prompt-category-scroller` 使用相对定位和 `min-width: 0`；左右按钮绝对定位在两端，默认不可见，仅在 `can-scroll-left/right` 时启用。按钮背景使用面板色到透明的渐变，箭头通过旋转 `template-chevron-down` 表示方向。

- [ ] **Step 6: 扩展方法级回归**

使用简单 DOM harness 验证：无溢出时按钮隐藏；滚动中间时两侧显示；箭头按 70% 可视宽度调用 `scrollBy`；滚轮修改 `scrollLeft` 并阻止默认纵向滚动。

- [ ] **Step 7: 完整验证并提交**

```bash
rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates
rtk node "mace-canvas/frontend/scripts/check-text-node-style.mjs"
rtk node "mace-canvas/frontend/scripts/check-theme-support.mjs"
rtk npm.cmd --prefix "mace-canvas/frontend" run build
rtk git diff --check
rtk git add mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
rtk git commit -m "增加分组横向滚动导航"
```

Expected: 所有检查退出码为 0，服务仍可访问，提交不推送。

# 提示词模板网格卡片 Hover 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为网格模板卡片增加 Figma Hover 状态和快捷操作，并用用户提供的 SVG 替换眼睛、列表、网格和返回图标。

**Architecture:** 延续现有模板字符串和事件委托。卡片同时渲染默认文案、图片蒙层和快捷操作区，CSS 使用 `:hover` 与 `:focus-within` 切换；快捷按钮携带模板 ID，现有复制与应用方法接收指定模板，避免改变当前选中状态。

**Tech Stack:** Vanilla JavaScript ES modules、CSS3、内联 SVG、Node.js `assert`、Vite 5。

## Global Constraints

- Hover 背景和 `6px` 外层高亮均使用 `var(--Colors-Neutral-Neutral-Alpha-3)`。
- 卡片继续保持 `200 × 200px`，图片区域保持 `200 × 150px`。
- 蒙层显示用户提供的眼睛图标和“查看详情”。
- 底部显示复制、追加、替换按钮；点击按钮不进入详情。
- 使用 `F:\Users\Desktop\新建文件夹` 中的四个 SVG，不增加依赖或外部资源。
- SVG 固定颜色改为主题变量，由现有 `icon()` 转为 `currentColor`。

---

### Task 1: 替换四个模板图标

**Files:**
- Modify: `mace-canvas/frontend/src/icons.js`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Produces: `template-eye`, `template-list-view`, `template-grid-view`, `template-back`

- [ ] **Step 1: 写失败检查**

```js
for (const icon of ['eye', 'list-view', 'grid-view', 'back']) {
  assert.ok(icons.includes(`"template-${icon}"`));
}
assert.match(icons, /"template-eye":[\s\S]{0,3000}var\(--Colors-Neutral-Neutral-12/);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 缺少 `template-eye` 或 `template-back`，或图标路径仍是旧实现。

- [ ] **Step 3: 替换图标内容**

读取以下文件的完整 SVG 路径并写入 `icons.js`：

```text
F:\Users\Desktop\新建文件夹\icon_眼睛.svg
F:\Users\Desktop\新建文件夹\icon_列表视图.svg
F:\Users\Desktop\新建文件夹\icon_网格视图.svg
F:\Users\Desktop\新建文件夹\icon_返回.svg
```

删除透明白色背景 `rect`；把 `fill="#1C2024"` 替换为 `fill="var(--Colors-Neutral-Neutral-12, #1C2024)"`。

- [ ] **Step 4: 运行检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 输出 `prompt template UI checks passed`。

### Task 2: 渲染 Hover 蒙层和快捷操作

**Files:**
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Produces: `.prompt-template-grid-overlay`
- Produces: `.prompt-template-grid-actions`
- Changes: `copyTemplateContent(templateId?)`
- Changes: `applyTemplate(mode, templateId?)`

- [ ] **Step 1: 写卡片结构失败检查**

```js
const grid = gridLibrary.renderTemplateGrid();
assert.match(grid, /prompt-template-grid-overlay[\s\S]*template-eye[\s\S]*查看详情/);
assert.match(grid, /prompt-template-grid-actions/);
for (const action of ['copy-template', 'apply-template']) assert.ok(grid.includes(`data-action="${action}"`));
assert.match(grid, /data-template-id=/);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 网格卡片缺少蒙层和快捷操作结构。

- [ ] **Step 3: 扩展网格卡片模板**

每张模板卡片保留外层 `button`，图片区域增加蒙层：

```html
<span class="prompt-template-grid-overlay">
  ${this.icon('eye')}<span>查看详情</span>
</span>
```

默认文案后增加快捷操作区：

```html
<span class="prompt-template-grid-actions">
  <button type="button" data-action="copy-template" data-template-id="${template.id}">复制</button>
  <button type="button" data-action="apply-template" data-mode="append" data-template-id="${template.id}">追加</button>
  <button type="button" data-action="apply-template" data-mode="replace" data-template-id="${template.id}">替换</button>
</span>
```

若嵌套按钮不合法，则把卡片外层改为带 `role="button"`、`tabindex="0"` 的容器，并保留事件委托和键盘激活。

- [ ] **Step 4: 让快捷操作使用指定模板**

```js
copyTemplateContent(templateId = this.ui.selectedTemplateId) {
  const template = this.state.templates.find((item) => item.id === templateId);
  // 保留现有复制逻辑
}

applyTemplate(mode, templateId = this.ui.selectedTemplateId) {
  const template = this.state.templates.find((item) => item.id === templateId);
  // 保留现有应用逻辑
}
```

`handleClick()` 从 `button.dataset.templateId` 传入方法；快捷操作分支调用 `event.stopPropagation()`。

- [ ] **Step 5: 运行检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 输出 `prompt template UI checks passed`。

### Task 3: 实现 Figma Hover 样式

**Files:**
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Consumes: `.prompt-template-grid-card`, `.prompt-template-grid-overlay`, `.prompt-template-grid-copy`, `.prompt-template-grid-actions`

- [ ] **Step 1: 写样式失败检查**

```js
assert.match(css, /\.prompt-template-grid-card:hover[\s\S]{0,300}var\(--Colors-Neutral-Neutral-Alpha-3\)/);
assert.match(css, /box-shadow:\s*0 0 0 6px var\(--Colors-Neutral-Neutral-Alpha-3\)/);
assert.match(css, /\.prompt-template-grid-overlay\s*\{/);
assert.match(css, /\.prompt-template-grid-actions\s*\{/);
assert.match(css, /\.prompt-template-grid-card:hover \.prompt-template-grid-copy[\s\S]{0,100}display:\s*none/);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 缺少 Hover 样式。

- [ ] **Step 3: 实现 Hover 和焦点状态**

```css
.prompt-template-grid-card:hover,
.prompt-template-grid-card:focus-within {
  background: var(--Colors-Neutral-Neutral-Alpha-3);
  box-shadow: 0 0 0 6px var(--Colors-Neutral-Neutral-Alpha-3);
}

.prompt-template-grid-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  background: rgba(0, 5, 29, .45);
  color: var(--Text-White);
  opacity: 0;
}

.prompt-template-grid-actions { display: none; height: 40px; align-items: center; justify-content: center; gap: 8px; }
.prompt-template-grid-card:hover .prompt-template-grid-overlay,
.prompt-template-grid-card:focus-within .prompt-template-grid-overlay { opacity: 1; }
.prompt-template-grid-card:hover .prompt-template-grid-copy,
.prompt-template-grid-card:focus-within .prompt-template-grid-copy { display: none; }
.prompt-template-grid-card:hover .prompt-template-grid-actions,
.prompt-template-grid-card:focus-within .prompt-template-grid-actions { display: flex; }
```

图片区域设为 `position: relative`；蒙层仅覆盖 `150px` 图片区域。快捷按钮复用现有按钮颜色和圆角。

- [ ] **Step 4: 运行完整验证**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run test:templates; npm run build`

Expected: 模板检查通过，Vite 构建退出码为 `0`。

### Task 4: 浏览器验证

**Files:**
- Verify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Verify: `mace-canvas/frontend/src/prompt-template-library.css`

- [ ] **Step 1: 启动开发服务器**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run dev -- --host 127.0.0.1`

- [ ] **Step 2: 对照 Figma 验证**

确认 Hover 背景、6px 高亮、图片蒙层、眼睛图标、“查看详情”和底部三个按钮与节点 `1107:3821` 一致。

- [ ] **Step 3: 验证交互**

点击蒙层进入详情；复制、追加、替换不进入详情；键盘聚焦显示相同状态；网格、列表和返回按钮使用提供的图标。

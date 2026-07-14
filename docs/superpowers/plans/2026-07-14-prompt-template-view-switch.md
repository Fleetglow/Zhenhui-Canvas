# 提示词模板库网格与列表视图切换实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为提示词模板库增加符合 Figma 的网格视图和搜索框后视图切换按钮，并跨页面刷新保存用户上次选择。

**Architecture:** 延续现有原生 JavaScript 单组件与事件委托结构。`PromptTemplateLibrary` 维护 `grid/list` UI 状态，使用 `localStorage` 读写偏好，根据状态渲染网格工作区或现有列表详情工作区；CSS 负责两种布局和卡片视觉，不修改模板数据层。

**Tech Stack:** Vanilla JavaScript ES modules、HTML 模板字符串、CSS3、浏览器 `localStorage`、Node.js `assert` 检查脚本、Vite 5。

## Global Constraints

- 首次使用默认网格视图，之后恢复浏览器本地保存的合法偏好。
- 本地存储读取或写入失败时静默退化，不阻断模板库。
- 不增加依赖、不修改后端、不改造模板数据持久化。
- 网格卡片按 Figma 使用 `200 × 200px` 基准尺寸，上部图片区域为 `200 × 150px`。
- 搜索框后使用 `36 × 36px` 切换按钮，图标和无障碍标签表示目标视图。
- 保留现有列表、详情、新建、编辑、删除、复制、追加和替换行为。

---

## 文件结构

- 修改 `mace-canvas/frontend/src/PromptTemplateLibrary.js`：视图偏好、工具栏、网格默认/详情/编辑三状态渲染、切换和返回事件。
- 修改 `mace-canvas/frontend/src/prompt-template-library.css`：工具栏、切换按钮、网格容器、网格详情和编辑全宽页、卡片和响应式规则。
- 修改 `mace-canvas/frontend/src/icons.js`：增加列表与网格内联 SVG 图标。
- 修改 `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`：视图状态、持久化、三状态结构和样式回归检查。

### Task 1: 视图偏好与切换状态

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs:19-26,173-190`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js:18-76,84-99,651-743`

**Interfaces:**
- Produces: `readViewMode(): 'grid' | 'list'`
- Produces: `setViewMode(mode: 'grid' | 'list'): void`
- Produces: `this.ui.viewMode: 'grid' | 'list'`
- Storage key: `mace-prompt-template-view`

- [ ] **Step 1: 写视图偏好失败检查**

在检查脚本的 harness 中加入 `viewMode: 'grid'`，并构造可替换的本地存储验证读取、非法值回退、写入异常退化：

```js
const preferenceLibrary = Object.create(PromptTemplateLibrary.prototype);
let storedView = null;
preferenceLibrary.storage = {
  getItem: () => storedView,
  setItem: (_, value) => { storedView = value; },
};
assert.equal(preferenceLibrary.readViewMode(), 'grid');
storedView = 'list';
assert.equal(preferenceLibrary.readViewMode(), 'list');
storedView = 'unknown';
assert.equal(preferenceLibrary.readViewMode(), 'grid');
preferenceLibrary.ui = { viewMode: 'grid' };
preferenceLibrary.setViewMode('list');
assert.equal(preferenceLibrary.ui.viewMode, 'list');
assert.equal(storedView, 'list');
preferenceLibrary.storage.setItem = () => { throw new Error('blocked'); };
preferenceLibrary.setViewMode('grid');
assert.equal(preferenceLibrary.ui.viewMode, 'grid');
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，`readViewMode` 或 `setViewMode` 尚不存在。

- [ ] **Step 3: 最小实现偏好读写**

在模块顶部增加常量，在构造函数中注入浏览器存储并初始化 UI：

```js
const VIEW_MODE_STORAGE_KEY = 'mace-prompt-template-view';

constructor({ icons, onApplyPrompt }) {
  this.icons = icons;
  this.onApplyPrompt = onApplyPrompt;
  this.storage = window.localStorage;
  this.state = createPromptTemplateState();
  this.ui = {
    groupId: 'all',
    query: '',
    viewMode: this.readViewMode(),
```

增加两个方法：

```js
readViewMode() {
  try {
    const value = this.storage?.getItem(VIEW_MODE_STORAGE_KEY);
    return value === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

setViewMode(mode) {
  this.ui.viewMode = mode === 'list' ? 'list' : 'grid';
  try {
    this.storage?.setItem(VIEW_MODE_STORAGE_KEY, this.ui.viewMode);
  } catch {}
}
```

`open()` 不重置 `viewMode`。

- [ ] **Step 4: 接入切换事件**

在 `handleClick()` 的分类处理前加入：

```js
if (action === 'toggle-template-view') {
  this.setViewMode(this.ui.viewMode === 'grid' ? 'list' : 'grid');
  return this.render();
}
```

- [ ] **Step 5: 运行检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 输出 `prompt template ui checks passed`。

### Task 2: 工具栏按钮与网格三状态渲染

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs:19-26,37-65,135-140`
- Modify: `mace-canvas/frontend/src/icons.js:29-32`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js:94-122,297-435,593-605`

**Interfaces:**
- Consumes: `this.ui.viewMode`, `this.ui.mode`
- Produces: `renderWorkspace(): string`
- Produces: `renderTemplateGrid(): string`
- Produces: `renderGridDetail(): string`
- Produces: `renderGridForm(): string`
- Produces icons: `template-list-view`, `template-grid-view`

- [ ] **Step 1: 写工具栏和网格失败检查**

在图标检查数组加入 `list-view` 和 `grid-view`，并加入：

```js
const gridLibrary = createLibraryHarness();
gridLibrary.ui.viewMode = 'grid';
gridLibrary.state.templates[0].image = 'data:image/png;base64,Z3JpZA==';
const gridDialog = gridLibrary.renderMainDialog();
assert.match(gridDialog, /prompt-template-toolbar/);
assert.match(gridDialog, /data-action="toggle-template-view"/);
assert.match(gridDialog, /aria-label="切换到列表视图"/);
assert.match(gridDialog, /prompt-template-grid/);
assert.match(gridDialog, /data-action="new-template"/);
assert.match(gridDialog, /data-action="select-template"/);
assert.match(gridDialog, /prompt-template-grid-image/);

gridLibrary.ui.viewMode = 'list';
const listDialog = gridLibrary.renderMainDialog();
assert.match(listDialog, /aria-label="切换到网格视图"/);
assert.match(listDialog, /prompt-template-list-pane/);
assert.match(listDialog, /prompt-template-detail/);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，缺少图标、工具栏或网格结构。

- [ ] **Step 3: 增加内联 SVG 图标**

在 `icons.js` 的模板图标对象中增加使用 `currentColor` 主题变量的 16px 图标：

```js
"template-list-view": "<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M3 4H13M3 8H13M3 12H13\" stroke=\"var(--Colors-Neutral-Neutral-12)\" stroke-linecap=\"round\"/></svg>",
"template-grid-view": "<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" fill=\"none\" xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M2.5 2.5H6.5V6.5H2.5V2.5ZM9.5 2.5H13.5V6.5H9.5V2.5ZM2.5 9.5H6.5V13.5H2.5V9.5ZM9.5 9.5H13.5V13.5H9.5V9.5Z\" stroke=\"var(--Colors-Neutral-Neutral-12)\"/></svg>",
```

- [ ] **Step 4: 渲染搜索工具栏与动态按钮**

把独立搜索标签替换为：

```js
const targetView = this.ui.viewMode === 'grid' ? '列表' : '网格';
const viewIcon = this.ui.viewMode === 'grid' ? 'list-view' : 'grid-view';
```

```html
<div class="prompt-template-toolbar">
  <label class="prompt-template-search">
    ${this.icon('search')}
    <input data-role="template-search" value="${escapeHtml(this.ui.query)}" placeholder="搜索内容" aria-label="搜索模板" data-autofocus />
  </label>
  <button class="prompt-template-view-toggle" type="button" data-action="toggle-template-view" aria-label="切换到${targetView}视图" title="切换到${targetView}视图">${this.icon(viewIcon)}</button>
</div>
```

- [ ] **Step 5: 增加工作区和网格三状态渲染方法**

`renderMainDialog()` 使用：

```js
${this.renderWorkspace()}
```

增加：

```js
renderWorkspace() {
  if (this.ui.viewMode === 'grid') {
    if (this.ui.mode === 'detail' && !this.ui.selectedTemplateId) return this.renderTemplateGrid();
    if (this.ui.mode === 'detail') return this.renderGridDetail();
    return this.renderGridForm();
  }
  return `
    <div class="prompt-template-workspace">
      ${this.renderTemplateList()}
      <main class="prompt-template-detail">${this.ui.mode === 'detail' ? this.renderDetailPane() : this.renderTemplateForm()}</main>
    </div>
  `;
}

renderTemplateGrid() {
  const templates = this.visibleTemplates();
  const addCard = this.ui.query ? '' : `
    <button type="button" class="prompt-template-grid-card is-new" data-action="new-template">
      <span class="prompt-template-grid-new-image">${this.icon('add')}</span>
      <strong>新增模板</strong>
    </button>
  `;
  const cards = templates.map((template) => `
    <button type="button" class="prompt-template-grid-card" data-action="select-template" data-template-id="${template.id}">
      <span class="prompt-template-grid-image${template.image ? ' has-image' : ''}">${template.image ? `<img src="${escapeHtml(template.image)}" alt="" />` : ''}</span>
      <span class="prompt-template-grid-copy">
        <strong>${escapeHtml(template.name)}</strong>
        <span>${escapeHtml(template.content)}</span>
      </span>
    </button>
  `).join('');
  return `<div class="prompt-template-grid">${addCard}${cards || '<div class="prompt-template-empty-list">暂无匹配模板</div>'}</div>`;
}

renderGridDetail() {
  return `
    <div class="prompt-template-grid-page">
      <button type="button" class="prompt-template-back-button" data-action="back-to-grid">
        ${this.icon('back')} 返回
      </button>
      <div class="prompt-template-detail-card">${this.renderDetailPane()}</div>
    </div>
  `;
}

renderGridForm() {
  return `
    <div class="prompt-template-grid-page">
      <button type="button" class="prompt-template-back-button" data-action="cancel-template-form">
        ${this.icon('back')} 返回
      </button>
      <div class="prompt-template-form-card">${this.renderTemplateForm()}</div>
    </div>
  `;
}
```

- [ ] **Step 6: 让网格卡片进入网格详情状态**

在 `select-template` 分支中保留模板选择和 `mode = 'detail'`，删除原先的网格切换列表代码：

```js
} else if (action === 'select-template') {
  this.ui.selectedTemplateId = button.dataset.templateId;
  this.ui.mode = 'detail';
  this.ui.templateDraft = null;
```

网格视图下会通过 `renderWorkspace()` 条件判断进入网格详情状态，复用现有详情内容。

- [ ] **Step 7: 增加网格返回事件**

在 `handleClick()` 增加返回网格卡片操作：

```js
if (action === 'back-to-grid') {
  this.ui.selectedTemplateId = null;
  this.ui.mode = 'detail';
  return this.render();
}
```

已有的 `cancel-template-form` 会清空选中并返回；编辑时清空 `editingTemplateId` 即可返回详情，新建时清空 `selectedTemplateId` 返回卡片。

- [ ] **Step 8: 更新搜索时的局部渲染**

把 `handleInput()` 中固定列表 HTML 改为：

```js
const current = this.root.querySelector('.prompt-template-workspace, .prompt-template-grid, .prompt-template-grid-page');
if (!current) return;
current.outerHTML = this.renderWorkspace();
```

继续避免调用完整 `render()`，确保中文输入法组合输入不被中断。

- [ ] **Step 9: 运行检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 输出 `prompt template ui checks passed`。

### Task 3: 网格详情和编辑全宽样式

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs:54-95`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css:71-84,124-136,194-260`

**Interfaces:**
- Consumes classes: `.prompt-template-toolbar`, `.prompt-template-view-toggle`, `.prompt-template-grid`, `.prompt-template-grid-card`, `.prompt-template-grid-page`, `.prompt-template-back-button`, `.prompt-template-detail-card`, `.prompt-template-form-card`
- Produces: Figma 对齐的工具栏、`200 × 200px` 卡片、`150px` 图片区域、全宽详情和表单页

- [ ] **Step 1: 写样式失败检查**

加入工具栏、网格、全宽页面和返回按钮检查：

```js
assert.match(css, /\.prompt-template-toolbar\s*\{[^}]*display:\s*flex[^}]*gap:\s*10px/s);
assert.match(css, /\.prompt-template-search\s*\{[^}]*flex:\s*1/s);
assert.match(css, /\.prompt-template-view-toggle\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/s);
assert.match(css, /\.prompt-template-grid\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fill,\s*minmax\(200px,\s*1fr\)\)[^}]*gap:\s*16px/s);
assert.match(css, /\.prompt-template-grid-card\s*\{[^}]*height:\s*200px/s);
assert.match(css, /\.prompt-template-grid-image\s*\{[^}]*height:\s*150px/s);
assert.match(css, /\.prompt-template-grid-image img\s*\{[^}]*object-fit:\s*cover/s);
assert.match(css, /\.prompt-template-grid-page\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
assert.match(css, /\.prompt-template-back-button\s*\{/s);
assert.match(css, /\.prompt-template-detail-card\s*\{/s);
assert.match(css, /\.prompt-template-form-card\s*\{/s);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，网格样式尚不存在。

- [ ] **Step 3: 实现工具栏和切换按钮样式**

```css
.prompt-template-toolbar { display: flex; align-items: center; gap: 10px; }
.prompt-template-search { flex: 1; min-width: 0; height: 40px; display: flex; align-items: center; gap: 12px; padding: 0 16px; background: var(--Panel-default); border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4); border-radius: var(--Radius-8); }
.prompt-template-view-toggle { width: 36px; height: 36px; flex: 0 0 36px; padding: 0; border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4); border-radius: var(--Radius-8); background: var(--Panel-default); color: var(--Text-Main); cursor: pointer; display: grid; place-items: center; }
.prompt-template-view-toggle:hover { background: var(--Colors-Neutral-Neutral-Alpha-3); }
```

- [ ] **Step 4: 实现网格和卡片样式**

```css
.prompt-template-grid { flex: 1; min-height: 0; padding: 16px; overflow-y: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); grid-auto-rows: 200px; align-content: start; gap: 16px; background: var(--Panel-default); border-radius: var(--Radius-8); }
.prompt-template-grid-card { width: 100%; min-width: 0; height: 200px; padding: 0; overflow: hidden; border: 0; border-radius: var(--Radius-8); background: transparent; color: var(--Text-Main); text-align: left; cursor: pointer; display: flex; flex-direction: column; gap: 8px; }
.prompt-template-grid-image { width: 100%; height: 150px; flex: 0 0 150px; overflow: hidden; border-radius: var(--Radius-8); background: var(--Colors-Neutral-Neutral-Alpha-3); display: block; }
.prompt-template-grid-image img { width: 100%; height: 100%; display: block; object-fit: cover; }
.prompt-template-grid-copy { min-width: 0; display: flex; flex-direction: column; }
.prompt-template-grid-copy strong,
.prompt-template-grid-copy span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.prompt-template-grid-copy strong { font-size: 14px; line-height: 20px; }
.prompt-template-grid-copy span { color: var(--Text-Second); font-size: 12px; line-height: 16px; }
.prompt-template-grid-card.is-new .prompt-template-grid-new-image { height: 150px; border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4); border-radius: var(--Radius-8); display: grid; place-items: center; }
```

- [ ] **Step 5: 实现网格详情和编辑全宽页面**

```css
.prompt-template-grid-page { flex: 1; min-height: 0; padding: 16px; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; background: var(--Panel-default); border-radius: var(--Radius-8); }
.prompt-template-back-button { align-self: flex-start; padding: 0 12px; height: 36px; border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4); border-radius: var(--Radius-8); background: transparent; color: var(--Text-Main); font-size: 14px; cursor: pointer; display: flex; align-items: center; gap: 4px; }
.prompt-template-back-button:hover { background: var(--Colors-Neutral-Neutral-Alpha-3); }
.prompt-template-detail-card,
.prompt-template-form-card { flex: 1; min-height: 0; padding: 16px; background: var(--Panel-default); border-radius: var(--Radius-8); overflow-y: auto; }
```

- [ ] **Step 6: 补充焦点、滚动条和窄屏规则**

把切换按钮、返回按钮与网格卡片加入现有 `:focus-visible` 选择器；把 `.prompt-template-grid` 和 `.prompt-template-grid-page` 加入现有滚动条选择器。窄屏下使用：

```css
@media (max-width: 720px) {
  .prompt-template-grid { grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); padding: 10px; }
}
```

- [ ] **Step 7: 运行界面检查和生产构建**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run test:templates; npm run build`

Expected: 两个模板检查脚本通过，Vite 构建以退出码 `0` 完成。

### Task 4: 浏览器对照验证

**Files:**
- Verify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Verify: `mace-canvas/frontend/src/prompt-template-library.css`

**Interfaces:**
- Consumes: 完成后的模板库 UI
- Produces: Figma 视觉和交互验证结果

- [ ] **Step 1: 启动开发服务器**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run dev -- --host 127.0.0.1`

Expected: Vite 输出可访问的本地预览 URL。

- [ ] **Step 2: 验证网格默认状态**

打开模板库并确认：首次无偏好时显示网格；搜索框后按钮尺寸为 `36 × 36px`；网格卡片基准为 `200 × 200px`；卡片间距、圆角、图片裁切和新增卡片与 Figma 节点 `1189:4995` 一致。

- [ ] **Step 3: 验证网格详情和编辑状态**

点击网格卡片进入网格详情，确认显示返回按钮和全宽详情卡片；返回后恢复网格卡片；点击编辑进入网格编辑，确认显示返回按钮和全宽表单；取消返回网格详情。从网格新建模板，确认进入全宽表单；取消返回网格卡片。

- [ ] **Step 4: 验证切换和持久化**

切换到列表视图，刷新页面并重新打开模板库，确认仍为列表；再切回网格并刷新，确认恢复网格。从网格进入详情或编辑，刷新后再打开，确认视图偏好不被覆盖。

- [ ] **Step 5: 验证筛选和业务流程**

分别在两种视图中验证分组筛选和搜索；从网格详情执行删除、复制、追加和替换，确认现有功能无回归。

- [ ] **Step 6: 验证异常退化**

在浏览器开发工具中把 `mace-prompt-template-view` 改为非法值并刷新，确认回退网格；禁用或模拟本地存储异常时，当前页面内仍可切换。

## 完成标准

- `npm run test:templates` 通过。
- `npm run build` 通过。
- 浏览器中网格默认、详情、编辑三状态及列表视图、搜索、分组流程通过。
- 网格详情和编辑状态显示返回按钮和全宽内容卡片。
- 页面刷新后恢复上次合法视图偏好，且进入详情或编辑不修改持久化偏好。
- 视觉对照 Figma 节点 `1189:4995`（默认）、`1108:4193`（详情）、`1108:4405`（新增编辑）无明显尺寸、间距或按钮位置偏差。

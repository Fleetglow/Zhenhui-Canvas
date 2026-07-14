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
const viewIcon = this.ui.viewMode === 'grid' ? 'template-list-view' : 'template-grid-view';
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

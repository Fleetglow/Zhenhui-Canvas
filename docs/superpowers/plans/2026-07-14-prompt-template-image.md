# 提示词模板库图片展示与上传实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为提示词模板增加单图 Data URL 状态、文件/剪贴板上传、表单预览、详情页最大 `240px` 图片和可访问的大图查看功能。

**Architecture:** 延续现有纯前端内存状态和 `PromptTemplateLibrary` 事件委托模式。`promptTemplateState.js` 只负责把可选 `image` 字段随模板保存和复制；组件统一将文件或剪贴板 `File` 读取并解码为 Data URL，再写入表单草稿；CSS 负责 Figma 上传区、详情图和高优先级大图层。

**Tech Stack:** Vanilla JavaScript ES modules、HTML 模板字符串、CSS3、Node.js `assert` 检查脚本、Vite 5。

---

## 文件结构

- 修改 `mace-canvas/frontend/src/promptTemplateState.js`：保存和复制模板的可选 `image` 字段。
- 修改 `mace-canvas/frontend/src/PromptTemplateLibrary.js`：图片草稿、上传/粘贴读取、预览删除、详情图和大图层交互。
- 修改 `mace-canvas/frontend/src/prompt-template-library.css`：上传区、详情图、大图层、响应式和焦点状态。
- 修改 `mace-canvas/frontend/scripts/check-prompt-template-state.mjs`：图片状态行为回归检查。
- 修改 `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`：表单、上传流程、详情图和大图交互检查。
- 不新增依赖、不修改后端、不增加持久化文件。

### Task 1: 模板状态保存单张图片

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs:33-50`
- Modify: `mace-canvas/frontend/src/promptTemplateState.js:91-121`

- [ ] **Step 1: 先写图片状态失败检查**

在首次 `saveTemplate` 输入中加入测试 Data URL，并验证新增、编辑、删除图片和复制图片：

```js
const image = 'data:image/png;base64,dGVzdA==';
const added = saveTemplate(state, {
  name: '测试模板',
  groupId: DEFAULT_GROUP_ID,
  content: '测试提示词',
  image,
});
assert.equal(added.name, '测试模板');
assert.equal(added.image, image);

const edited = saveTemplate(state, {
  id: added.id,
  name: '测试模板已编辑',
  groupId: DEFAULT_GROUP_ID,
  content: '新内容',
  image: '',
});
assert.equal(edited.content, '新内容');
assert.equal(edited.image, '');

edited.image = image;
const copied = duplicateTemplate(state, edited.id);
assert.equal(copied.name, '测试模板已编辑 副本');
assert.equal(copied.image, image);
```

- [ ] **Step 2: 运行状态检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-state.mjs`

Expected: FAIL，`added.image` 或 `copied.image` 为 `undefined`。

- [ ] **Step 3: 最小化实现图片字段**

将 `saveTemplate` 的 `values` 改为：

```js
const values = {
  name: input.name.trim(),
  groupId: input.groupId,
  content: input.content.trim(),
  image: String(input.image ?? ''),
};
```

将 `duplicateTemplate` 输入补充：

```js
image: source.image,
```

不为初始模板添加占位图片；`image` 仍是选填字段。

- [ ] **Step 4: 运行状态检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-state.mjs`

Expected: 输出 `prompt template state checks passed`。

- [ ] **Step 5: 提交状态层变更**

```powershell
git add mace-canvas/frontend/src/promptTemplateState.js mace-canvas/frontend/scripts/check-prompt-template-state.mjs
git commit -m "feat: store prompt template images"
```

### Task 2: 表单草稿与图片上传区

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs:159-194`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js:31-65,132-150,324-340,427-452,479-586`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css:116-129,170-176`

- [ ] **Step 1: 先写表单渲染与草稿隔离失败检查**

更新测试 harness 的 `ui`，加入 `imageLoading`、`imageError` 和 `imageViewerOpen` 默认值。把空草稿期望改为：

```js
assert.deepEqual(draftLibrary.createTemplateDraft(), {
  name: '',
  groupId: 'group-storyboard',
  content: '',
  image: '',
});
```

为有图草稿加入：

```js
const draftImage = 'data:image/png;base64,dHJhZnQ=';
draftLibrary.ui.templateDraft = {
  name: '未保存名称',
  groupId: 'group-view',
  content: '未保存内容',
  image: draftImage,
};
const draftForm = draftLibrary.renderTemplateForm();
assert.match(draftForm, /上传图片（选填）/);
assert.match(draftForm, /data-role="template-image-input"/);
assert.match(draftForm, /accept="image\/\*"/);
assert.match(draftForm, /data-action="paste-template-image"/);
assert.match(draftForm, /data-action="choose-template-image"/);
assert.match(draftForm, /data-action="remove-template-image"/);
assert.ok(draftForm.includes(`src="${draftImage}"`));

draftLibrary.updateTemplateDraftField('image', 'data:image/png;base64,bmV3');
assert.equal(draftLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
```

再创建一个已有图片模板草稿，修改草稿图片后验证原模板图片未改变，以证明取消编辑不会污染保存状态。

- [ ] **Step 2: 运行 UI 检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，空草稿缺少 `image`，且表单没有上传区。

- [ ] **Step 3: 扩展组件 UI 状态和草稿**

在 `this.ui` 中加入：

```js
imageLoading: false,
imageError: '',
imageViewerOpen: false,
```

`createTemplateDraft` 编辑分支和新建分支分别加入：

```js
image: template.image || '',
```

```js
image: '',
```

把 `updateTemplateDraftField` 白名单扩展为：

```js
['name', 'groupId', 'content', 'image']
```

进入新建、编辑和取消时清空 `imageError` 与 `imageLoading`。

- [ ] **Step 4: 按 Figma 结构渲染上传区**

在 `renderTemplateForm()` 中生成上传区。核心结构为：

```js
const imagePreview = values.image
  ? `<div class="prompt-template-image-preview">
      <img src="${escapeHtml(values.image)}" alt="模板图片预览" />
      <button class="prompt-image-remove" type="button" data-action="remove-template-image" aria-label="删除模板图片">${this.icon('close')}</button>
    </div>`
  : `<span class="prompt-image-empty-icon" aria-hidden="true">+</span><span>上传图片</span>`;
```

表单首屏改为包含左侧名称/分组和右侧上传区：

```html
<div class="prompt-template-form-grid">
  <div class="prompt-template-fields">...</div>
  <fieldset class="prompt-template-image-field">
    <legend>上传图片（选填）</legend>
    <div class="prompt-template-image-controls">
      <button class="prompt-template-image-box" type="button" data-action="choose-template-image">${imagePreview}</button>
      <div class="prompt-template-image-actions">
        <button class="prompt-secondary-button" type="button" data-action="paste-template-image">粘贴上传</button>
        <button class="prompt-secondary-button" type="button" data-action="choose-template-image">文件上传</button>
      </div>
    </div>
    <input class="prompt-template-file-input" data-role="template-image-input" type="file" accept="image/*" />
    ${this.ui.imageError ? `<span class="prompt-field-error">${escapeHtml(this.ui.imageError)}</span>` : ''}
  </fieldset>
</div>
```

当 `imageLoading` 为真时，两个上传按钮添加 `disabled` 并显示“正在读取”。隐藏文件输入仍保留在 DOM 中。

- [ ] **Step 5: 接入选择文件和删除预览事件**

`handleClick` 增加：

```js
} else if (action === 'choose-template-image') {
  this.root.querySelector('[data-role="template-image-input"]')?.click();
  return;
} else if (action === 'remove-template-image') {
  this.ui.templateDraft.image = '';
  this.ui.imageError = '';
```

`handleChange` 在模板表单字段处理前增加：

```js
if (event.target.matches('[data-role="template-image-input"]')) {
  const [file] = event.target.files || [];
  event.target.value = '';
  if (file) this.setTemplateImageFromFile(file);
  return;
}
```

提交表单时把 `image` 纳入输入：

```js
const input = {
  name: data.get('name'),
  groupId: data.get('groupId'),
  content: data.get('content'),
  image: this.ui.templateDraft?.image || '',
};
```

- [ ] **Step 6: 添加上传区 CSS**

新增样式要点：

```css
.prompt-template-form-grid { grid-template-columns: minmax(0, 1fr) minmax(280px, 1fr); gap: 16px; }
.prompt-template-fields { display: flex; flex-direction: column; gap: 12px; }
.prompt-template-image-field { min-width: 0; margin: 0; padding: 0; border: 0; }
.prompt-template-image-field legend { margin-bottom: 8px; font-size: 14px; }
.prompt-template-image-controls { display: flex; align-items: flex-start; gap: 8px; }
.prompt-template-image-box { position: relative; width: 120px; height: 120px; flex: 0 0 120px; padding: 0; overflow: hidden; border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4); border-radius: var(--Radius-8); background: var(--Colors-Neutral-Neutral-2); color: var(--Text-Second); cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; }
.prompt-template-image-preview,
.prompt-template-image-preview img { width: 100%; height: 100%; }
.prompt-template-image-preview img { display: block; object-fit: cover; }
.prompt-image-remove { position: absolute; top: 6px; right: 6px; width: 28px; height: 28px; border: 0; border-radius: 50%; background: var(--Panel-solid); color: var(--Text-Main); cursor: pointer; display: grid; place-items: center; }
.prompt-template-image-actions { display: flex; flex-direction: column; gap: 8px; }
.prompt-template-image-actions .prompt-secondary-button { width: 88px; min-height: 32px; padding-inline: 12px; white-space: nowrap; }
.prompt-template-file-input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
```

在 `max-width: 720px` 媒体查询中保持 `grid-template-columns: 1fr`，并允许上传区换行。

- [ ] **Step 7: 运行 UI 检查并确认表单部分通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 新增的草稿和表单断言通过；若后续图片读取断言尚未加入，脚本整体输出 `prompt template UI checks passed`。

- [ ] **Step 8: 提交表单上传区变更**

```powershell
git add mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
git commit -m "feat: add prompt template image form"
```

### Task 3: 统一文件与剪贴板图片读取流程

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs:159-320`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js:18-24,49-65,113-150,427-586,676-687`

- [ ] **Step 1: 先写图片读取失败检查**

在测试脚本中构造无需真实 DOM 的 harness，并注入读取/解码依赖：

```js
const uploadLibrary = createLibraryHarness();
uploadLibrary.ui = {
  ...uploadLibrary.ui,
  mode: 'new',
  templateDraft: { name: '', groupId: DEFAULT_GROUP_ID, content: '', image: 'old-image' },
  imageLoading: false,
  imageError: '',
};
uploadLibrary.readFileAsDataUrl = async () => 'data:image/png;base64,bmV3';
uploadLibrary.decodeImage = async () => {};
await uploadLibrary.setTemplateImageFromFile({ type: 'image/png' });
assert.equal(uploadLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
assert.equal(uploadLibrary.ui.imageError, '');

uploadLibrary.readFileAsDataUrl = async () => { throw new Error('read'); };
await uploadLibrary.setTemplateImageFromFile({ type: 'image/png' });
assert.equal(uploadLibrary.ui.templateDraft.image, 'data:image/png;base64,bmV3');
assert.equal(uploadLibrary.ui.imageError, '图片读取失败，请重试');

await uploadLibrary.setTemplateImageFromFile({ type: 'text/plain' });
assert.equal(uploadLibrary.ui.imageError, '请选择可识别的图片');
```

再验证粘贴来源复用 `setTemplateImageFromFile`，且无图时提示：

```js
let pastedFile = null;
uploadLibrary.setTemplateImageFromFile = async (file) => { pastedFile = file; };
const clipboardImage = { type: 'image/webp' };
await uploadLibrary.handleClipboardItems([{ type: 'image/webp', getAsFile: () => clipboardImage }]);
assert.equal(pastedFile, clipboardImage);
await uploadLibrary.handleClipboardItems([]);
assert.equal(uploadLibrary.ui.imageError, '剪贴板中没有可用图片');
```

- [ ] **Step 2: 运行 UI 检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，`setTemplateImageFromFile` 或 `handleClipboardItems` 不存在。

- [ ] **Step 3: 实现可注入的读取与解码方法**

在组件中加入：

```js
readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(file);
  });
}

decodeImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = resolve;
    image.onerror = () => reject(new Error('decode'));
    image.src = source;
  });
}
```

实现统一入口：

```js
async setTemplateImageFromFile(file) {
  if (!this.ui.templateDraft || this.ui.imageLoading) return;
  if (!file?.type?.startsWith('image/')) {
    this.ui.imageError = '请选择可识别的图片';
    this.render();
    return;
  }
  this.ui.imageLoading = true;
  this.ui.imageError = '';
  this.render();
  try {
    const source = await this.readFileAsDataUrl(file);
    try {
      await this.decodeImage(source);
    } catch {
      this.ui.imageError = '无法识别该图片';
      return;
    }
    this.ui.templateDraft.image = source;
  } catch {
    this.ui.imageError = '图片读取失败，请重试';
  } finally {
    this.ui.imageLoading = false;
    this.render();
  }
}
```

任何失败都不先清空 `templateDraft.image`。

- [ ] **Step 4: 实现剪贴板项归一化**

加入：

```js
async handleClipboardItems(items) {
  const item = [...(items || [])].find((candidate) => candidate.type?.startsWith('image/'));
  const file = item?.getAsFile?.();
  if (!file) {
    this.ui.imageError = '剪贴板中没有可用图片';
    this.render();
    return;
  }
  await this.setTemplateImageFromFile(file);
}
```

按钮读取剪贴板：

```js
async pasteTemplateImage() {
  try {
    const items = await navigator.clipboard.read();
    const imageItem = items.find((item) => item.types.some((type) => type.startsWith('image/')));
    if (!imageItem) return this.handleClipboardItems([]);
    const type = imageItem.types.find((value) => value.startsWith('image/'));
    const blob = await imageItem.getType(type);
    await this.setTemplateImageFromFile(new File([blob], 'clipboard-image', { type }));
  } catch {
    this.ui.imageError = '无法读取剪贴板，请检查浏览器权限';
    this.render();
  }
}
```

`handleClick` 的 `paste-template-image` 分支调用该异步方法并立即返回。

- [ ] **Step 5: 支持表单内直接 Ctrl+V**

构造函数增加：

```js
this.root.addEventListener('paste', (event) => this.handlePaste(event));
```

实现：

```js
handlePaste(event) {
  if (!this.root.querySelector('[data-role="template-form"]')) return;
  const items = [...(event.clipboardData?.items || [])];
  if (!items.some((item) => item.type?.startsWith('image/'))) return;
  event.preventDefault();
  this.handleClipboardItems(items);
}
```

这样纯文本粘贴不会被消费。

- [ ] **Step 6: 运行 UI 检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 输出 `prompt template UI checks passed`。

- [ ] **Step 7: 提交上传处理变更**

```powershell
git add mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
git commit -m "feat: support prompt image paste and upload"
```

### Task 4: 详情图与全屏大图查看

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs:37-80,159-320`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js:31-43,92-100,173-184,293-321,479-547,676-687`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css:13-40,84-112,129,170-176`

- [ ] **Step 1: 先写详情图和大图交互失败检查**

在组件源码断言中加入：

```js
assert.match(component, /data-action="open-template-image"/);
assert.match(component, /data-action="close-template-image"/);
assert.match(component, /prompt-template-image-viewer/);
assert.match(css, /\.prompt-template-detail-image[^}]*max-width:\s*240px/s);
assert.match(css, /\.prompt-template-image-viewer\s*\{[^}]*position:\s*fixed[^}]*z-index:\s*20/s);
```

创建有图模板后验证详情 HTML：

```js
const viewerLibrary = createLibraryHarness();
const viewerImage = 'data:image/png;base64,dmlld2Vy';
viewerLibrary.state.templates[0].image = viewerImage;
viewerLibrary.ui.selectedTemplateId = viewerLibrary.state.templates[0].id;
viewerLibrary.ui.imageViewerOpen = false;
assert.ok(viewerLibrary.renderDetailPane().includes(`src="${viewerImage}"`));
assert.match(viewerLibrary.renderDetailPane(), /aria-label="查看模板大图"/);
viewerLibrary.openImageViewer({ focus: () => { viewerLibrary.focusReturned = true; } });
assert.equal(viewerLibrary.ui.imageViewerOpen, true);
viewerLibrary.closeImageViewer();
assert.equal(viewerLibrary.ui.imageViewerOpen, false);
assert.equal(viewerLibrary.focusReturned, true);
```

另测大图打开时 `handleKeydown({ key: 'Escape' })` 只关闭大图，不调用模板库 `close()`。

- [ ] **Step 2: 运行 UI 检查并确认失败**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，详情没有图片按钮，且大图方法不存在。

- [ ] **Step 3: 渲染最大 240px 的详情图**

在 `renderDetailPane()` 的标题区与提示词面板之间按条件插入：

```js
${template.image ? `
  <button class="prompt-template-detail-image" type="button" data-action="open-template-image" aria-label="查看模板大图">
    <img src="${escapeHtml(template.image)}" alt="${escapeHtml(template.name)} 模板图片" />
    <span>查看大图</span>
  </button>
` : ''}
```

对应 CSS：

```css
.prompt-template-detail-image { width: fit-content; max-width: 240px; max-height: 160px; margin-top: 12px; padding: 0; overflow: hidden; border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4); border-radius: var(--Radius-8); background: transparent; cursor: zoom-in; position: relative; }
.prompt-template-detail-image img { display: block; max-width: 240px; max-height: 160px; width: auto; height: auto; object-fit: contain; }
.prompt-template-detail-image span { position: absolute; right: 8px; bottom: 8px; padding: 4px 8px; border-radius: 4px; background: var(--Colors-Neutral-Neutral-12); color: var(--Text-White); font-size: 12px; opacity: 0; transition: opacity .15s ease; }
.prompt-template-detail-image:hover span,
.prompt-template-detail-image:focus-visible span { opacity: 1; }
```

- [ ] **Step 4: 渲染独立大图层**

`render()` 在通知和 tooltip 之前加入：

```js
${this.ui.imageViewerOpen ? this.renderImageViewer() : ''}
```

新增：

```js
renderImageViewer() {
  const template = this.selectedTemplate();
  if (!template?.image) return '';
  return `
    <section class="prompt-template-image-viewer" role="dialog" aria-modal="true" aria-label="模板大图预览">
      <button class="prompt-template-image-viewer-backdrop" type="button" data-action="close-template-image" aria-label="关闭大图预览"></button>
      <div class="prompt-template-image-viewer-content">
        <img src="${escapeHtml(template.image)}" alt="${escapeHtml(template.name)} 模板大图" data-role="template-full-image" />
        <button class="prompt-icon-button prompt-template-image-viewer-close" type="button" data-action="close-template-image" aria-label="关闭大图预览">${this.icon('close')}</button>
      </div>
    </section>
  `;
}
```

- [ ] **Step 5: 实现打开、关闭、焦点返回和 Esc 优先级**

组件实例增加 `imageViewerTrigger = null`。实现：

```js
openImageViewer(trigger) {
  if (!this.selectedTemplate()?.image) return;
  this.imageViewerTrigger = trigger;
  this.ui.imageViewerOpen = true;
  this.render();
  requestAnimationFrame(() => this.root.querySelector('.prompt-template-image-viewer-close')?.focus());
}

closeImageViewer({ failed = false } = {}) {
  this.ui.imageViewerOpen = false;
  this.render();
  const trigger = this.imageViewerTrigger;
  this.imageViewerTrigger = null;
  requestAnimationFrame(() => trigger?.focus());
  if (failed) this.showNotice('图片加载失败');
}
```

`handleClick` 增加打开和关闭分支。`handleKeydown` 的第一项改为：

```js
if (this.ui.imageViewerOpen) {
  this.closeImageViewer();
  return;
}
```

大图 `<img>` 的 `error` 事件可通过根节点捕获，或在 `render()` 后绑定一次；失败时调用 `closeImageViewer({ failed: true })`。关闭整个模板库时同步清空 `imageViewerOpen`、`imageViewerTrigger`。

- [ ] **Step 6: 添加高优先级大图层 CSS**

```css
.prompt-template-image-viewer { position: fixed; inset: 0; z-index: 20; display: grid; place-items: center; padding: 32px; }
.prompt-template-image-viewer-backdrop { position: absolute; inset: 0; border: 0; background: rgba(0, 0, 0, .72); cursor: zoom-out; }
.prompt-template-image-viewer-content { position: relative; z-index: 1; max-width: calc(100vw - 64px); max-height: calc(100vh - 64px); }
.prompt-template-image-viewer-content img { display: block; max-width: calc(100vw - 64px); max-height: calc(100vh - 64px); object-fit: contain; border-radius: var(--Radius-8); }
.prompt-template-image-viewer-close { position: absolute; top: 12px; right: 12px; background: var(--Panel-solid); }
```

所有交互按钮补充统一 `:focus-visible` 轮廓。`prefers-reduced-motion` 下关闭上传区和查看提示的过渡。

- [ ] **Step 7: 运行 UI 检查并确认通过**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; node scripts/check-prompt-template-ui.mjs`

Expected: 输出 `prompt template UI checks passed`。

- [ ] **Step 8: 提交详情与大图变更**

```powershell
git add mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
git commit -m "feat: preview prompt template images"
```

### Task 5: 完整回归与生产构建

**Files:**
- Verify: `mace-canvas/frontend/src/promptTemplateState.js`
- Verify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Verify: `mace-canvas/frontend/src/prompt-template-library.css`
- Verify: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs`
- Verify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

- [ ] **Step 1: 运行全部模板检查**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run test:templates`

Expected:

```text
prompt template state checks passed
prompt template UI checks passed
```

- [ ] **Step 2: 运行生产构建**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run build`

Expected: Vite 构建成功，无错误。

- [ ] **Step 3: 手动验证关键交互**

Run: `cd "d:/AI/ZhenHui Canvas/mace-canvas/frontend"; npm run dev -- --host 127.0.0.1`

在浏览器验证：

1. 新建模板，点击图片框选择图片，预览出现。
2. 替换图片后取消，原模板图片不变。
3. 点击“粘贴上传”可读取剪贴板图片；无图片时提示错误。
4. 表单内按 `Ctrl+V` 可粘贴图片，文本框内粘贴文本不受影响。
5. 保存后详情显示图片，宽度不超过 `240px`。
6. 点击图片打开大图；关闭按钮、遮罩和 `Esc` 均可关闭并返回焦点。
7. 大图打开时第一次 `Esc` 不关闭模板库。
8. 删除预览图并保存后，详情不再显示图片。
9. 在窄视口下上传区改为单列，没有横向溢出。

- [ ] **Step 4: 检查工作区差异**

Run: `git diff --check`

Expected: 无尾随空格或冲突标记。

- [ ] **Step 5: 提交最终修正（仅在手动验证产生修正时）**

```powershell
git add mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/promptTemplateState.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-state.mjs mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
git commit -m "fix: harden prompt template image flow"
```

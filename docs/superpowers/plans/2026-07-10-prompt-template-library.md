# 提示词模板库实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为文本节点实现符合 Figma `999:3731` 的提示词模板库、内联新增编辑、分组管理和模板写回功能。

**Architecture:** 将不依赖 DOM 的模板与分组规则放入 `promptTemplateState.js`，由 Node 内置测试直接验证；`PromptTemplateLibrary.js` 只负责渲染和交互，并通过回调请求写回文本节点。`main.js` 负责连接当前节点，`NodeManager.js` 提供单一的提示词读写接口，样式放入独立 CSS，图标继续统一注册在 `icons.js`。

**Tech Stack:** 原生 JavaScript ES Modules、Vite 5、Node.js `node:test`/`node:assert`、HTML/CSS、现有设计 Token。

---

## 文件结构

- Create: `mace-canvas/frontend/src/promptTemplateState.js` — 初始数据、筛选、模板 CRUD、分组 CRUD、删除策略和提示词合并规则。
- Create: `mace-canvas/frontend/src/PromptTemplateLibrary.js` — 主弹窗、内联新增编辑、管理分组、删除确认、焦点和键盘交互。
- Create: `mace-canvas/frontend/src/prompt-template-library.css` — 三层界面与响应式样式，只使用现有设计变量。
- Create: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs` — 纯状态逻辑回归测试。
- Create: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs` — UI 文件结构、可访问性和变量色静态检查。
- Modify: `mace-canvas/frontend/src/icons.js` — 注册用户导出的 8 个 SVG 及排序、下拉图标。
- Modify: `mace-canvas/frontend/src/NodeManager.js:571` — 暴露提示词读取和写入方法。
- Modify: `mace-canvas/frontend/src/main.js:5` — 创建模板库实例、委托模板按钮点击、连接当前节点。
- Modify: `mace-canvas/frontend/index.html:10` — 引入模板库独立样式。
- Modify: `mace-canvas/frontend/package.json:7` — 增加模板库专项测试脚本。

### Task 1: 建立模板与分组状态模型

**Files:**
- Create: `mace-canvas/frontend/src/promptTemplateState.js`
- Create: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs`
- Modify: `mace-canvas/frontend/package.json:7`

- [ ] **Step 1: 写入缺失模块的失败测试**

创建 `scripts/check-prompt-template-state.mjs`，测试公开 API：

```js
import assert from 'node:assert/strict';
import {
  createPromptTemplateState,
  filterTemplates,
  saveTemplate,
  duplicateTemplate,
  deleteTemplate,
  renameGroup,
  reorderGroups,
  deleteGroup,
  mergePrompt,
} from '../src/promptTemplateState.js';

const state = createPromptTemplateState();
const defaultGroup = state.groups.find((group) => group.isDefault);
assert.equal(defaultGroup.name, '默认');
assert.ok(state.templates.length > 0);

const filtered = filterTemplates(state, { groupId: defaultGroup.id, query: '' });
assert.ok(filtered.every((template) => template.groupId === defaultGroup.id));

const added = saveTemplate(state, {
  name: '测试模板',
  groupId: defaultGroup.id,
  content: '测试提示词',
});
assert.equal(added.name, '测试模板');

const edited = saveTemplate(state, {
  id: added.id,
  name: '测试模板已编辑',
  groupId: defaultGroup.id,
  content: '新内容',
});
assert.equal(edited.content, '新内容');

const copied = duplicateTemplate(state, edited.id);
assert.equal(copied.name, '测试模板已编辑 副本');
assert.equal(deleteTemplate(state, copied.id), true);

const custom = state.groups.find((group) => !group.isDefault);
assert.throws(() => renameGroup(state, custom.id, '默认'), /分组名称已存在/);
assert.throws(() => renameGroup(state, defaultGroup.id, '新默认'), /默认分组不可重命名/);

const orderedIds = reorderGroups(state, state.groups.map((group) => group.id).reverse());
assert.equal(orderedIds[0], defaultGroup.id);

const movable = saveTemplate(state, {
  name: '待迁移', groupId: custom.id, content: '迁移内容',
});
deleteGroup(state, custom.id, 'move-to-default');
assert.equal(state.templates.find((template) => template.id === movable.id).groupId, defaultGroup.id);
assert.throws(() => deleteGroup(state, defaultGroup.id, 'delete-templates'), /默认分组不可删除/);

assert.equal(mergePrompt('', '模板', 'append'), '模板');
assert.equal(mergePrompt('原内容', '模板', 'append'), '原内容\n模板');
assert.equal(mergePrompt('原内容', '模板', 'replace'), '模板');

console.log('prompt template state checks passed');
```

在 `package.json` 增加：

```json
"test:templates": "node scripts/check-prompt-template-state.mjs"
```

- [ ] **Step 2: 运行测试确认因模块缺失而失败**

Run: `npm.cmd run test:templates`

Expected: FAIL，错误包含 `ERR_MODULE_NOT_FOUND`，指向 `src/promptTemplateState.js`。

- [ ] **Step 3: 实现最小状态 API**

在 `promptTemplateState.js` 导出以下常量和函数：

```js
export const DEFAULT_GROUP_ID = 'group-default';

function createInitialTemplates() {
  const rows = [
    ['template-default', '通用提示词', DEFAULT_GROUP_ID, '请清晰描述目标、限制条件和期望输出。'],
    ['template-view', '多机位九宫格', 'group-view', '使用多个互补机位展示同一主体。'],
    ['template-storyboard-1', '三段式分镜', 'group-storyboard', '按开场、发展、结尾拆分画面。'],
    ['template-storyboard-2', '动作连续分镜', 'group-storyboard', '保持人物动作和空间关系连续。'],
    ['template-storyboard-3', '情绪递进分镜', 'group-storyboard', '让情绪逐镜递进并在末镜收束。'],
    ...Array.from({ length: 6 }, (_, index) => [
      `template-character-${index + 1}`,
      `角色模板 ${index + 1}`,
      'group-character',
      `描述角色外观、姿态与情绪 ${index + 1}。`,
    ]),
    ['template-product-1', '产品主视觉', 'group-product', '突出产品主体、材质和核心卖点。'],
    ['template-product-2', '产品场景图', 'group-product', '将产品置于真实使用场景中。'],
    ['template-light', '柔和侧光', 'group-light', '使用柔和侧光塑造层次和体积。'],
    ['template-mine-1', '我的模板 1', 'group-mine', '自定义提示词示例一。'],
    ['template-mine-2', '我的模板 2', 'group-mine', '自定义提示词示例二。'],
  ];
  return rows.map(([id, name, groupId, content]) => ({ id, name, groupId, content }));
}

export function createPromptTemplateState() {
  return {
    groups: [
      { id: DEFAULT_GROUP_ID, name: '默认', isDefault: true, order: 0 },
      { id: 'group-view', name: '视角', isDefault: false, order: 1 },
      { id: 'group-storyboard', name: '分镜', isDefault: false, order: 2 },
      { id: 'group-character', name: '角色', isDefault: false, order: 3 },
      { id: 'group-product', name: '产品', isDefault: false, order: 4 },
      { id: 'group-light', name: '光影', isDefault: false, order: 5 },
      { id: 'group-mine', name: '我的', isDefault: false, order: 6 },
    ],
    templates: createInitialTemplates(),
    nextTemplateId: 100,
    nextGroupId: 100,
  };
}

export function filterTemplates(state, { groupId = 'all', query = '' } = {}) {
  const normalized = query.trim().toLocaleLowerCase('zh-CN');
  return state.templates.filter((template) => {
    const inGroup = groupId === 'all' || template.groupId === groupId;
    const searchable = `${template.name}\n${template.content}`.toLocaleLowerCase('zh-CN');
    return inGroup && (!normalized || searchable.includes(normalized));
  });
}

export function mergePrompt(current, template, mode) {
  if (mode === 'replace' || !current.trim()) return template;
  return `${current.replace(/\s+$/, '')}\n${template}`;
}
```

同文件实现并导出 `saveTemplate`、`duplicateTemplate`、`deleteTemplate`、`addGroup`、`renameGroup`、`reorderGroups`、`deleteGroup`、`countTemplatesByGroup`。所有函数直接修改传入的会话状态；模板名称、分组和内容为空时抛出明确中文错误；分组名称重复、默认分组重命名或删除时抛出明确中文错误。

`reorderGroups` 始终将默认分组保持为第一个显示项，忽略不存在或重复的 ID；`deleteGroup` 只接受 `delete-templates` 和 `move-to-default` 两种策略。

- [ ] **Step 4: 运行专项测试确认状态逻辑通过**

Run: `node scripts/check-prompt-template-state.mjs`

Expected: PASS，输出 `prompt template state checks passed`。

- [ ] **Step 5: 提交状态模型**

```powershell
git add mace-canvas/frontend/src/promptTemplateState.js mace-canvas/frontend/scripts/check-prompt-template-state.mjs mace-canvas/frontend/package.json
git commit -m "实现提示词模板状态模型"
```

### Task 2: 建立图标库和弹窗 UI 骨架

**Files:**
- Modify: `mace-canvas/frontend/src/icons.js`
- Create: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Create: `mace-canvas/frontend/src/prompt-template-library.css`
- Create: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`
- Modify: `mace-canvas/frontend/index.html:10`
- Modify: `mace-canvas/frontend/package.json:7`

- [ ] **Step 1: 写 UI 结构与变量色失败检查**

创建 `scripts/check-prompt-template-ui.mjs`：

```js
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [component, css, icons, html] = await Promise.all([
  readFile(new URL('../src/PromptTemplateLibrary.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/prompt-template-library.css', import.meta.url), 'utf8'),
  readFile(new URL('../src/icons.js', import.meta.url), 'utf8'),
  readFile(new URL('../index.html', import.meta.url), 'utf8'),
]);

for (const token of ['role="dialog"', 'aria-modal="true"', 'prompt-template-dialog', 'prompt-group-dialog']) {
  assert.ok(component.includes(token), `missing ${token}`);
}

for (const icon of ['close', 'delete', 'copy', 'search', 'replace', 'add', 'edit', 'append', 'sort']) {
  assert.ok(icons.includes(`"template-${icon}"`), `missing template-${icon}`);
}

assert.ok(!/#1C2024|#FCFCFD/.test(icons.match(/"template-[\s\S]+$/)?.[0] || ''), 'template icons must use CSS variables');
assert.ok(css.includes('var(--Panel-solid'));
assert.ok(css.includes('var(--Colors-Neutral-Neutral-Alpha-4'));
assert.ok(html.includes('/src/prompt-template-library.css'));

console.log('prompt template UI checks passed');
```

- [ ] **Step 2: 运行检查确认因 UI 文件缺失而失败**

Run: `node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，错误包含 `ENOENT`，指向 `PromptTemplateLibrary.js`。

- [ ] **Step 3: 将导出 SVG 注册到唯一图标库**

把 `F:\Users\Desktop\新建文件夹` 中 8 个 SVG 的路径数据复制到 `icons.js`，键名固定为：

```js
"template-close"
"template-delete"
"template-copy"
"template-search"
"template-replace"
"template-add"
"template-edit"
"template-append"
```

补充 `template-sort` 和 `template-chevron-down`。黑色填充统一替换为 `var(--Colors-Neutral-Neutral-12, #1C2024)`，白色填充统一替换为 `var(--Colors-Neutral-Neutral-1, #FCFCFD)`；调整静态检查，只禁止新增模板图标使用裸 `fill="#1C2024"` 或 `fill="#FCFCFD"`。

- [ ] **Step 4: 创建可打开和关闭的 UI 骨架**

`PromptTemplateLibrary.js` 的公开接口固定为：

```js
export class PromptTemplateLibrary {
  constructor({ icons, onApplyPrompt }) {
    this.icons = icons;
    this.onApplyPrompt = onApplyPrompt;
    this.state = createPromptTemplateState();
    this.ui = { groupId: 'all', query: '', selectedTemplateId: null, mode: 'detail', overlay: null };
    this.target = null;
    this.returnFocus = null;
    this.root = document.createElement('div');
    this.root.className = 'prompt-template-modal-root';
    document.body.appendChild(this.root);
    this.root.addEventListener('click', (event) => this.handleClick(event));
    this.root.addEventListener('input', (event) => this.handleInput(event));
    this.root.addEventListener('submit', (event) => this.handleSubmit(event));
    this.root.addEventListener('dragstart', (event) => this.handleDragStart(event));
    this.root.addEventListener('dragover', (event) => event.preventDefault());
    this.root.addEventListener('drop', (event) => this.handleDrop(event));
    document.addEventListener('keydown', (event) => this.handleKeydown(event));
  }

  open({ target, trigger }) {
    this.target = target;
    this.returnFocus = trigger;
    this.ui.selectedTemplateId = filterTemplates(this.state)[0]?.id || null;
    this.render();
    this.root.classList.add('is-open');
    requestAnimationFrame(() => this.root.querySelector('[data-autofocus]')?.focus());
  }

  close() {
    this.root.classList.remove('is-open');
    this.root.replaceChildren();
    this.target = null;
    this.returnFocus?.focus();
    this.returnFocus = null;
  }
}
```

`render()` 先输出遮罩、`941 × 640` 主弹窗、标题、关闭按钮和空内容容器；使用 `role="dialog"`、`aria-modal="true"`、`aria-labelledby`。`handleKeydown` 按层级关闭确认层、分组弹窗、主弹窗。

同文件定义本地 `escapeHtml(value)`，依次转义 `&`、`<`、`>`、`"`；定义 `icon(name)`，只从注册表读取 `template-${name}` 并返回带 `aria-hidden="true"` 的 SVG 包装。

- [ ] **Step 5: 创建样式和入口链接**

在 `index.html` 的设计 token 样式之后加入：

```html
<link rel="stylesheet" href="/src/prompt-template-library.css" />
```

将 `package.json` 的专项脚本更新为：

```json
"test:templates": "node scripts/check-prompt-template-state.mjs && node scripts/check-prompt-template-ui.mjs"
```

CSS 定义 `.prompt-template-modal-root`、遮罩、主弹窗、分组弹窗、确认层、头部、分类、搜索、列表、详情、表单和按钮。主弹窗最大宽度使用 `min(941px, calc(100vw - 32px))`，高度使用 `min(640px, calc(100vh - 32px))`；小屏幕下右侧内容保持可滚动，不改变核心两栏结构。

- [ ] **Step 6: 运行 UI 检查并提交**

Run: `node scripts/check-prompt-template-ui.mjs`

Expected: PASS，输出 `prompt template UI checks passed`。

```powershell
git add mace-canvas/frontend/src/icons.js mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-ui.mjs mace-canvas/frontend/index.html mace-canvas/frontend/package.json
git commit -m "搭建提示词模板库弹窗骨架"
```

### Task 3: 实现主模板库与内联新增编辑

**Files:**
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs`

- [ ] **Step 1: 为选中回退和表单校验补充失败测试**

在状态测试中增加：

```js
import { resolveSelectedTemplateId, validateTemplateInput } from '../src/promptTemplateState.js';

assert.deepEqual(validateTemplateInput({ name: '', groupId: '', content: '' }), {
  name: '请输入模板名称',
  groupId: '请选择所属分组',
  content: '请输入提示词内容',
});

const visible = filterTemplates(state, { groupId: 'all', query: '不存在的内容' });
assert.equal(resolveSelectedTemplateId(visible, edited.id), null);
assert.equal(resolveSelectedTemplateId(state.templates, 'missing'), state.templates[0].id);
```

- [ ] **Step 2: 运行测试确认新导出函数缺失**

Run: `node scripts/check-prompt-template-state.mjs`

Expected: FAIL，错误指向 `resolveSelectedTemplateId` 或 `validateTemplateInput` 未导出。

- [ ] **Step 3: 实现状态辅助函数**

```js
export function resolveSelectedTemplateId(visibleTemplates, currentId) {
  if (visibleTemplates.some((template) => template.id === currentId)) return currentId;
  return visibleTemplates[0]?.id ?? null;
}

export function validateTemplateInput(input) {
  return Object.fromEntries([
    ['name', input.name?.trim() ? '' : '请输入模板名称'],
    ['groupId', input.groupId ? '' : '请选择所属分组'],
    ['content', input.content?.trim() ? '' : '请输入提示词内容'],
  ].filter(([, message]) => message));
}
```

- [ ] **Step 4: 实现主界面渲染与事件**

将 `render()` 拆为 `renderMainDialog()`、`renderCategoryBar()`、`renderTemplateList()`、`renderDetailPane()` 和 `renderTemplateForm()`。所有用户文本通过 `escapeHtml()` 后插入；模板内容放入文本节点或 `<textarea>`，不直接作为未转义 HTML。

事件约定：

```text
data-action="select-category" data-group-id="..."
data-action="select-template" data-template-id="..."
data-action="new-template"
data-action="edit-template"
data-action="cancel-template-form"
data-action="copy-template"
data-action="delete-template"
data-action="apply-template" data-mode="replace|append"
```

搜索输入更新 `ui.query`，分类点击更新 `ui.groupId`；两者都调用 `syncSelection()`，确保详情不会引用不可见模板。新增与编辑提交时调用 `validateTemplateInput` 和 `saveTemplate`，错误显示在对应字段下方，成功后切回详情并选中保存结果。

- [ ] **Step 5: 运行专项测试和构建**

Run: `npm.cmd run test:templates`

Expected: PASS，两项检查均通过。

Run: `npm.cmd run build`

Expected: PASS，Vite 输出 `dist`，无语法错误。

- [ ] **Step 6: 提交主界面功能**

```powershell
git add mace-canvas/frontend/src/promptTemplateState.js mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-state.mjs
git commit -m "实现模板浏览与内联编辑"
```

### Task 4: 实现分组管理和删除策略

**Files:**
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs`

- [ ] **Step 1: 为分组新增、重名和两种删除策略补充失败测试**

```js
import { addGroup } from '../src/promptTemplateState.js';

const newGroup = addGroup(state, '新分组');
assert.equal(newGroup.name, '新分组');
assert.throws(() => addGroup(state, '新分组'), /分组名称已存在/);

const deleteGroupState = createPromptTemplateState();
const deleteTarget = deleteGroupState.groups.find((group) => group.name === '视角');
const deleteTargetTemplateIds = deleteGroupState.templates
  .filter((template) => template.groupId === deleteTarget.id)
  .map((template) => template.id);
deleteGroup(deleteGroupState, deleteTarget.id, 'delete-templates');
assert.ok(deleteTargetTemplateIds.every((id) => !deleteGroupState.templates.some((template) => template.id === id)));
```

- [ ] **Step 2: 运行测试确认当前实现未覆盖完整策略**

Run: `node scripts/check-prompt-template-state.mjs`

Expected: FAIL，断言指出新增重名或删除模板策略不符合要求。

- [ ] **Step 3: 完成分组状态规则**

确保 `addGroup`、`renameGroup`、`reorderGroups`、`deleteGroup` 满足：名称去首尾空格、不可重名、默认分组固定首位且不可编辑删除、空分组直接删除、非空分组必须显式传入删除策略。

- [ ] **Step 4: 实现管理分组弹窗**

`renderGroupDialog()` 输出 `400 × 444` 界面：新增分组按钮、可滚动列表、拖拽把手、数量、编辑和删除按钮、底部完成按钮。默认分组的编辑和删除按钮使用禁用状态及中文说明。

拖拽使用 HTML Drag and Drop：`dragstart` 保存源分组 ID，`drop` 根据目标位置生成完整 ID 顺序并调用 `reorderGroups`。默认分组不能成为拖拽源，排序后始终保持首位。

删除非空分组时设置：

```js
this.ui.overlay = { type: 'delete-group', groupId };
```

确认层提供：

```text
删除分组及模板 -> deleteGroup(..., 'delete-templates')
仅删除分组 -> deleteGroup(..., 'move-to-default')
取消 -> 清空 ui.overlay
```

- [ ] **Step 5: 运行测试、构建并提交**

Run: `npm.cmd run test:templates`

Expected: PASS。

Run: `npm.cmd run build`

Expected: PASS。

```powershell
git add mace-canvas/frontend/src/promptTemplateState.js mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-state.mjs
git commit -m "实现模板分组管理"
```

### Task 5: 接入文本节点并完成替换追加

**Files:**
- Modify: `mace-canvas/frontend/src/NodeManager.js:571`
- Modify: `mace-canvas/frontend/src/main.js:5`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

- [ ] **Step 1: 为入口和节点接口补充失败静态检查**

在 UI 检查脚本的 `Promise.all` 中追加读取 `main.js` 和 `NodeManager.js`，并增加：

```js
assert.ok(main.includes("new PromptTemplateLibrary"));
assert.ok(main.includes("closest('.canvas-text-template')"));
assert.ok(nodeManager.includes('getNodePrompt(id)'));
assert.ok(nodeManager.includes('setNodePrompt(id, value)'));
```

- [ ] **Step 2: 运行检查确认接入尚未存在**

Run: `node scripts/check-prompt-template-ui.mjs`

Expected: FAIL，提示缺少 `PromptTemplateLibrary` 实例或 `setNodePrompt`。

- [ ] **Step 3: 为 NodeManager 增加安全接口**

在 `bindEvents` 之前增加：

```js
getNodePrompt(id) {
  return this.nodes.get(Number(id))?.data.prompt ?? '';
}

setNodePrompt(id, value) {
  const node = this.nodes.get(Number(id));
  if (!node?.container) return false;
  const prompt = String(value ?? '');
  node.data.prompt = prompt;
  const editor = node.container.querySelector('.text-node-prompt-editor');
  if (editor) {
    editor.textContent = prompt;
    editor.classList.toggle('is-empty', !prompt.trim());
  }
  return true;
}
```

- [ ] **Step 4: 在 main.js 创建实例并委托入口事件**

顶部导入并在 `state` 增加实例引用：

```js
import { PromptTemplateLibrary } from './PromptTemplateLibrary.js';
import { mergePrompt } from './promptTemplateState.js';

state.promptTemplateLibrary = new PromptTemplateLibrary({
  icons: svgIcons,
  onApplyPrompt: ({ nodeId, content, mode }) => {
    const current = state.nodeManager.getNodePrompt(nodeId);
    return state.nodeManager.setNodePrompt(nodeId, mergePrompt(current, content, mode));
  },
});
```

在全局点击处理器中优先捕获模板按钮，阻止节点拖拽和画布点击：

```js
const templateButton = e.target.closest('.canvas-text-template');
if (templateButton) {
  e.preventDefault();
  e.stopPropagation();
  const nodeElement = templateButton.closest('.canvas-node');
  state.promptTemplateLibrary.open({
    target: { nodeId: Number(nodeElement?.dataset.nodeId) },
    trigger: templateButton,
  });
  return;
}
```

`PromptTemplateLibrary` 调用 `onApplyPrompt` 后显示轻量状态反馈；回调返回 `false` 时提示目标节点不存在，不关闭弹窗。

- [ ] **Step 5: 运行全部脚本和构建**

Run: `npm.cmd run test:templates`

Expected: PASS。

Run: `node scripts/check-text-node-style.mjs`

Expected: PASS，现有文本节点结构未回归。

Run: `npm.cmd run build`

Expected: PASS。

- [ ] **Step 6: 提交节点接入**

```powershell
git add mace-canvas/frontend/src/NodeManager.js mace-canvas/frontend/src/main.js mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
git commit -m "接入文本节点提示词模板库"
```

### Task 6: 浏览器验收和最终回归

**Files:**
- Verify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Verify: `mace-canvas/frontend/src/prompt-template-library.css`

- [ ] **Step 1: 启动开发服务器**

Run: `npm.cmd run dev -- --host 0.0.0.0`

Expected: Vite 在 `http://localhost:3004/` 就绪；若服务已运行则复用现有实例。

- [ ] **Step 2: 验证主模板库**

在浏览器创建或选中一个文本节点，点击模板库图标，逐项确认：

- 主弹窗打开且尺寸、间距、颜色和 Figma 对齐。
- 分类数量、组合搜索和模板选中状态正确。
- 新增与编辑在右侧内联切换，校验错误可见。
- 复制和删除即时更新列表与数量。
- 替换覆盖提示词，追加按空值或换行规则写入。

- [ ] **Step 3: 验证管理分组**

逐项确认：

- 默认分组不能编辑、拖拽或删除。
- 新增、重命名和拖拽排序即时更新分类栏。
- 删除空分组直接完成。
- 删除非空分组显示两种选择，两条路径分别删除模板或迁移到默认分组。
- `Esc` 每次只关闭最上层界面，焦点最终返回模板库入口。

- [ ] **Step 4: 验证刷新重置和主题变量**

刷新页面后确认所有会话修改恢复；切换亮暗主题，确认弹窗和 SVG 图标使用变量色，无固定黑白色导致的主题冲突。

- [ ] **Step 5: 运行完整回归**

Run: `npm.cmd run test:templates`

Expected: PASS。

Run: `node scripts/check-dom-node-rendering.mjs`

Expected: PASS。

Run: `node scripts/check-canvas-interactions.mjs`

Expected: PASS。

Run: `node scripts/check-theme-support.mjs`

Expected: PASS。

Run: `npm.cmd run build`

Expected: PASS，所有命令退出码为 `0`。

- [ ] **Step 6: 检查差异并提交最终修正**

Run: `git diff --check`

Expected: 无空白错误。

```powershell
git add mace-canvas/frontend
git commit -m "完善模板库交互与视觉细节"
```

若浏览器验收未产生修正，不创建空提交。

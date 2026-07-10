# 管理分组编辑态与删除选择 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 更新管理分组行内编辑态，加入确认/取消图标，并将非空分组删除改为 radio 策略选择。

**Architecture:** 保持 `PromptTemplateLibrary` 的单根节点和事件委托架构。编辑态继续由 `editingGroupId` 控制；删除策略存入现有 `ui.confirmation`，渲染 radio 并由 `change` 事件同步。

**Tech Stack:** 原生 JavaScript、CSS、SVG 字符串图标库、Node.js 回归脚本、Vite。

## Global Constraints

- 编辑态操作按钮保持现有 `28×28px`，内部图标保持 `16×16px`。
- 删除确认继续使用按钮锚定气泡，不新增遮罩。
- 非空分组默认选择删除分组及模板。
- 默认分组不可编辑、不可删除。
- 红色删除按钮使用 `var(--Colors-Semantic-Error-9)`。
- 不新增第三方依赖，不推送远程仓库。

---

### Task 1: 行内编辑态与图标

**Files:**
- Modify: `mace-canvas/frontend/src/icons.js`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Consumes: `ui.editingGroupId`、`renameGroup(state, groupId, name)`、现有 `template-delete`。
- Produces: `template-check`、`template-cancel`、`cancel-edit-group` 事件和 Figma 对齐的编辑行。

- [ ] **Step 1: 写入失败检查**

在 `check-prompt-template-ui.mjs` 断言图标和编辑态：

```js
for (const icon of ['check', 'cancel']) {
  assert.ok(icons.includes(`"template-${icon}"`), `missing template-${icon}`);
}
assert.match(component, /prompt-group-rename[\s\S]{0,500}data-action="confirm-edit-group"/);
assert.match(component, /data-action="cancel-edit-group"/);
assert.match(component, /prompt-group-edit-actions[\s\S]{0,500}data-action="delete-group"/);
assert.match(css, /\.prompt-group-edit-actions[\s\S]{0,240}\.prompt-inline-icon/);
assert.match(css, /\.prompt-inline-icon\s*\{[^}]*width:\s*28px[^}]*height:\s*28px/s);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，提示缺少 `template-check` 或 `confirm-edit-group`。

- [ ] **Step 3: 添加变量化图标**

将导出的 16px SVG 添加到 `icons.js`：

```js
"template-check": "<svg ...><path ... fill=\"var(--Colors-Neutral-Neutral-12, #1C2024)\"/></svg>",
"template-cancel": "<svg ...><path ... fill=\"var(--Colors-Neutral-Neutral-12, #1C2024)\"/></svg>",
```

- [ ] **Step 4: 实现编辑态结构与事件**

编辑行使用独立表单输入框，右侧操作按钮为：

```html
<button class="prompt-inline-icon" type="submit" aria-label="确认编辑分组">check</button>
<button class="prompt-inline-icon" type="button" data-action="cancel-edit-group">cancel</button>
<button class="prompt-inline-icon" type="button" data-action="delete-group">delete</button>
```

`cancel-edit-group` 将 `ui.editingGroupId` 设为 `null`；删除沿用 `requestDeleteGroup(groupId, button)`。

- [ ] **Step 5: 添加 Figma 对齐样式**

输入框高 36px、背景 `var(--Colors-Neutral-Neutral-2)`；输入框弹性填充，数量紧随其后；编辑操作间距 0 或 4px，按钮继续复用 28px `.prompt-inline-icon`。

- [ ] **Step 6: 运行专项检查**

Run: `rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates`

Expected: 模板状态与 UI 检查全部通过。

### Task 2: Radio 删除策略与错误色

**Files:**
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Consumes: `ui.confirmation`、`confirmDeleteGroup(strategy)`、`deleteGroup(state, groupId, strategy)`。
- Produces: `confirmation.strategy`、`data-role="delete-group-strategy"` radio 和统一删除按钮。

- [ ] **Step 1: 写入失败检查**

```js
assert.match(component, /type="radio"[\s\S]{0,240}value="delete-templates"/);
assert.match(component, /type="radio"[\s\S]{0,240}value="move-to-default"/);
assert.match(component, /data-role="delete-group-strategy"/);
assert.match(component, /strategy:\s*'delete-templates'/);
assert.match(css, /\.prompt-danger-button\s*\{[^}]*var\(--Colors-Semantic-Error-9\)/s);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，提示缺少 radio 或错误色变量。

- [ ] **Step 3: 实现 radio 状态**

`requestDeleteGroup` 初始化：

```js
this.ui.confirmation = {
  type: 'delete-group',
  groupId,
  strategy: 'delete-templates',
  anchor: this.getConfirmationAnchor(trigger),
};
```

`handleChange` 在 `data-role="delete-group-strategy"` 变化时同步 `ui.confirmation.strategy`。确认按钮只触发 `confirmDeleteGroup(this.ui.confirmation.strategy)`。

- [ ] **Step 4: 更新删除气泡结构与样式**

非空分组显示两个 label + radio，底部统一红色“删除”和次级“取消”。radio 使用现有设计变量绘制选中态；`.prompt-danger-button` 背景和边框改为 `var(--Colors-Semantic-Error-9)`。

- [ ] **Step 5: 扩展动态回归**

验证默认策略为 `delete-templates`，切换为 `move-to-default` 后迁移模板；验证渲染结果只有一个确认删除按钮并包含两个 radio。

- [ ] **Step 6: 完整验证与提交**

```bash
rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates
rtk node "mace-canvas/frontend/scripts/check-text-node-style.mjs"
rtk node "mace-canvas/frontend/scripts/check-theme-support.mjs"
rtk npm.cmd --prefix "mace-canvas/frontend" run build
rtk git diff --check
rtk git add mace-canvas/frontend/src/icons.js mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
rtk git commit -m "更新分组编辑与删除选择"
```

Expected: 所有检查退出码为 0，构建成功，提交不推送。

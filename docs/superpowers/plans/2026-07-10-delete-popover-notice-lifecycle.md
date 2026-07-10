# 删除气泡确认与通知生命周期 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为模板和分组删除增加无额外遮罩的按钮锚定气泡确认，并确保模板库所有通知在 2 秒后自动消失，同时保持画布节点直接删除。

**Architecture:** 继续使用 `PromptTemplateLibrary` 的单一渲染根节点，将原 `ui.overlay` 删除状态替换为包含对象类型、ID 和锚点坐标的 `ui.confirmation`。确认气泡通过固定定位渲染在触发按钮附近；通知统一收口到现有 `showNotice(message)`。

**Tech Stack:** 原生 JavaScript、CSS、DOM 事件委托、Node.js 静态回归脚本、Vite。

## Global Constraints

- 画布节点删除保持现状，不显示确认框。
- 模板和所有非默认分组删除必须先确认。
- 删除确认不新增遮罩层，不使用居中模态弹窗。
- 所有用户可见通知在 2000 毫秒后自动消失。
- 不新增第三方依赖。
- Git 提交信息使用中文，不推送远程仓库。

---

### Task 1: 删除气泡确认

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`

**Interfaces:**
- Consumes: `deleteTemplate(state, templateId)`、`deleteGroup(state, groupId, strategy)`、事件按钮的 `getBoundingClientRect()`。
- Produces: `requestDeleteTemplate(templateId, trigger)`、`requestDeleteGroup(groupId, trigger)`、`renderDeleteConfirmation()`、`ui.confirmation`。

- [ ] **Step 1: 写入失败检查**

在 `check-prompt-template-ui.mjs` 断言：

```js
assert.ok(component.includes('ui.confirmation'));
assert.ok(component.includes('renderDeleteConfirmation()'));
assert.doesNotMatch(component, /prompt-confirm-backdrop/);
assert.match(component, /delete-template'[\s\S]*requestDeleteTemplate/);
assert.match(component, /delete-group'[\s\S]*requestDeleteGroup/);
assert.ok(css.includes('.prompt-delete-popover'));
assert.match(main, /deleteSelectedNode\(\)/);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，提示缺少 `ui.confirmation` 或 `prompt-delete-popover`。

- [ ] **Step 3: 实现确认状态与气泡**

在 `PromptTemplateLibrary.js`：

```js
this.ui.confirmation = null;

requestDeleteTemplate(templateId, trigger) {
  this.ui.confirmation = {
    type: 'delete-template',
    templateId,
    anchor: this.getConfirmationAnchor(trigger),
  };
}

requestDeleteGroup(groupId, trigger) {
  this.ui.confirmation = {
    type: 'delete-group',
    groupId,
    anchor: this.getConfirmationAnchor(trigger),
  };
}
```

`getConfirmationAnchor(trigger)` 读取按钮矩形，优先计算下方坐标，接近视口底部时切换到上方。`render()` 只渲染 `.prompt-delete-popover`，不渲染确认遮罩。模板确认提供“删除模板/取消”；空分组提供“删除分组/取消”；非空分组提供“删除分组及模板/模板移入默认分组/取消”。点击气泡外操作或按 `Escape` 清空 `ui.confirmation`。

- [ ] **Step 4: 添加气泡样式**

在 `prompt-template-library.css` 添加：

```css
.prompt-delete-popover {
  position: fixed;
  z-index: 5;
  width: 280px;
  padding: 16px;
  background: var(--Panel-solid);
  border: 1px solid var(--Colors-Neutral-Neutral-Alpha-4);
  border-radius: var(--Radius-12);
  box-shadow: 0 8px 32px rgba(15, 23, 42, 0.14);
}
```

气泡标题、说明和操作按钮沿用模板库变量；窄视口下将坐标限制在 8px 安全边距内。

- [ ] **Step 5: 运行专项检查**

Run: `rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates`

Expected: `prompt template state checks passed` 和 `prompt template UI checks passed`。

- [ ] **Step 6: 提交**

```bash
rtk git add mace-canvas/frontend/scripts/check-prompt-template-ui.mjs mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css
rtk git commit -m "增加删除气泡确认"
```

### Task 2: 统一通知并完成回归

**Files:**
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`

**Interfaces:**
- Consumes: `showNotice(message)`。
- Produces: 所有可见通知统一的 2000 毫秒生命周期。

- [ ] **Step 1: 写入失败检查**

从 `PromptTemplateLibrary.js` 中排除 `showNotice` 方法自身和初始化代码后，断言业务处理代码不存在直接的 `this.ui.notice =`；并断言模板新增、更新、删除和失败提示调用 `showNotice`。

- [ ] **Step 2: 运行检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，定位模板新增、更新、删除或应用失败的直接通知赋值。

- [ ] **Step 3: 统一通知调用**

将业务路径改为：

```js
this.showNotice('模板已删除');
this.showNotice(this.ui.editingTemplateId ? '模板已更新' : '模板已新增');
this.showNotice('目标文本节点不存在');
```

应用成功后模板库立即关闭，不创建不可见通知；分组相关路径继续调用 `showNotice`。

- [ ] **Step 4: 浏览器验证**

在 `http://127.0.0.1:3005/` 验证：

1. 模板删除确认前数量不变，取消不删除，确认后删除。
2. 空分组删除确认前仍存在，取消不删除，确认后删除。
3. 非空分组气泡包含三种操作并正确迁移或删除模板。
4. 气泡外点击和 `Esc` 关闭确认。
5. 页面中不存在 `.prompt-confirm-backdrop`。
6. 每类通知显示后 2.1 秒不存在。
7. Delete/Backspace 删除画布节点时不显示气泡。

- [ ] **Step 5: 完整验证**

```bash
rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates
rtk node "mace-canvas/frontend/scripts/check-text-node-style.mjs"
rtk node "mace-canvas/frontend/scripts/check-theme-support.mjs"
rtk npm.cmd --prefix "mace-canvas/frontend" run build
rtk git diff --check
```

Expected: 全部退出码为 0，浏览器控制台无错误。

- [ ] **Step 6: 提交**

```bash
rtk git add mace-canvas/frontend/scripts/check-prompt-template-ui.mjs mace-canvas/frontend/src/PromptTemplateLibrary.js
rtk git commit -m "统一模板库通知生命周期"
```

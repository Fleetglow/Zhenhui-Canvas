# 分组与模板名称长度限制 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将分组名称和模板名称统一限制为最多 30 个字符，并保证所有入口和显示布局一致。

**Architecture:** 最大长度常量和真实校验放在 `promptTemplateState.js`，界面层引用同一常量设置输入限制。长名称展示通过局部文本容器和 CSS 省略处理，不改变数据内容。

**Tech Stack:** 原生 JavaScript、CSS、Node.js 状态与 UI 回归、Vite。

## Global Constraints

- 分组名称与模板名称最大长度均为 30。
- 状态层必须阻止绕过界面的超限保存。
- 模板详情保留完整名称。
- 不新增第三方依赖，不推送远程仓库。

---

### Task 1: 名称校验与展示限制

**Files:**
- Modify: `mace-canvas/frontend/src/promptTemplateState.js`
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-state.mjs`
- Modify: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Produces: `MAX_GROUP_NAME_LENGTH`、`MAX_TEMPLATE_NAME_LENGTH`。
- Consumes: `validateTemplateInput()`、`addGroup()`、`renameGroup()` 和名称输入框。

- [ ] **Step 1: 写入失败状态检查**

```js
assert.equal(validateTemplateInput({ name: 'a'.repeat(30), groupId: DEFAULT_GROUP_ID, content: 'x' }).name, undefined);
assert.equal(validateTemplateInput({ name: 'a'.repeat(31), groupId: DEFAULT_GROUP_ID, content: 'x' }).name, '模板名称不能超过30个字符');
assert.throws(() => addGroup(state, '分'.repeat(31)), /分组名称不能超过30个字符/);
assert.throws(() => renameGroup(state, group.id, '组'.repeat(31)), /分组名称不能超过30个字符/);
```

- [ ] **Step 2: 运行状态检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-state.mjs"`

Expected: FAIL，31 字符名称未被拒绝。

- [ ] **Step 3: 实现状态层长度校验**

```js
export const MAX_GROUP_NAME_LENGTH = 30;
export const MAX_TEMPLATE_NAME_LENGTH = 30;

function characterCount(value) {
  return Array.from(value).length;
}
```

`normalizedGroupName()` 与 `validateTemplateInput()` 使用对应常量返回明确错误。

- [ ] **Step 4: 写入失败 UI 检查**

断言四个名称输入入口包含 `maxlength="${MAX_*_NAME_LENGTH}"`，分类名称使用 `.prompt-category-name`，并检查 tabs、分组行和模板列表名称均有 `text-overflow: ellipsis`。

- [ ] **Step 5: 运行 UI 检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，缺少 maxlength 或省略样式。

- [ ] **Step 6: 实现输入限制与省略展示**

导入两个常量；模板名称、分组新增和分组编辑输入框设置 `maxlength`。分类 tab 将名称和数量拆为独立 span；模板列表 `strong` 与 `.prompt-group-name` 使用单行省略。

- [ ] **Step 7: 完整验证并提交**

```bash
rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates
rtk node "mace-canvas/frontend/scripts/check-text-node-style.mjs"
rtk node "mace-canvas/frontend/scripts/check-theme-support.mjs"
rtk npm.cmd --prefix "mace-canvas/frontend" run build
rtk git diff --check
rtk git add mace-canvas/frontend/src/promptTemplateState.js mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-state.mjs mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
rtk git commit -m "限制分组与模板名称长度"
```

Expected: 全部检查退出码为 0，服务正常，提交不推送。

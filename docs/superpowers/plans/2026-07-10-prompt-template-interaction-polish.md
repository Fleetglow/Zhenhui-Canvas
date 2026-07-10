# 提示词模板库交互与样式完善 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完成模板库 Tooltip、表单草稿、当前分组默认值、固定操作区、统一遮罩与跨浏览器滚动条。

**Architecture:** 在 `PromptTemplateLibrary` 的 UI 状态中加入模板草稿，所有表单渲染和提交都读取草稿；视觉规则集中放入模板库 CSS。现有静态 UI 检查用于验证结构与关键样式，状态层接口保持不变。

**Tech Stack:** 原生 JavaScript、CSS、Node.js 检查脚本、Vite。

## Global Constraints

- Tooltip 文案必须为“复制提示词到剪切板”“追加到文本节点”“替换文本节点内容”。
- 当前分组为具体分组时新增模板默认使用该分组，“全部”使用“默认”。
- 遮罩必须使用 `Colors/Neutral/Neutral Alpha/2` 和 `blur(18px)`。
- 滚动条轨道使用 `Neutral Alpha/3`，滑块使用 `Neutral Alpha/8`。
- 不新增第三方依赖，不推送远程仓库。

---

### Task 1: 交互状态与视觉规则

**Files:**
- Modify: `mace-canvas/frontend/src/PromptTemplateLibrary.js`
- Modify: `mace-canvas/frontend/src/prompt-template-library.css`
- Test: `mace-canvas/frontend/scripts/check-prompt-template-ui.mjs`

**Interfaces:**
- Produces: `ui.templateDraft`、`createTemplateDraft()`、`syncTemplateDraft()`。
- Consumes: `ui.groupId`、`DEFAULT_GROUP_ID`、`validateTemplateInput()`、现有模板表单提交流程。

- [ ] **Step 1: 写入失败的 UI 回归检查**

```js
assert.match(component, /data-tooltip="复制提示词到剪切板"/);
assert.match(component, /data-tooltip="追加到文本节点"/);
assert.match(component, /data-tooltip="替换文本节点内容"/);
assert.match(component, /templateDraft/);
assert.match(component, /this\.ui\.groupId === 'all' \? DEFAULT_GROUP_ID : this\.ui\.groupId/);
assert.match(css, /\.prompt-template-categories\s*\{[^}]*gap:\s*0/s);
assert.match(css, /backdrop-filter:\s*blur\(18px\)/);
assert.match(css, /scrollbar-color:\s*var\(--Colors-Neutral-Neutral-Alpha-8\)\s+var\(--Colors-Neutral-Neutral-Alpha-3\)/);
assert.match(css, /::-webkit-scrollbar-thumb[^{]*\{[^}]*var\(--Colors-Neutral-Neutral-Alpha-8\)/s);
```

- [ ] **Step 2: 运行检查并确认失败**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: FAIL，提示缺少 Tooltip、草稿状态或新样式规则。

- [ ] **Step 3: 实现模板表单草稿**

```js
createTemplateDraft(template = null) {
  return template
    ? { name: template.name, groupId: template.groupId, content: template.content }
    : {
        name: '',
        groupId: this.ui.groupId === 'all' ? DEFAULT_GROUP_ID : this.ui.groupId,
        content: '',
      };
}

syncTemplateDraft(form) {
  const data = new FormData(form);
  this.ui.templateDraft = {
    name: String(data.get('name') || ''),
    groupId: String(data.get('groupId') || ''),
    content: String(data.get('content') || ''),
  };
}
```

进入新增或编辑模式时初始化 `templateDraft`；表单 `input` 和 `change` 事件同步草稿；校验、渲染和保存使用草稿；取消或保存成功后设为 `null`。

- [ ] **Step 4: 实现 Tooltip 与布局样式**

为三个操作按钮增加 `class="prompt-tooltip"` 和对应 `data-tooltip`。用 `.prompt-tooltip::before`、`.prompt-tooltip::after`、`:hover` 与 `:focus-visible` 实现深色气泡和箭头；操作区与按钮设置 `flex-shrink: 0`，标题容器设置 `min-width: 0`。

- [ ] **Step 5: 实现遮罩与滚动条样式**

```css
.prompt-template-backdrop,
.prompt-layer-backdrop {
  background: var(--Colors-Neutral-Neutral-Alpha-2);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
}

.prompt-template-list,
.prompt-template-content-panel p,
.prompt-group-list {
  scrollbar-width: thin;
  scrollbar-color: var(--Colors-Neutral-Neutral-Alpha-8) var(--Colors-Neutral-Neutral-Alpha-3);
}
```

并为这些滚动容器补充 WebKit `::-webkit-scrollbar`、track 和 thumb 规则，保持横向 tabs 的滚动条隐藏规则不变。

- [ ] **Step 6: 运行 UI 检查并确认通过**

Run: `rtk node "mace-canvas/frontend/scripts/check-prompt-template-ui.mjs"`

Expected: `prompt template UI checks passed`。

- [ ] **Step 7: 完整验证并提交**

```powershell
rtk npm.cmd --prefix "mace-canvas/frontend" run test:templates
rtk node "mace-canvas/frontend/scripts/check-text-node-style.mjs"
rtk node "mace-canvas/frontend/scripts/check-theme-support.mjs"
rtk npm.cmd --prefix "mace-canvas/frontend" run build
rtk git diff --check
rtk git add mace-canvas/frontend/src/PromptTemplateLibrary.js mace-canvas/frontend/src/prompt-template-library.css mace-canvas/frontend/scripts/check-prompt-template-ui.mjs
rtk git commit -m "完善模板库交互与样式"
```

Expected: 所有检查退出码为 0，服务保持可访问，提交后工作树干净且不推送。

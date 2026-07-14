# 主要按钮气泡 Hover 动效 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为文本节点运行按钮和提示词模板库的两个替换按钮增加使用现有设计变量的共享气泡 Hover 动效。

**Architecture:** 使用一个全局语义类 `.primary-bubble-effect` 显式标记目标按钮，CSS 仅提供伪元素气泡和 Active 缩放，不覆盖按钮现有尺寸、颜色和业务样式。回归检查通过读取源码确认三个目标、设计变量、关键帧和 reduced-motion 规则均存在。

**Tech Stack:** 原生 JavaScript、HTML、CSS、Node.js `assert`、Vite

---

## 文件结构

- `frontend/src/NodeManager.js`：给文本节点运行按钮挂载共享动效类。
- `frontend/src/PromptTemplateLibrary.js`：给网格卡片和详情页的替换按钮挂载共享动效类。
- `frontend/index.html`：定义全局共享气泡动效、关键帧和减少动态效果规则。
- `frontend/scripts/check-prompt-template-ui.mjs`：增加目标按钮与 CSS 规则的源码级回归检查。

### Task 1: 增加失败的源码回归检查

**Files:**
- Modify: `frontend/scripts/check-prompt-template-ui.mjs:1-45`

- [ ] **Step 1: 在现有基础断言后加入目标按钮检查**

在读取 `component`、`html` 和 `nodeManager` 后加入：

```js
const bubbleEffectClass = "primary-bubble-effect";
const runButtonClasses = nodeManager.match(/<button class="([^"]*text-node-run-btn[^"]*)"/)?.[1] || "";
const replaceButtonClasses = [...component.matchAll(
  /<button class="([^"]*prompt-primary-button[^"]*)"[^>]*data-action="apply-template"[^>]*data-mode="replace"/g,
)].map((match) => match[1]);

assert.ok(runButtonClasses.includes(bubbleEffectClass), "text node run button must use bubble effect");
assert.equal(replaceButtonClasses.length, 2, "grid and detail replace buttons must both exist");
assert.ok(
  replaceButtonClasses.every((classes) => classes.includes(bubbleEffectClass)),
  "all replace buttons must use bubble effect",
);
assert.match(html, /\.primary-bubble-effect\s*\{[^}]*--primary-bubble-color:\s*var\(--Colors-Neutral-Neutral-12\)/s);
assert.match(html, /\.primary-bubble-effect:hover::before\s*\{/);
assert.match(html, /\.primary-bubble-effect:hover::after\s*\{/);
assert.match(html, /@keyframes primaryBubbleTop/);
assert.match(html, /@keyframes primaryBubbleBottom/);
assert.match(html, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*\.primary-bubble-effect:active/s);
assert.doesNotMatch(html, /#7d2ae8/i, "bubble effect must not hardcode the source color");
```

- [ ] **Step 2: 运行检查并确认新断言首先失败**

Run:

```powershell
cd frontend
node scripts/check-prompt-template-ui.mjs
```

Expected: FAIL，首个新错误为 `text node run button must use bubble effect`。

### Task 2: 给三个目标按钮挂载共享类

**Files:**
- Modify: `frontend/src/NodeManager.js:254`
- Modify: `frontend/src/PromptTemplateLibrary.js:128`
- Modify: `frontend/src/PromptTemplateLibrary.js:566`

- [ ] **Step 1: 修改文本节点运行按钮**

将按钮类名改为：

```html
<button class="text-node-run-btn primary-bubble-effect" type="button" aria-label="运行">
```

只追加类名，不改动图标和事件绑定。

- [ ] **Step 2: 修改模板网格卡片替换按钮**

将网格卡片按钮类名改为：

```html
<button class="prompt-primary-button primary-bubble-effect" type="button" data-action="apply-template" data-mode="replace" data-template-id="${template.id}">
```

- [ ] **Step 3: 修改模板详情页替换按钮**

将详情页按钮类名改为：

```html
<button class="prompt-primary-button primary-bubble-effect prompt-tooltip" type="button" data-action="apply-template" data-mode="replace" data-tooltip="替换文本节点内容">
```

保留 `prompt-tooltip`，避免破坏现有提示层。

### Task 3: 实现共享气泡动效

**Files:**
- Modify: `frontend/index.html:764`，放在文本节点运行按钮样式之后、`.canvas-text-toolbar` 之前

- [ ] **Step 1: 添加共享基础规则和 Active 状态**

```css
.primary-bubble-effect {
  --primary-bubble-color: var(--Colors-Neutral-Neutral-12);
  position: relative;
  isolation: isolate;
  overflow: visible;
  transition: background-color .15s ease, opacity .15s ease, transform .2s ease;
}
.primary-bubble-effect:active {
  transform: scale(.96);
}
.primary-bubble-effect::before,
.primary-bubble-effect::after {
  position: absolute;
  left: 50%;
  z-index: -1;
  width: 150%;
  height: 100%;
  content: "";
  pointer-events: none;
  transform: translateX(-50%);
  background-repeat: no-repeat;
}
```

- [ ] **Step 2: 添加顶部气泡规则**

```css
.primary-bubble-effect:hover::before {
  top: -70%;
  background-image:
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, transparent 20%, var(--primary-bubble-color) 20%, transparent 30%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, transparent 10%, var(--primary-bubble-color) 15%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%);
  background-position: 50% 120%;
  background-size: 10% 10%, 20% 20%, 15% 15%, 20% 20%, 18% 18%, 10% 10%, 15% 15%, 10% 10%, 18% 18%;
  animation: primaryBubbleTop .6s ease;
}

@keyframes primaryBubbleTop {
  0% {
    background-position: 5% 90%, 10% 90%, 10% 90%, 15% 90%, 25% 90%, 25% 90%, 40% 90%, 55% 90%, 70% 90%;
  }
  50% {
    background-position: 0% 80%, 0% 20%, 10% 40%, 20% 0%, 30% 30%, 22% 50%, 50% 50%, 65% 20%, 90% 30%;
  }
  100% {
    background-position: 0% 70%, 0% 10%, 10% 30%, 20% -10%, 30% 20%, 22% 40%, 50% 40%, 65% 10%, 90% 20%;
    background-size: 0 0, 0 0, 0 0, 0 0, 0 0, 0 0, 0 0, 0 0, 0 0;
  }
}
```

- [ ] **Step 3: 添加底部气泡规则**

```css
.primary-bubble-effect:hover::after {
  bottom: -70%;
  background-image:
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, transparent 10%, var(--primary-bubble-color) 15%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%),
    radial-gradient(circle, var(--primary-bubble-color) 20%, transparent 20%);
  background-position: 50% 0%;
  background-size: 15% 15%, 20% 20%, 18% 18%, 20% 20%, 15% 15%, 20% 20%, 18% 18%;
  animation: primaryBubbleBottom .6s ease;
}

@keyframes primaryBubbleBottom {
  0% {
    background-position: 10% -10%, 30% 10%, 55% -10%, 70% -10%, 85% -10%, 70% -10%, 70% 0%;
  }
  50% {
    background-position: 0% 80%, 20% 80%, 45% 60%, 60% 100%, 75% 70%, 95% 60%, 105% 0%;
  }
  100% {
    background-position: 0% 90%, 20% 90%, 45% 70%, 60% 110%, 75% 80%, 95% 70%, 110% 10%;
    background-size: 0 0, 0 0, 0 0, 0 0, 0 0, 0 0, 0 0;
  }
}
```

- [ ] **Step 4: 添加减少动态效果规则**

```css
@media (prefers-reduced-motion: reduce) {
  .primary-bubble-effect {
    transition: background-color .15s ease, opacity .15s ease;
  }
  .primary-bubble-effect:hover::before,
  .primary-bubble-effect:hover::after {
    background-image: none;
    animation: none;
  }
  .primary-bubble-effect:active {
    transform: none;
  }
}
```

### Task 4: 回归验证

**Files:**
- Verify: `frontend/src/NodeManager.js`
- Verify: `frontend/src/PromptTemplateLibrary.js`
- Verify: `frontend/index.html`
- Verify: `frontend/scripts/check-prompt-template-ui.mjs`

- [ ] **Step 1: 运行模板 UI 源码检查**

Run:

```powershell
cd frontend
node scripts/check-prompt-template-ui.mjs
```

Expected: 新增气泡动效断言全部通过。当前脚本可能继续在既有的 `missing bottom action copy-template` 断言处失败；若失败位置仍为该旧断言，应记录为与本改动无关，不扩大范围修复。

- [ ] **Step 2: 运行完整模板检查**

Run:

```powershell
cd frontend
npm run test:templates
```

Expected: 状态检查通过；UI 检查中的新增断言通过。允许仅剩已知旧断言 `missing bottom action copy-template`。

- [ ] **Step 3: 构建前端**

Run:

```powershell
cd frontend
npm run build
```

Expected: PASS，Vite 构建成功且无语法错误。

- [ ] **Step 4: 检查改动范围**

Run:

```powershell
git diff --check
git diff -- frontend/src/NodeManager.js frontend/src/PromptTemplateLibrary.js frontend/index.html frontend/scripts/check-prompt-template-ui.mjs
```

Expected: 无空白错误；仅包含共享类、气泡 CSS 和对应回归断言，不覆盖当前工作区中的连接逻辑及网格宽度改动。

- [ ] **Step 5: 不自动提交或推送**

依据仓库协作规则，本次执行结束后保留工作区改动；只有用户明确要求时才使用中文提交信息提交，且不自动推送。

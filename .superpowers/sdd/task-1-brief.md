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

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

# 开发日志

## 2026-07-07

### 今日完成

- 将节点渲染从 Pixi 贴图方案迁移为 DOM/SVG 覆盖层，文本和图标在放大后保持清晰。
- 新增共享内联图标注册表 `frontend/src/icons.js`，移除运行时从 `public/icons` 读取 SVG 的依赖。
- 修复画布基础交互：
  - 鼠标滚轮默认缩放视图。
  - 中键和空格按下可平移视图。
  - 空白处左键拖动平移，空白处点击取消节点选中。
  - Shift 点选支持多选和再次点选取消。
  - Shift 拖动支持框选节点。
  - Ctrl+A 支持全选节点。
  - Delete / Backspace 支持删除选中节点。
- 修复小地图刷新：
  - 创建、移动、选中、删除节点后实时刷新。
  - 拖动节点过程中小地图同步更新。
  - 选中节点和未选中节点缩略图颜色使用设计变量区分。
- 按 Figma 与导出的变量更新 UI：
  - 接入亮暗模式设计变量。
  - 修正画布点阵网格颜色、尺寸和不随缩放变化的规则。
  - 修正文本节点默认、hover、选中状态样式。
  - 文本节点按钮增加 hover 背景状态。
  - 修正左上角项目控件结构：外层 logo 独立，项目名称为 panel 容器包裹内部按钮，只有内部按钮有 hover。
  - 右侧工具条 padding 调整为 4px。
- 清理旧静态图标资源：
  - 删除 `frontend/public` 中不再使用的 SVG 图标。
  - `frontend/dist` 作为构建产物可删除，后续由 `npm run build` 重新生成。

### 新增检查脚本

- `frontend/scripts/check-dom-node-rendering.mjs`
- 扩展以下检查脚本，覆盖 DOM/SVG 节点、画布交互、小地图、主题变量和文本节点样式：
  - `check-canvas-interactions.mjs`
  - `check-minimap-refresh.mjs`
  - `check-node-delete.mjs`
  - `check-text-node-style.mjs`
  - `check-theme-support.mjs`

### 验证记录

提交前执行：

```bash
node scripts/check-dom-node-rendering.mjs
node scripts/check-canvas-interactions.mjs
node scripts/check-minimap-refresh.mjs
node scripts/check-node-delete.mjs
node scripts/check-text-node-style.mjs
node scripts/check-theme-support.mjs
node scripts/check-grid-style.mjs
node scripts/check-token-source.mjs
npm run build
```

### 后续建议

- 下一步优先接入连接点拖拽连线，让节点图真正形成可编辑流程。
- 文本节点后续需要补充双击编辑、模板库、翻译和优化提示词的实际交互。
- 生成节点和图片节点还需要接入真实后端能力与持久化。

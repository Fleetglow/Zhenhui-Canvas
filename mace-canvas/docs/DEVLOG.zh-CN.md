# 开发日志

## 2026-07-09

### 今日完成

- 优化文本节点 hover 与端口交互：
  - 文本节点 hover 改为柔和浮起，保留默认边框并使用 `--panel-shadow`。
  - 选中态边框统一为 1px，并使用设计变量颜色。
  - 端口 hover 时填充色与描边一致，命中区域扩大，提升连线触发体验。
- 清理工作区规则与交接文档：
  - 弃用 `.workbuddy/` 相关规则，并将 `.workbuddy/` 加入忽略。
  - 移除旧交接文档，保留当前中文交接文档。
- 完成右下角地图控件功能：
  - 小地图开关、画布网格开关、吸附开关、快捷键弹窗、100% 视图重置均接入实际功能。
  - 吸附粒度统一为 12px，并修复 `gridSize` fallback 与默认值不一致的问题。
  - 视图重置支持优先聚焦当前选中节点、上一次选中节点，否则居中原点。
  - 新增 `F` 快捷键：有选中节点时聚焦选中节点，无选中节点时聚焦所有节点。
- 实现画布背景色自定义面板：
  - 右上角工具条第一个按钮接入背景色设置。
  - 自定义 HSV 色板支持大色板和 Hue 条直接拖动。
  - 支持 Hex 输入、重置、预设色、最近使用色。
  - 亮色模式和暗色模式下背景色、预设色、最近使用色互相独立。
- 实现节点尺寸调整：
  - 节点 hover、选中、拖动 resize 时显示右下角 resize 控件。
  - 当前默认尺寸作为最小尺寸，调整后同步节点 DOM、小地图和连线。
  - 小地图节点尺寸读取真实节点宽高。
- 完善文本节点编辑与参数浮层：
  - 双击文本节点进入编辑状态，点击空白处退出编辑。
  - 默认状态文本区域不拦截拖拽，仍保持抓手指针；编辑态才切换为文本编辑交互。
  - 单击文本节点显示参数浮层，浮层位于节点下方并居中，编辑态隐藏浮层。
  - 主文本区与浮层 prompt 区支持空状态提示，清空后恢复 placeholder，且 placeholder 不影响光标位置。
  - 浮层 prompt 区可编辑，并支持底部胶囊控件拖拽调整高度。
  - 使用用户导出的 SVG 替换浮层平台、模型、运行图标，图标颜色改为 `currentColor` 以适配暗色模式。
  - 文本节点底部模板库、翻译、优化三个按钮统一置于左侧，模板库仅保留图标，并增加悬停提示。
- 调整节点与浮层视觉细节：
  - 节点 hover 边框颜色改为 `--Colors-Neutral-Neutral-Alpha-7`。
  - `--panel-shadow` 使用 `--Colors-Neutral-Neutral-Alpha-3` 作为颜色来源。
  - 文本节点参数浮层去掉阴影，只保留边框和背景。
  - 浮层运行按钮增加 hover 状态，hover 背景为 `--Colors-Neutral-Neutral-11`。
  - 节点 resize 控件降低透明度并改为圆角样式。
  - 浮层 prompt 高度调节胶囊扩大命中区域，减少拖动延迟感。
- 修复框选矩形层级：
  - Shift 拖动框选时，框选矩形提高到节点和普通 UI 上方，避免被节点遮挡。
  - 框选矩形层级最终提升到 `z-index: 900`，降低后续新增画布元素再次遮挡的风险。

### 今日提交

- `682a74a` 优化文本节点 hover 视觉、扩展端口命中区并清理工作区遗留
- `8d2ba89` 实现地图控件按钮功能并新增 F 键聚焦
- `1e43ab1` 实现画布背景色自定义面板
- `d723a6d` 完善文本节点交互与样式
- `e39d4e0` 提升框选浮层的层级，避免被其他页面元素遮挡

### 验证记录

- 多次执行 `npm run build`，均构建通过。
- 针对修改过的 `index.html`、`main.js`、`NodeManager.js` 执行诊断检查，未发现新增诊断错误。
- 提交后确认工作区干净。

### 后续建议

- 文本节点参数浮层后续可继续接入真实平台、模型选择和运行逻辑。
- 模板库、翻译、优化按钮目前完成布局与提示，后续需要接入具体功能。
- 节点 resize、框选、多选已具备基础交互，后续可补充更多边界场景的自动检查脚本。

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

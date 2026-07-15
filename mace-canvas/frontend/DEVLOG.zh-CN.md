# Mace Canvas 前端开发日志

## 2026-07-15 23:55

### 生成节点六状态实现 + 数量参数修正

**实现内容**：
1. **六状态 DOM 重构**
   - Idle 状态：`.generation-idle-shell` + `.generation-idle-inner` 虚线框填满容器
   - 生成中/成功/失败：`.generation-single-state` 或 `.generation-multi-grid` 根据 `results.length` 动态切换
   - 移除 `.canvas-gen-node-content` 内的 `.generation-input-list`，统一放入参数面板

2. **样式层次与尺寸**
   - Idle 虚线框：12px/16px 字号，10px gap，浅色背景 `rgba(0, 0, 85, 0.02)`
   - 单图容器：16px 水平 inset + padding
   - 多图网格：2 列 grid，8px gap，12px padding
   - 结果 tile：时间徽章 + 状态内容（生成中/成功图片/错误信息）

3. **数量参数逻辑修正**
   - `data.count`（参数设置）：用户选择生成数量，仅用于生成请求
   - `data.results.length`（实际结果）：决定布局（单图 300px / 多图 512px）和网格渲染
   - `getGenerationHeight()`、`applyGenerationRatio()`、`renderGenerationBody()` 均改用 `results.length`
   - 参数调整不再影响生成中或已完成节点的尺寸

**验证状态**：
- ✅ 回归检查通过（`check-generation-node.mjs`）
- ✅ 样式结构验证通过（idle/single/multi/tile）
- ✅ 尺寸计算验证通过（单图/多图高度计算）
- ✅ 生产构建成功

**改动文件**：
- `index.html`：六状态样式定义（idle/single/multi/tile）
- `src/NodeManager.js`：六状态 DOM 生成 + 数量参数逻辑修正
- `scripts/check-generation-node.mjs`：回归检查更新以匹配新逻辑

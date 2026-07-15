# Mace Canvas 前端 - Agent 交接文档

## 当前状态（2026-07-15 23:55）

### 最新完成

**生成节点六状态实现 + 数量参数修正**（2026-07-15 23:55）
- 六状态 DOM 重构：idle/generating/success/error，单图/多图动态切换
- Idle 虚线框样式修正：填满容器，12px 字号，10px gap
- 数量参数逻辑修正：`data.count`（参数设置）与 `data.results.length`（实际布局）分离
- 布局计算改用 `results.length`，参数调整不影响生成中/已完成节点

### Git 状态提醒

**⚠️ 未提交改动**（需提交）：
- `index.html`：六状态样式（idle shell/inner, single-state, multi-grid, tile）
- `src/NodeManager.js`：六状态 DOM 生成 + 数量参数逻辑修正
- `scripts/check-generation-node.mjs`：回归检查更新

**下次启动前**：
1. 提交当前改动（六状态实现 + 数量参数修正）
2. 验证开发服务器：`npm run dev`（http://localhost:3004）

### 核心架构

**技术栈**：
- 构建：Vite 5.4.21
- 渲染：PixiJS 8.x（WebGL 画布）+ DOM 覆盖层（节点 UI）
- 设计令牌：Figma Variables → CSS Custom Properties

**目录结构**：
```
frontend/
├── index.html              # 单文件入口（内联全局样式）
├── src/
│   ├── main.js            # 应用入口（PixiJS + 交互）
│   ├── NodeManager.js     # 节点 DOM 管理（文本/生成/图像节点）
│   ├── ConnectionManager.js # 节点连线管理（PixiJS Graphics）
│   ├── ViewportCulling.js  # 视口裁剪优化
│   └── icons.js           # SVG 图标库
├── scripts/
│   └── check-generation-node.mjs # 生成节点回归检查
└── tokens/                # Figma 设计令牌（自动生成）
```

### 生成节点状态机

**六状态定义**：
1. **idle**：初始状态，虚线框提示"双击可上传素材，可直接生成"
2. **generating（单图）**：单张生成中，显示进度 spinner + 时间徽章
3. **generating（多图）**：多张生成中，2×2 网格，每个 tile 独立进度
4. **success（单图）**：单张完成，显示图片 + 完成时间
5. **success（多图）**：多张完成，2×2 网格显示所有结果
6. **error**：生成失败，显示错误信息

**状态切换逻辑**（`NodeManager.js`）：
- `data.status`：节点全局状态（idle / generating / success / error）
- `data.results`：结果数组，每项包含 `{ status, url, elapsed, error }`
- `data.count`：参数设置，仅用于生成请求
- **布局决策**：`data.results.length > 1` → 多图网格（512px），否则单图（300px）

**DOM 结构**：
```html
<div class="canvas-node canvas-node-generation">
  <div class="canvas-node-card">
    <div class="canvas-node-content canvas-gen-node-content">
      <!-- 状态舞台（根据 status 和 results.length 动态切换） -->
      <div class="generation-idle-shell">...</div>
      <div class="generation-single-state">...</div>
      <div class="generation-multi-grid">...</div>
      
      <!-- 参数面板（固定结构） -->
      <div class="generation-node-params-panel">
        <div class="generation-input-list">...</div>
        <div class="generation-prompt-box">...</div>
        <div class="generation-params-footer">...</div>
      </div>
    </div>
  </div>
</div>
```

### 开发服务器

**启动**：`npm run dev`（监听 http://localhost:3004）
**构建**：`npm run build`（输出到 `dist/`）

**当前状态**：开发服务器运行中（后台进程）

### 下一步建议

1. **视觉确认**：访问 http://localhost:3004，测试六状态节点和数量参数调整
2. **提交代码**：六状态实现 + 数量参数修正
3. **功能集成**：
   - 实现 `runGeneration()` 生成逻辑（调用后端 API）
   - 实现结果更新机制（轮询或 WebSocket）
   - 添加重试/取消/重新生成交互

### 调试技巧

**回归检查**：`node scripts/check-generation-node.mjs`
**检查点**：
- 六状态 DOM 结构
- 参数面板布局顺序（inputs → prompt → footer）
- 数量参数逻辑（count vs results.length）
- 样式定义（idle shell/inner, multi-grid, tile）

**常见问题**：
- Idle 虚线框不填满 → 检查 `.generation-idle-shell` 的 `align-items: stretch`
- 多图网格错位 → 检查 `.generation-multi-grid` 的 `grid-template-columns: repeat(2, minmax(0, 1fr))`
- 参数调整影响布局 → 确认 `getGenerationHeight()` 等函数使用 `results.length` 而非 `count`

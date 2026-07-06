# Mace Canvas（猫猫画布）— 项目交接文档

> 给下一位开发者（Codex）的交接说明。撰写于 2026-07-06。
> 本项目是一个用于 AI 图像创作的无限画布节点图工具（类似 ComfyUI，但更直观）。前端 MVP 大部分已可用；后端目前是占位桩（stub）。

---

## 1. 这是什么

一个基于网页的无限画布工具，用户用**节点图**来搭建 AI 图像生成工作流：

- **文本节点（Text）** → 提示词输入（也可由图片反推提示词）
- **生成节点（Generation）** → 调用 OpenAI 兼容的图像 API，结果直接展示在节点上
- **图像节点（Image）** → 上传/预览的图片，可作为下游输入

连线顺序是 文本 → 生成 → 图像。MVP 范围**仅图像**（视频以后再做）。目标 API 是**任意 OpenAI 兼容端点**（baseURL / key / model 可配置）。

Figma 设计稿：fileKey `Z7YKAHsxlsBKkGxscb8PeT`。UI 必须 100% 还原 Figma。

---

## 2. 技术栈与运行方式

| 层 | 技术 |
|----|------|
| 前端 | **PixiJS v8**（WebGL）+ **Vite 5**，纯 JS（无框架） |
| UI 外壳 | HTML/CSS 覆盖层（`index.html`）；PixiJS 只负责渲染画布 |
| 后端 | **Python FastAPI**（仅占位桩 — 返回 mock 数据） |
| 设计变量 | Figma Variables 导出为 `.tokens.json` → 生成 `design-tokens.js/css` |

运行前端：
```bash
cd mace-canvas/frontend
npm install
npm run dev        # 当前运行在 http://localhost:3004（3000/3003 端口被占用）
```
运行后端（当前前端不依赖后端，尚未调用任何接口）：
```bash
cd mace-canvas/backend
pip install fastapi uvicorn
python main.py      # :8000
```
修改 Figma 变量后重新生成设计 token：
```bash
npm run tokens      # 运行 scripts/build-tokens.mjs
```

---

## 3. 目录与模块地图

```
mace-canvas/
├── frontend/
│   ├── index.html              # UI 外壳：canvas-container、toolbar、context-menu、minimap DOM
│   ├── public/icons/           # SVG 图标，必须用英文文件名（见"避坑提示"）
│   ├── scripts/build-tokens.mjs# Figma .tokens.json → design-tokens.js/css
│   └── src/
│       ├── main.js             # PixiJS 初始化、缩放/平移、节点拖拽、小地图渲染+交互、菜单
│       ├── NodeManager.js      # 节点创建、渲染、选中、拖拽（PixiJS）
│       ├── ConnectionManager.js# 连线（贝塞尔）+ 拖拽连线逻辑 — 尚未接入 UI 事件
│       ├── Canvas.js           # 未使用的占位桩（2D canvas 封装，历史遗留）— 可安全删除
│       ├── QuadTree.js         # 空间索引 — 已实现，未接入渲染循环
│       ├── ViewportCulling.js  # 视口剔除辅助 — 已实现，未接入
│       ├── design-tokens.js/.css/.dark.css/.radius.css  # 自动生成，勿手动编辑
├── backend/
│   └── main.py                 # FastAPI 桩：/api/health、/api/generate(mock)、/api/image-to-text(mock)、/api/config
└── docs/
    └── HANDOVER.zh-CN.md       # 本文件
```

### 模块职责
- **`main.js`** — 持有 `state`（app、world 容器、scale、position、各 manager）。负责滚轮缩放、平移、节点拖拽、小地图、右键菜单、窗口 resize。它是总调度器。
- **`NodeManager.js`** — 把每个节点构建为一个 `PIXI.Container`（背景图形 + 内容 + 连接点 + 标签）。持有 `this.nodes` 这个 Map。拖拽逻辑在这里，但由 `main.js` 的 pointermove 驱动（见坐标系约定）。
- **`ConnectionManager.js`** — 已有 `createConnection`、`redrawConnection`、`startDrawConnection` / `updateDrawingConnection` / `finishDrawConnection`。**这些已实现，但从未被 UI 事件调用** — 这是最大的缺失部分。

---

## 4. 已完成的功能

- [x] 无限画布：网格、滚轮缩放（2%–1000%，向光标位置缩放）、平移（中键拖拽 或 Alt+左键拖拽）、窗口 resize
- [x] 节点：通过右键菜单或双击空白处创建（3 种类型：text / generation / image）
- [x] 节点渲染还原 Figma（白卡片，12px 圆角，300×200，连接点，类型标签）
- [x] 节点拖拽（坐标 bug 已修复 — 见"避坑提示"）
- [x] 节点选中 / 取消选中
- [x] 小地图：HTML-div 渲染节点，全局概览模式，点击/拖拽可平移视口
- [x] 连线**数据模型 + 绘制**：`ConnectionManager` 能画贝塞尔连线及临时拖拽线
- [x] 来自 Figma 的设计变量管道

## 5. 未完成的功能（按优先级）

**P0 — 让节点图真正能连线**
1. **接入连线拖拽。** 在 `NodeManager.drawConnectionPoints` 里，输出/输入点已设 `eventMode='static'`，但没有 pointer 事件处理器。需要：
   - 在输出点上 `pointerdown` → `connectionManager.startDrawConnection(nodeId)`
   - 画布上 `pointermove` → `connectionManager.updateDrawingConnection(worldX, worldY)`（用和节点拖拽相同的方式计算世界坐标）
   - 在输入点上 `pointerup` → `connectionManager.finishDrawConnection(targetNodeId)`
   - 在别处 `pointerup` → `connectionManager.cancelDrawConnection()`
   - 当任一端点节点移动时重绘连线（`NodeManager.updateDrag` 应为相关连线调用 `connectionManager.redraw()`）。

**P1 — 节点功能**
2. **文本节点编辑：** 双击打开文本编辑器（覆盖在节点上的 HTML `<textarea>`，或 PixiJS 文本输入）。存入 `node.data.text`。
3. **生成节点：** 点击"生成"按钮 → 向后端 `/api/generate` POST 提示词 + apiConfig → 把返回的图片渲染到节点上（并自动成为图像节点可消费的輸出）。
4. **图像节点：** 双击 → 文件选择 → 加载图片 → 显示。生成的结果也应能作为图像节点拖入。
5. **文本节点的"翻译 / 优化提示词"按钮**（调用 LLM 端点 — 后端桩已存在但是 mock）。

**P2 — 后端与持久化**
6. **真实后端：** 把 mock 的 `/api/generate` 替换为真实的 OpenAI 兼容调用（baseURL/key/model 来自请求或已存配置）。支持流式/进度。
7. **保存/加载图：** 把 `nodes` + `connections` 序列化为 JSON（localStorage 或后端）。当前没有任何持久化。
8. **把 QuadTree + ViewportCulling 接入渲染循环**，用于大规模节点图（文件存在但是死代码）。
9. **预览节点**真实行为（用于整理图片的容器）。
10. **暗色模式**（tokens-dark.css 已存在；需要主题切换 + 应用）。

---

## 6. 关键约定（改代码前必读）

### 6.1 PixiJS v8 API（很容易用错）
- 初始化：`const app = new PIXI.Application(); await app.init({...})` — 不是静态的 `Application.init()`。
- 填充/描边：`g.setFillStyle({color, alpha}); g.fill();` 以及 `g.setStrokeStyle({width, color, alpha}); g.stroke();`
  - **不要**用 `g.fill({color})` 或 `g.lineStyle()` — v8 已移除。
  - 虚线描边：`setStrokeStyle({ dashPattern: [4,4] })`。
- 带每角独立圆角的圆角矩形：`g.roundRect(x, y, w, h, [tl, tr, br, bl])`。
- 文本：`new PIXI.Text({ text, style: { fontSize, fill, ... } })`。
- 加载图标纹理：`await PIXI.Assets.load('/icons/xxx.svg')`。

### 6.2 坐标系 — 最重要的坑
有三套坐标系。**所有和节点相关的事情都必须用世界坐标（WORLD coordinates）。**
- **屏幕（Screen）** = 相对画布左上角的 DOM 像素（`e.clientX - rect.left`）。
- **舞台（Stage）** = PixiJS 的 `e.global`（已包含 world transform）。
- **世界（World）** = 画布逻辑坐标，即 `node.container.position` 使用的值。

屏幕 → 世界 的转换：
```js
const rect = canvas.getBoundingClientRect();
const wx = (e.clientX - rect.left - state.position.x) / state.scale;
const wy = (e.clientY - rect.top  - state.position.y) / state.scale;
```
PixiJS 事件 → 世界（在容器 `pointerdown` 内）：
```js
const world = e.getLocalPosition(this.state.world);
```

**为什么重要：** 之前有个 bug，`NodeManager.startDrag` 读取了 `e.global`（舞台坐标），而 `main.js` 的 `updateDrag` 收到的是世界坐标 → 缩放后点击节点会导致节点瞬移。两端必须都保持在世界坐标空间。现在的拖拽路径是唯一的：
- `NodeManager.bindEvents` 的 `pointerdown` → `e.getLocalPosition(world)` → `startDrag(id, node.x, node.y, world.x, world.y)`
- `main.js` 的 `pointermove` → 计算出世界坐标 `(wx,wy)` → `nodeManager.updateDrag(wx, wy)`
- `updateDrag` 执行 `newPos = nodeStart + (pointerNow - pointerStart)` — 全程都是世界坐标。

### 6.3 UI 分层
- `index.html` 的 `#ui-overlay` 承载所有 HTML UI（toolbar、context-menu、minimap）。它位于 PixiJS 画布**之上**。
- PixiJS 画布在 `#canvas-container`（绝对定位，全屏）。
- 节点卡片在 PixiJS 里绘制（不是 DOM），所以它们的"按钮"（生成/模板库等）目前是不可交互的文字 — 需要通过在按钮图形上绑定 `container.on('pointerdown')` 来接线，或后续用 HTML 覆盖层实现。

### 6.4 设计变量
- `NodeManager.js` 里的颜色来自 `design-tokens.js`，通过 `t('Colors.Mauve.6')` 等方式引用。**不要在节点图形里硬编码 hex** — 从 token 取。
- 要改颜色：在 Figma 里改 Variables → 重新导出 `.tokens.json` 到 `frontend/` → 运行 `npm run tokens`。永远不要手动编辑 `design-tokens.*`。
- 圆角规范：面板 12px，菜单项 8px，图标按钮圆形，节点标题栏仅上方两角。

---

## 7. 已知问题 / TODO

- 连线尚未在屏幕上渲染（manager 存在，UI 未接入）— 见 §5 P0。
- 节点"按钮"是装饰性的，没有点击处理器。
- `Canvas.js`、`QuadTree.js`、`ViewportCulling.js` 当前未使用。
- 没有持久化；刷新会丢失整个图。
- 后端接口仅是 mock。

---

## 8. 给 Codex 的建议首个任务

**实现连线拖拽（§5 P0）。** 这是价值最高、最独立、且能让工具真正变成"图"的下一步。`ConnectionManager` 已经具备全部绘制逻辑 — 你只需要：
1. 在 `NodeManager.drawConnectionPoints` 的输出点上加 `pointerdown` → `startDrawConnection`。
2. 在 `main.js` 的 `pointermove` 里，当 `connectionManager.drawingConnection` 处于活动状态时，调用 `updateDrawingConnection(worldX, worldY)`。
3. 在输入点上加 `pointerup` → `finishDrawConnection(nodeId)`；画布 `pointerup` → `cancelDrawConnection`。
4. 在 `NodeManager.updateDrag` 里，移动之后为涉及该节点的连线调用 `state.connectionManager.redraw()`（或 MVP 阶段直接 `redraw()` 全部即可）。

完成之后，文本编辑 + 生成 API 就是自然的 P1 工作。

---

## 9. 环境备注
- 开发端口可能不同（见过 3004）。请查看 `npm run dev` 的输出。
- 图标在 `public/icons/` 中**必须用英文文件名**（中文文件名在 Windows + Vite 下会 404）。
- 操作者（用户）倾向于用原生 JS + Canvas/WebGL 以保证大量节点时的性能 — 保留此约束；未经询问不要引入重型框架。

# Mace Canvas 项目长期笔记

## 技术栈
- 前端：PixiJS v8 + Vite（原生 JS，不用框架）
- 后端：Python FastAPI（规划中，尚未实现）
- 设计：Figma 变量（.tokens.json）+ 图标（英文文件名存 public/icons/）

## 关键约定（重要，反复踩坑）

### PixiJS v8 坐标系统
- `app.init()` 用实例方法：`const app = new PIXI.Application(); await app.init({...})`
- 图形 API：`g.setFillStyle({color}); g.fill();` 和 `g.setStrokeStyle({width,color}); g.stroke();`（不要 `g.fill({color})` 或 `g.lineStyle()`）
- 圆角：`g.roundRect(x, y, w, h, [tl, tr, br, bl])`（四角独立半径）
- 节点真实位置：`node.container.position.x/y`（世界坐标）

### 拖拽坐标：必须统一到世界坐标系
- PixiJS 容器事件（`container.on('pointerdown')`）获取世界坐标：`e.getLocalPosition(this.state.world)`
- DOM 事件（`canvas.addEventListener('pointermove')`）获取世界坐标：`(clientX - rect.left - state.position.x) / state.scale`
- **禁止**在 DOM 事件里用 `e.global`（DOM 事件没有该属性，会 undefined）
- `startDrag` 和 `updateDrag` 的坐标必须同一坐标系，否则缩放后拖拽跳位

### 设计还原
- UI 用 HTML/CSS 层，PixiJS 只负责画布渲染（不要全用 PixiJS 画 UI）
- 圆角：面板 12px、菜单项 8px、图标按钮圆形、节点标题栏仅上两角
- 图标必须英文文件名（Windows + Vite 中文名 404）

## 小地图实现
- 参考 D:\AI\Infinite-Canvas 项目，用 HTML div 渲染节点（非 Canvas 2D）
- 全局概览模式：显示所有节点 + 当前视口，缩放时节点缩略图与视口框都缩放
- `updateTransform()` 里调 `scheduleMinimapRender()`（requestAnimationFrame 节流）
- 点击/拖动小地图平移主视图

## 开发环境
- 端口 3004：http://localhost:3004/
- Figma：fileKey Z7YKAHsxlsBKkGxscb8PeT
- 用户导出变量到 E:\Users\Desktop\变量，图标到 E:\Users\Desktop\icon
- 改 Figma 变量后跑 `npm run tokens`（frontend/ 下）

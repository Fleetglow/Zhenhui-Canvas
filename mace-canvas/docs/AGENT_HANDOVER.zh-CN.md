# 猫猫画布智能体交接文档

更新日期：2026-07-08  
项目根目录：`D:\AI\ZhenHui Canvas`  
前端目录：`D:\AI\ZhenHui Canvas\mace-canvas\frontend`  
当前开发服务：`http://127.0.0.1:3004/`

这份文档给后续接手开发的智能体使用。重点记录当前真实架构、变量规则、验证方式、已知工作区状态和下一步开发建议。

## 1. 必守约定

- 与用户交流必须使用中文。
- 所有 shell 命令必须加 `rtk` 前缀。
- Git 用户名必须是 `Fleetglow`，邮箱必须是 `47961924@qq.com`。
- Git 提交信息必须是中文，不添加额外前缀或后缀。
- 不自动 push，除非用户明确要求。
- 不要回滚用户或其他工具留下的未提交改动。
- `.workbuddy/memory/*` 当前有删除状态残留，不要主动 stage 或提交。
- `frontend/dist` 是构建产物，通常不要提交。

## 2. 项目概况

猫猫画布是一个面向 AI 图像创作的无限画布节点工具。当前主要完成的是前端画布交互、节点 DOM/SVG 渲染、Figma 变量接入和基础视觉还原。后端仍是 FastAPI mock，占位为主。

当前节点类型包括：

- 文本节点：提示词输入和模板、翻译、优化提示词按钮。
- 生成节点：未来用于调用图像生成接口。
- 图片节点：未来用于展示或承载图片输入输出。

节点已经从 Pixi texture 渲染迁移到 DOM/SVG overlay。这样文字和 SVG 图标在放大后保持清晰，不会因为被做成贴图而模糊。

## 3. 运行方式

启动前端：

```bash
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run dev -- --host 127.0.0.1 --port 3004"
```

如果需要后台启动，可以在 `frontend` 工作目录执行：

```bash
rtk cmd /c start /b npm run dev -- --host 127.0.0.1 --port 3004
```

构建：

```bash
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run build"
```

重新生成 Figma 变量：

```bash
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run tokens"
```

## 4. 关键文件

```text
mace-canvas/
  docs/
    AGENT_HANDOVER.zh-CN.md      当前交接文档
    DEVLOG.zh-CN.md              开发日志
  frontend/
    index.html                   UI 外壳、全局样式、DOM overlay 容器
    tokens/
      README.md                  Figma 变量使用规则
      figma/                     Figma 原始导出的 .tokens.json
    scripts/
      build-tokens.mjs           Figma tokens 生成 CSS/JS
      check-token-names.mjs      防止变量名退回旧小写映射
      check-*.mjs                现有回归检查脚本
    src/
      main.js                    画布初始化、缩放平移、快捷键、小地图、主题切换
      NodeManager.js             DOM/SVG 节点创建、渲染、选择、拖动、删除
      ConnectionManager.js       Pixi 连线数据和绘制，端口拖拽尚未完整接入
      icons.js                   行内 SVG 图标注册表
      design-tokens.css          亮色 CSS 变量，自动生成
      design-tokens-dark.css     暗色 CSS 变量，自动生成
      design-tokens-radius.css   圆角变量，自动生成
      design-tokens.js           JS token 映射，自动生成
  backend/
    main.py                      FastAPI mock 后端
```

## 5. Figma 变量规则

当前已经改成“Figma 路径可读命名”。代码里使用的 CSS 变量名必须能直接对应 Figma 变量路径。

规则：

- `/` 转成 `-`
- 空格转成 `-`
- 保留 Figma 中的大小写和词语顺序

示例：

```text
Figma: Colors/Neutral/Neutral/12
CSS:   --Colors-Neutral-Neutral-12

Figma: Colors/Neutral/Neutral Alpha/8
CSS:   --Colors-Neutral-Neutral-Alpha-8

Figma: Text/Main
CSS:   --Text-Main
```

代码应直接使用：

```css
color: var(--Colors-Neutral-Neutral-12);
background: var(--Colors-Neutral-Neutral-Alpha-3);
font-size: calc(var(--Typography-Font-size-14) * 1px);
```

不要再使用旧的小写变量名：

```css
var(--colors-neutral-neutral-12)
var(--text-main)
var(--spacing-8)
```

`--panel-shadow` 和 `--font` 是项目辅助变量，不是 Figma token，可以保留。

变量源文件在：

```text
frontend/tokens/figma
```

这些 JSON 是 Figma 原始导出，不手工改。生成物 `src/design-tokens*.css/js` 也不手工改。

## 6. 当前已完成能力

画布交互：

- 滚轮缩放视图。
- `Alt + 滚轮`、`Ctrl + 滚轮` 仍缩放视图。
- 鼠标中键和空格键平移。
- 左键在空白处拖动平移。
- 点击空白处取消选中。
- 点击节点选择。
- `Shift + 点击节点` 多选，再点已选节点取消选择。
- `Shift + 空白拖动` 框选节点。
- `Ctrl + A` 全选节点。
- `Delete` / `Backspace` 删除选中节点。
- 空白处双击或右键打开创建节点菜单。

节点渲染：

- 节点为 DOM/SVG overlay，不是 Pixi 贴图。
- 文本和图标在缩放后保持清晰。
- 图标来自 `src/icons.js`，不再依赖 `frontend/public`。
- 文本节点样式按 Figma 节点 `574:2768` 调整过。
- 节点按钮有 hover 背景状态。

小地图：

- 创建、移动、拖动、选择、删除节点后实时刷新。
- 拖动节点时小地图缩略图同步变化。
- 选中和未选中节点缩略图颜色区分。
- 小地图使用 `Colors/Neutral/Neutral Alpha/3/11/12` 相关变量。

主题和变量：

- 亮色/暗色模式已接入。
- Theme 变量会解析到 Color scheme 中的 Light/Dark。
- 图标默认颜色使用 `Colors/Neutral/Neutral/12`。
- 图标 hover 只改变背景，不改变图标透明度。
- 背景点阵网格不跟随缩放，点半径为 `1px`。

## 7. 当前验证记录

本次变量命名改造后已经通过：

```bash
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-token-names.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-token-source.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-theme-support.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-text-node-style.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-dom-node-rendering.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-canvas-interactions.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-minimap-refresh.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-node-delete.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-grid-style.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run build"
```

服务已在 `http://127.0.0.1:3004/` 启动过，并确认首页返回 `HTTP 200`。

## 8. Figma 信息

Figma 文件：

```text
https://www.figma.com/design/Z7YKAHsxlsBKkGxscb8PeT/猫猫画布
```

关键节点：

- 文本节点：`574:2768`
- 左上角项目控件：`925:3505`
- 背景网格参考：`155:431`
- 小地图早期参考：`181:21`

做视觉调整前优先看 Figma，再按当前 Figma 可读变量名落代码。

## 9. 当前 Git 状态提醒

本次应提交的范围是 `mace-canvas` 内的变量命名改造、检查脚本、tokens 说明和交接文档。

已知不要提交：

```text
 D .workbuddy/memory/2026-07-03.md
 D .workbuddy/memory/2026-07-06-codex.md
 D .workbuddy/memory/2026-07-06.md
 D .workbuddy/memory/MEMORY.md
```

这些删除不是业务代码改动。

## 10. 架构注意事项

DOM/SVG overlay：

- 节点 DOM 在 `#node-layer` 中。
- Pixi 仍负责底层画布、世界坐标、背景网格、未来连线。
- 不要把节点文本或图标重新 rasterize 成 texture。

坐标：

```js
const rect = canvas.getBoundingClientRect();
const wx = (event.clientX - rect.left - state.position.x) / state.scale;
const wy = (event.clientY - rect.top - state.position.y) / state.scale;
```

节点创建、拖动、框选、连线端口、小地图都要区分屏幕坐标和世界坐标。

事件：

- 鼠标在节点上时仍应能滚轮缩放。
- 中键或空格平移不应被节点 DOM 阻断。
- 节点按钮可以处理 hover/click，但不能破坏基础画布交互。

## 11. 下一步建议

P0：接入节点端口拖拽连线。

建议做法：

1. 在 `NodeManager.js` 的 DOM 输入/输出端口绑定 pointer 事件。
2. 输出端口 pointerdown 开始临时连线。
3. `main.js` 全局 pointermove 用世界坐标更新临时连线。
4. 输入端口 pointerup 完成连线。
5. 空白处 pointerup 或 Escape 取消临时连线。
6. 节点移动和删除时同步重绘/清理相关连线。

P1：文本节点双击编辑。

- 用 DOM textarea 或 contenteditable。
- 编辑时暂停画布快捷键。
- 提交后写回 `node.data.text`。

P1：节点按钮真实交互。

- 模板库面板。
- 翻译提示词。
- 优化提示词。
- 生成按钮接入后端。

P2：后端和持久化。

- 接入真实 OpenAI 兼容图像生成接口。
- 支持 baseURL、key、model 配置。
- 保存/加载 nodes、connections、viewport、theme。

P2：性能优化。

- 接入 `QuadTree.js` 和 `ViewportCulling.js`。
- 大量节点时只同步或渲染视口附近 DOM 节点。


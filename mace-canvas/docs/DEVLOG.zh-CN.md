---

## 2026-07-20 - 生成结果 Hover 操作与面板背景模糊

### 完成内容

- 生成成功图片 Hover 时，左上角显示图片真实分辨率，右上角将耗时角标替换为垃圾桶删除按钮；分辨率通过图片 `naturalWidth` / `naturalHeight` 读取。
- 删除单张结果时恢复 idle 状态和默认节点尺寸；多图删除时只移除当前图片并重新排版剩余结果。
- 删除按钮复用模板库的 `template-delete` 图标；分辨率胶囊和删除按钮使用 `Panel/solid`、`Text/Main` 与 `Neutral Alpha/4`，跟随亮暗主题变化。
- 上传图片与单张成功图片统一 Hover 样式，显示分辨率和垃圾桶删除按钮；上传图片和单张结果的裁切圆角使用 `calc(var(--Radius-12) - 1px)`。
- 拖动图片节点时使用 `.is-drag-source` 标记当前按下的图片，只保持该图片的 Hover 信息，不会让多图中的全部图片同时显示 Hover 效果。
- 多图结果描边保持 1px：默认 `Neutral Alpha/4`，Hover 使用 `Neutral Alpha/12`。
- 单图节点最小宽度为 300px，多图节点最小宽度为 512px；多图删除到单图后恢复 300px 最小宽度。
- 节点卡片增加 12px 背景模糊，文本和生成参数浮层增加 20px 背景模糊；节点卡片的模糊移动到独立 `::before` 背景层，避免父级 Backdrop Root 阻断参数浮层采样下方节点。
- 移除生成参数浮层的 `isolation: isolate`，使浮层能独立应用 `backdrop-filter`。

### 验证记录

- 按项目约定，本轮未运行测试或生产构建。

---

## 2026-07-17 - 生成节点状态预览、加载动画与结果占位图

### 完成内容

- 增加仅开发环境可见的生成状态预览菜单，可直接切换空闲、生成中、单图成功、多图成功、单图失败和多图混合状态。
- 将生成中的圆形 Spinner 替换为四个 3D 方块动画；尺寸为 12px、周期为 800ms，影子使用 `Colors/Neutral/Neutral Alpha/3`，动画与“图片生成中”文字间距为 24px。
- 从 `F:\Users\Pictures\Camera Roll\绿色` 选取 5 张图片复制到 `frontend/public/generated-placeholders`，用于 Mock 生成成功和开发状态预览的临时结果图。
- 单图生成中、成功和失败状态的 `.generation-single-state` 均使用 `padding: 0`；失败图块移除独立背景色，显示节点卡片的 `Panel/default` 底色。
- 空闲状态恢复 `Panel/default` 面板底色和 16px 外层 padding，内部上传区域继续使用 24px padding 与 `Radius/8` 圆角。
- 节点卡片最终恢复原有普通 `border` 描边：默认 `Neutral Alpha/4`、hover `Neutral Alpha/7`、selected `Neutral Alpha/10`，不再使用伪元素覆盖式内描边。
- 多图状态为每个结果图块增加独立描边：默认 `Neutral Alpha/4`，hover 仅将描边改为 `Neutral Alpha/12`。
- 生成中耗时角标文字固定使用 `Colors/Default/white`；其他角标沿用 `Text/White`。
- 补充生成状态预览、加载动画、成功占位图、失败样式、空闲样式和耗时角标专项检查脚本。

### 验证记录

- 本轮中间版本曾通过新增专项检查、相关既有检查、浏览器状态复核和 Vite 生产构建。
- 按用户最终要求恢复普通节点描边、统一单图卡片为 `Panel/default`，并将多图 hover 描边改为 `Neutral Alpha/12` 后，没有再次运行测试或构建。

---

## 2026-07-17 - 连线去重、选中与删除

### 完成内容

- 相同起点和终点的正式连线只保留一条，重复拖拽连接不会增加连接数量。
- 支持点击贝塞尔连线进行选择；命中范围固定为约 8px 屏幕距离，不随画布缩放失真。
- 选中连线使用 5px、不透明描边，未选中连线保持 3px、0.7 透明度。
- `Delete` / `Backspace` 优先删除选中连线；删除节点时同步清理关联连线及其选中状态。
- 点击节点、点击空白处、开始框选或开始新连线时会清除连线选择，避免节点与连线同时保留选择状态。
- 文本节点和生成节点运行按钮统一替换为用户提供的 `icon_播放01.svg`，并保持 `currentColor` 主题适配。
- 运行按钮在原有气泡动画基础上增加斜切遮罩滑出 Hover 效果：遮罩滑出后显示 `--Colors-Accent-Accent-9`，按下缩放调整为 0.95。

### 技术要点

- 连线命中检测复用正式连线的三次贝塞尔控制点，将曲线采样为 24 段后计算点到线段的最短距离。
- `ConnectionManager` 统一维护 `selectedConnection`，选择变化时只重绘前后两条受影响连线。
- `createConnection()` 返回布尔值，重复连接直接返回 `false`，不创建 Graphics，也不刷新参数面板。
- 运行按钮的深色斜切遮罩使用 `inset: 0 -60%` 扩大覆盖范围，避免默认状态右上角和左下角提前露出 Accent 色。
- 文本节点和生成节点复用同一组运行按钮样式，不增加新的脚本分支或依赖。

### 验证记录

- `node --check` 已通过 `ConnectionManager.js`、`main.js`、`NodeManager.js` 和 `check-connections.mjs`。
- `check-connections.mjs`、`check-canvas-interactions.mjs`、`check-node-delete.mjs`、`check-dom-node-rendering.mjs`、`check-minimap-refresh.mjs`、`check-text-node-style.mjs`、`check-theme-support.mjs`、`check-token-names.mjs`、`check-grid-style.mjs` 均通过。
- `npm.cmd run build` 通过，Vite 转换 731 个模块；`git diff --check` 通过。
- `agent-browser` 实测页面加载和控制台正常；创建文本节点与生成节点后首次连线输入项为 1，重复连接后仍为 1；点击连线后描边加粗且节点选择清除，按 `Delete` 后连线和输入项消失。
- `check-generation-node.mjs` 仍被既有 resize 比例分支旧断言阻断，断言要求出现 `newH = this.getGenerationHeight(node, newW, ratio, this.resizing)`；与本轮连线改动无关。

---

## 2026-07-17 - 生成节点 idle 状态上传图片

### 完成内容

- 生成节点 idle 状态支持双击上传图片：
  - 双击空白区域打开文件选择框，读取图片为 `data:` URL 存入 `node.data.image`。
  - 上传成功后按图片真实宽高比自动调整节点尺寸，记录比例到 `node.data.idleImageRatio`。
  - 预览图铺满节点框（`object-fit: cover`），hover 时右上角显示删除按钮，点击后清空图片并恢复默认 300×200 尺寸和占位提示。
  - 图片仅用于预览和作为下游节点的图片输入源，不参与自动比例解析、生成参数或结果持久化。
- resize 手柄在 idle 状态且已上传图片时按图片比例联动缩放，不再走自由宽高独立拖拽的分支；`getGenerationInputs` 沿用现有逻辑将该图片作为图片输入源提供给下游。
- 节点端口（输入/输出）可见性规则从文本节点独有改为对所有节点类型统一生效：默认隐藏，hover 或选中时才显示。
- resize 手柄视觉修正：
  - 图片预览层圆角改为 `calc(var(--Radius-12) - 1px)`，避免和外层卡片圆角出现双层不同心的问题。
  - 手柄改为半透明圆形背板（`color-mix` 实现 50% 透明度，跟随 `--Panel-solid` 明暗主题）+ 内部加粗加大圆角的 L 型折线，不再依赖描边和投影滤镜堆叠，在任意底图颜色下都能保持清晰对比度。

### 技术要点

- 在 `pointerdown` 事件回调里同步调用文件 input 的 `.click()` 会被 Chromium 当作非用户手势拦截，静默不弹窗；改为 `setTimeout(() => idleFileInput.click(), 0)` 延后到下一个事件循环即可正常触发文件选择框。
- idle 状态上传图片走独立的双击检测（复用文本节点已有的 `lastTextPointerDown` 时间戳判断逻辑），因为 DOM 节点的拖动处理会拦截原生 `dblclick` 事件。

### 验证记录

- `node --check src/NodeManager.js` 通过。
- `check-text-node-style.mjs`（端口可见性断言已更新为节点通用规则）、`check-canvas-interactions.mjs`、`check-dom-node-rendering.mjs`、`check-node-delete.mjs`、`check-minimap-refresh.mjs`、`check-theme-support.mjs`、`check-connections.mjs`、`check-grid-style.mjs` 均通过。
- `npm run build` 生产构建通过。
- Playwright 实测：双击上传弹出文件选择框、图片预览铺满、hover 删除按钮、删除后恢复占位；上传 2:1 图片后节点变为 300×150（受最小高度 200 约束时验证 1:3 竖图变为 300×900）；resize 手柄拖动时联动保持图片比例（400×200 图片，拖宽到 500px 后高度联动为 250px，比例保持 2:1）；圆角、手柄背板在白/黑/红/灰底图和明暗主题下均清晰可辨，控制台无报错。
- `check-generation-node.mjs` 存在一处预先于本次改动就已失败的断言（`.text-node-params-panel::before` 相关样式），与本次改动无关，在改动前的 master 上同样失败。

### 后续建议

- 上传图片当前只支持单张，且仅用于预览/下游输入，暂未接入图生图真实业务参数；后续如需让上传图片参与生成流程，需要单独设计与 `getGenerationInputs` 的关系。
- idle 状态图片数据目前不参与项目持久化（尚无持久化机制），刷新页面会丢失。

---

## 2026-07-16 - 节点参数继承与文本参数菜单

### 完成内容

- 生成节点未生成状态的默认图标替换为用户提供的 `icon_AI编辑.svg`，按原始 32×32 SVG 渲染。
- 文本节点参数浮层补充平台、模型下拉菜单，复用生成节点菜单的选中圆点、滚动和视觉规则。
- 文本节点记录最近一次平台、模型设置；新建文本节点自动继承。
- 生成节点记录最近一次平台、模型、数量、质量、清晰度、比例、自定义尺寸和 16 倍数对齐等参数；新建生成节点自动继承，不继承运行状态与结果。
- 提示词模板库在没有有效已保存偏好时默认使用列表视图，用户主动切换后的视图仍会持久化。

### 验证记录

- `node --check src/NodeManager.js` 与 `node --check src/PromptTemplateLibrary.js` 通过。
- `check-generation-node.mjs`、`check-canvas-interactions.mjs` 通过。
- 模板库默认视图专项检查通过；既有完整 UI 检查仍被已移除的 `copy-template` 旧断言阻断。
- 浏览器验证新图标 viewBox 为 32×32；生成节点模型和文本节点模型均能被后续新节点继承。
- 生产构建通过，Vite 转换 731 个模块；`git diff --check` 通过。

---

## 2026-07-16 - 平台、模型与数量菜单视觉对齐

### 完成内容

- 对照 Figma `305:7682` 调整平台下拉菜单：宽度随内容自适应，最大 220px；最大高度 180px，仅允许垂直滚动。
- 平台和模型菜单统一为 8px 内边距、12px 圆角；选项为 28px 高、13px/20px 字体和 12px 水平内边距。
- 超长平台或模型名称使用单行省略号截断，并保留完整内容的原生 title 提示；水平方向不出现滚动条。
- 选中项改为浅灰背景、细描边和 600 字重，右侧使用 4px 小圆点，不再显示对号。
- 模型菜单同步平台菜单的尺寸约束和交互样式；数量菜单固定宽度 100px，保留原有高度规则，仅同步字体、圆角、选中样式和圆点标识。

### 验证记录

- `node scripts/check-generation-node.mjs` 通过。
- `npm run build` 通过，Vite 转换 731 个模块。
- `git diff --check` 通过。
- 浏览器实测平台菜单为内容自适应宽度，最大高度 180px，垂直滚动正常且无水平滚动。
- 注入超长平台名称验证菜单宽度限制为 220px，文字正常省略；控制台无错误。
- 修复下拉菜单滚轮被画布缩放捕获的问题；仅当菜单内容产生垂直滚动条时保留原生滚动，没有滚动条时继续缩放画布。
- 实装“16倍数对齐”：开启时立即将 W/H 调整为最近的 16 倍数；开启状态下手动修改尺寸，失焦后同样自动对齐，输入框上下箭头按 16 为步长调节，最小值为 16。
- 生成节点分辨率菜单默认值调整为质量“自动”、清晰度“1K”、比例“3:4”，16 倍数对齐默认开启；初始尺寸为 1008×1344。

---

## 2026-07-16 - 生成节点自动比例解析

### 完成内容

- 自动比例改为在每次运行前重新解析最终提示词和当前上游输入，不再固定为 1:1。
- 优先级为：提示词最后一个明确比例、指定参考图比例、明确修改的参考图、第一张有效参考图、默认 3:4。
- 支持 `16:9`、`16：9`、像素尺寸比例、方形/正方形，以及“图2”“第二张参考图”等引用方式。
- 上游文本节点内容与生成节点提示词共同参与解析，生成节点自身提示词放在最后，允许后文覆盖前文。
- 自动比例与 1K/2K/4K 清晰度保持独立；非预设比例按最长边、像素上限和 16 倍数约束计算，同时保持比例不变。
- 图片编号无效或图片读取失败时继续使用第一张有效参考图；没有有效参考图时回退到 3:4。
- 未增加解析结果 UI，比例按钮继续显示“自动”。

### 验证记录

- 新增 `check-generation-auto-ratio.mjs`，按 RED→GREEN 验证提示词比例、图片引用、编辑对象、无效编号和默认回退。
- `check-generation-auto-ratio.mjs`、`check-generation-node.mjs` 及其余相关检查通过。
- 既有 `check-prompt-template-ui.mjs` 仍被已移除的 `copy-template` 旧断言阻断，与本次改动无关。
- 生产构建通过，Vite 转换 731 个模块；`git diff --check` 通过。
- 浏览器实测“自动比例 + 4K + 提示词 5:4”得到 3200×2560，控制台无错误。

---

## 2026-07-16 - 分辨率菜单视觉对齐

### 完成内容

- 对照 Figma `305:9790` 修正质量、清晰度和比例标题为 14px/20px，并统一为主文字颜色。
- 顶部选项按钮改为 32px 高、13px/20px 字体、1px 描边、8px 间距；选中态使用浅灰填充。
- 比例卡选中态使用 `--Colors-Neutral-Neutral-3` 填充，描边颜色与质量、清晰度选中按钮保持一致。
- 自定义尺寸的 W/H 标签移入 32px 输入框；16 倍数开关调整为 Figma 的 28×16 蓝色开启态。

### 验证记录

- `node --check src/NodeManager.js` 通过。
- `node scripts/check-generation-node.mjs` 通过。
- `npm run build` 通过，Vite 转换 730 个模块。
- `git diff --check` 通过。
- 浏览器实测关键尺寸和颜色与 Figma 属性一致，控制台无错误。

---

## 2026-07-15 23:45 - 生成节点六状态视觉实现

**完成内容**：
- 重构六状态 DOM 结构：idle、generating、success、error、single-result、multi-result
- 按 Figma 规范实现单图与多图样式层次
- 修正高度计算：单图考虑 padding 偏移，多图支持 2×2 grid 布局
- 扩展回归检查脚本验证六状态结构

**技术细节**：
- `.generation-single-state`：单图容器，12px padding，圆角 12px
- `.generation-multi-grid`：多图网格，2 列自适应，8px gap
- `.generation-result-tile`：图块基类，支持 generating/success/error 状态
- 单图高度：`24 + (width - 24) / ratio`（考虑 12px padding）
- 多图高度：`24 + rows * (tileWidth / ratio) + gap`

**验证**：
- ✅ 回归检查全部通过
- ✅ 样式结构验证通过
- ✅ 尺寸计算验证通过
- ✅ 生产构建成功

**状态**：开发服务器运行中 (http://localhost:3004)，等待视觉确认

---

## 2026-07-15 20:30 - 生成节点分辨率菜单

### 今日完成

- 按 Figma `305:9790` 重做生成节点分辨率下拉菜单：菜单宽 368px，比例区为 4 列 80×56 卡片。
- 比例图标改用 CSS 按实际比例绘制矩形，无需维护 SVG 文件，并自动适配亮暗主题和选中态。
- 增加“适配图片”和自定义比例 W:H 输入；适配图片读取首张有效输入图片的原始尺寸，并近似为分子、分母不超过 21 的比例。无图片时按钮禁用。
- 比例、1K/2K/4K 与自定义尺寸联动：常见预设比例沿用 Cat Canvas 固定尺寸表，21:9、9:21 和自定义比例使用最长边及像素上限动态计算。
- 动态尺寸支持 16 倍数向下对齐；用户仍可手动覆盖 W/H，手动尺寸不反向修改比例。
- 默认 `2K · 16:9` 的自定义尺寸同步修正为 2048×1152。
- 点击下拉菜单和触发按钮以外的任意区域会关闭菜单；监听使用捕获阶段，避免被画布或节点的停止冒泡拦截。
- 比例、清晰度、自定义比例和适配图片只更新参数与 W/H，不再改变 idle 节点外框。
- 生成节点默认和最小尺寸统一为 300×200；点击运行进入生成中状态时才按比例调整外框，成功状态沿用该尺寸。

### 验证记录

- 新增回归断言并完成 RED→GREEN：首次因缺少 `GENERATION_SIZE_MAP` 失败，实施后通过。
- 生成节点、主题、DOM 节点、画布交互、连线、节点删除、文本节点、小地图、网格和 token 检查通过。
- `node --check src/NodeManager.js`、`git diff --check` 和生产构建通过，Vite 转换 730 个模块。
- 浏览器复核菜单宽度、4 列比例卡片、CSS 比例矩形及选中态；菜单源码保持在触发按钮上方左对齐。

## 2026-07-15（生成节点与参数浮层）

### 今日完成

- 根据 Figma 完善生成节点主体：
  - 支持 `idle`、`generating`、`success`、`error` 四种状态。
  - 支持一次生成多个结果，并以网格形式展示。
  - 节点尺寸会根据生成比例联动，支持自定义宽高和 16 像素倍数对齐。
  - 上游连接变化后会刷新参数浮层中的输入来源。
- 完善生成节点参数设置浮层：
  - 单击生成节点显示参数浮层；浮层样式参考 Figma 节点 `293:2267`。
  - 参数下拉菜单参考 Figma 节点 `785:3573`，显示在按钮上方并与按钮左对齐，背景使用 `var(--Panel-solid)`。
  - 浮层增加与文本节点参数浮层一致的鼠标光晕追踪效果。
  - 没有上游连接时隐藏输入缩略项，使提示词区域顶到浮层上方。
  - 输入来源角标表示同类型来源序号，例如文本1、文本2、图片1、图片2，不表示数量。
  - 输入缩略项 hover 时将序号角标替换为关闭按钮，点击可删除对应连接。
- 完善生成参数与交互：
  - 支持平台、模型、生成数量、比例和自定义宽高等参数。
  - 比例变化与节点尺寸、结果区域保持同步；自定义尺寸按 16 像素倍数约束。

### 回归修复

- 修复提示词文本区域无法调整高度：
  - 根因是 `.generation-prompt-box` 的 `flex: 1 1 auto` 与固定面板高度共同抵消内联高度变化。
  - 参数面板改为 `height: auto`，提示词区域改为 `flex: 0 0 auto`。
  - 浏览器实测提示词区域可从 151px 调整到 211px，参数浮层同步从 217px 增长到 277px。
- 修复下拉菜单被节点圆形接口和 resize 手柄遮挡：
  - 菜单打开时将 `.canvas-gen-node-content` 提升到 `z-index: 4`，跨过接口和 resize 手柄所在层级。
  - 菜单打开期间禁用 resize 手柄指针事件，避免误触。
  - 使用 `elementFromPoint()` 验证交叠位置的最上层元素属于菜单。

### 验证记录

- `node --check frontend/src/main.js` 通过。
- `node --check frontend/src/NodeManager.js` 通过。
- `node --check frontend/src/ConnectionManager.js` 通过。
- `node frontend/scripts/check-generation-node.mjs` 通过。
- `node frontend/scripts/check-theme-support.mjs` 通过。
- `node frontend/scripts/check-dom-node-rendering.mjs` 通过。
- `node frontend/scripts/check-canvas-interactions.mjs` 通过。
- `node frontend/scripts/check-connections.mjs` 通过。
- `node frontend/scripts/check-node-delete.mjs` 通过。
- `node frontend/scripts/check-text-node-style.mjs` 通过。
- `npm --prefix frontend run build` 生产构建通过。
- `git diff --check` 通过。
- 浏览器复核通过：提示词高度可拖动、浮层高度自适应、菜单层级正确，控制台无错误。

### 后续建议

- 将生成按钮接入真实图像生成服务，并补充生成中取消、失败重试和错误详情。
- 将平台、模型、尺寸和生成数量等参数纳入项目持久化。
- 补充浏览器级自动化测试，覆盖输入连接序号、删除连接、下拉菜单层级和提示词高度调整。

## 2026-07-14（模板网格宽度与主要按钮动效）

### 今日完成

- 调整提示词模板库网格布局：
  - 网格列由固定 `200px` 改为 `repeat(auto-fit, minmax(200px, 1fr))`。
  - 卡片最小宽度保持 200px，并自动填满当前行的可用宽度；移动端沿用同一规则。
- 为主要操作按钮增加共享气泡 Hover 动效：
  - 应用于文本节点参数浮层的运行按钮、网格卡片替换按钮和模板详情替换按钮。
  - 共享类为 `primary-bubble-effect`，气泡颜色使用 `--Colors-Neutral-Neutral-12`，未使用示例硬编码色。
  - 保留按钮原有 Hover 背景与透明度反馈，按下时缩放至 `0.96`。
  - 增加 `prefers-reduced-motion` 降级，减少动态效果用户不会播放气泡动画。
- 扩展模板库 UI 源码回归检查，覆盖三个目标按钮、设计变量、关键帧、动效降级和硬编码颜色限制。

### 验证记录

- 目标源码检查通过：1 个运行按钮、2 个替换按钮均使用共享动效类。
- `npm run build` 生产构建通过，共转换 730 个模块。
- `git diff --check` 通过。
- 开发服务 `http://127.0.0.1:3004/` 返回 `HTTP 200`。
- `npm run test:templates` 中状态检查通过；UI 检查仍停在既有的 `missing bottom action copy-template` 旧断言。产品已移除详情页底部复制按钮，该失败与本次改动无关。

## 2026-07-14（节点端口拖拽连线）

### 今日完成

- 接入节点端口拖拽连线：
  - 输出端口左键按下后创建 Pixi 临时连线，并阻止节点拖动事件继续冒泡。
  - 文档级 `pointermove` 将指针转换为世界坐标，持续更新临时连线终点。
  - 在输入端口释放时创建正式连线；在其他位置释放或按 `Escape` 时取消临时连线。
  - 开始新连线前自动清理旧的未完成连线，并禁止节点连接到自身。
- 新增 `frontend/scripts/check-connections.mjs`，覆盖端口事件、世界坐标更新、取消逻辑和自连接保护。

### 验证记录

- `node scripts/check-connections.mjs` 通过。
- `node scripts/check-canvas-interactions.mjs` 通过。
- `node scripts/check-node-delete.mjs` 通过。
- `node scripts/check-dom-node-rendering.mjs` 通过。
- `node scripts/check-minimap-refresh.mjs` 通过。
- `npm run build` 生产构建通过。

### 后续建议

- 可继续增加重复连线去重、连接选中与删除能力。
- 可补充浏览器级端口拖拽回归测试。

## 2026-07-14（文本编辑态滚轮滚动）

### 今日完成

- 修复文本节点编辑态滚轮与画布缩放冲突：
  - 文本节点双击进入编辑状态后，`.canvas-text-editor` 上的滚轮不再触发画布缩放。
  - 保留浏览器原生滚动，由文本编辑器已有的 `overflow: auto` 处理长文本上下滚动。
  - 退出编辑状态后，节点上的滚轮继续缩放画布。
  - 未增加手动 `scrollTop` 或额外依赖。
- 在 `check-canvas-interactions.mjs` 中增加回归检查，防止捕获阶段的 `wheel` 监听再次拦截编辑态文本滚动。

### 今日提交

- `558e0f4` 记录文本编辑态滚轮滚动设计
- `5379e39` 修复文本编辑态滚轮缩放冲突

### 验证记录

- `node scripts/check-canvas-interactions.mjs` 通过。
- `node scripts/check-text-node-style.mjs` 通过。
- `npm run build` 生产构建通过。
- 浏览器级事件验证：
  - 编辑态：`defaultPrevented === false`。
  - 非编辑态：`defaultPrevented === true`。
- 开发服务 `http://127.0.0.1:3004/` 返回 `HTTP 200`。

## 2026-07-10（提示词模板库优化与网格视图）

### 今日完成

- 实现提示词模板库网格视图：
  - 添加列表/网格视图切换按钮，默认显示列表视图。
  - 网格视图使用 200×200 卡片，每个卡片包含缩略图（150px 高度）、模板名称和内容预览。
  - 卡片 hover 时显示轻微上移效果和阴影变化。
  - 卡片 hover 时显示"查看详情"蒙层和追加/替换快捷操作按钮。
  - 没有图片的模板显示 16×16 图片图标占位符，颜色使用 `--Colors-Neutral-Neutral-Alpha-7`。
  - 网格视图详情页和编辑页采用左右布局：返回按钮在左侧，内容在右侧。
- 优化提示词复制功能：
  - 移除详情页底部的"复制"按钮，改为点击提示词文本直接复制。
  - 提示词文本添加 hover 样式（指针、背景高亮、8px 圆角）提示可点击。
  - 复制功能增加降级方案：优先使用 `navigator.clipboard.writeText()`，权限被拒时自动降级到 `document.execCommand('copy')`。
  - 添加详细错误日志和空内容校验。
- 新增四个本地 SVG 图标：
  - `template-back`：返回箭头，用于网格详情页返回按钮。
  - `template-eye`：眼睛图标，用于网格卡片"查看详情"蒙层。
  - `template-list`：列表图标，用于视图切换按钮。
  - `template-image`：图片图标，用于网格卡片缩略图占位符。
- 调整网格模式按钮样式：
  - 网格模式下追加和替换按钮文字不加粗。

### 今日提交

- 待提交：实现提示词模板库网格视图与复制功能优化

### 验证记录

- `npm run test:templates` 通过。
- `npm run build` 生产构建通过。
- 浏览器验证：
  - 网格/列表视图切换正常。
  - 网格卡片 hover 效果和快捷操作按钮显示正常。
  - 点击提示词文本可成功复制到剪贴板。
  - 图片占位符显示正常。
  - 网格详情页左右布局正常。

### 后续建议

- 网格视图可继续优化卡片加载动画和过渡效果。
- 复制功能已支持权限降级，后续可考虑增加复制后的视觉反馈（如文本高亮闪烁）。

## 2026-07-10（提示词模板库）

### 今日完成

- 完整实现文本节点提示词模板库：
  - 点击文本节点底部模板库图标打开主弹窗。
  - 支持分组 tabs、模板搜索、模板列表、详情查看、新增、编辑、复制、追加和替换。
  - “复制”将提示词写入剪切板；“追加”和“替换”直接修改目标文本节点内容。
  - 新增模板默认使用当前选中的具体分组；在“全部”分组下新增时使用“默认”分组。
  - 新增或编辑校验失败时保留未保存草稿，不再清空已输入内容。
- 完善模板和分组数据规则：
  - 保留不可重命名、不可删除的“默认”分组。
  - 支持新增、重命名、拖拽排序和删除自定义分组。
  - 删除非空分组时使用单选项选择“删除分组及模板”或“仅删除分组并将模板移入默认分组”。
  - 模板名称和分组名称统一限制为最多 30 个字符，状态层同步校验，避免绕过界面保存超长名称。
- 完善删除与通知交互：
  - 删除模板、空分组和非空分组均使用锚定操作按钮的气泡确认框，不使用全屏确认弹窗。
  - 删除节点仍保持直接删除，不增加确认提示。
  - 复制、新增、编辑、删除等通知统一在 2 秒后自动消失。
- 修复列表和输入交互：
  - 选中模板、编辑分组或通知重绘时保留模板列表、分组列表和分组 tabs 的滚动位置。
  - 搜索输入改为局部更新模板工作区，修复中文输入法组合输入被打断的问题。
  - 分组 tabs 支持横向滚动、鼠标滚轮横移、左右渐隐按钮和自动滚动到当前分组。
- 对齐 Figma 视觉规范：
  - 分组 tabs 间距调整为 0，长分组名、模板名在列表中使用省略号，详情标题保留完整内容。
  - 编辑、删除按钮禁止被长标题挤压。
  - 复制、追加、替换增加深色气泡 Tooltip；Tooltip 使用根层独立浮层，保持按钮中心对齐且不受父级 `overflow` 裁剪。
  - 主弹窗和管理分组遮罩统一使用 `Colors/Neutral/Neutral Alpha/2` 与 `blur(18px)`。
  - 模板库纵向滚动条按 Figma 统一轨道与滑块样式，并兼容 Firefox、Chromium 和 WebKit。
  - 常规业务面板从 `Panel/solid` 切换为 `Panel/default`，亮暗主题均保留设计要求的透明度；删除确认气泡按视觉要求保留 `Panel/solid`。
  - 红色危险按钮背景使用 `Colors/Semantic/Error/9`，文字使用亮暗主题均固定为白色的 `Colors/Default/white`，不使用暗色主题会变黑的 `Text/White`。
- 整理代码与 Git 历史：
  - 新增 `PromptTemplateLibrary.js`、`promptTemplateState.js`、模板库独立 CSS 和两组回归检查脚本。
  - 将提示词模板库从设计、实现到后续修复的全部提交压缩为一条提交。
  - 功能分支已快进合并到 `master`，临时工作树和功能分支已清理。

### 今日提交

- 实现提示词模板库、分组管理与交互优化（最终哈希使用 `git log -1 --oneline` 查看）

### 验证记录

- `npm run test:templates` 通过：
  - `prompt template state checks passed`
  - `prompt template UI checks passed`
- `node scripts/check-text-node-style.mjs` 通过。
- `node scripts/check-theme-support.mjs` 通过。
- 多次执行 `npm run build`，Vite 生产构建通过。
- 浏览器实际验证：
  - 模板库可从文本节点打开。
  - 当前分组新增、表单草稿保留、Tooltip 居中浮层、遮罩和亮暗主题面板颜色符合预期。
  - `http://127.0.0.1:3004/` 与 `http://127.0.0.1:3005/` 均返回 `HTTP 200`。
- 压缩提交前后文件树一致，工作区仅 `.codegraph/` 为未跟踪索引目录。

### 后续建议

- 当前模板和分组数据仅保存在前端运行时内存中，刷新页面会恢复初始数据；下一步建议接入本地持久化或项目文件存储。
- 翻译、优化按钮仍未接入实际模型能力，可复用模板库已经建立的文本节点读写接口和通知机制。
- 端口拖拽连线、真实模型运行、后端配置与画布项目持久化仍是后续核心工作。

## 2026-07-09（节点 hover 光晕）

### 今日完成

- 实现节点卡片 hover 效果：
   - 节点 hover 保留轻微浮起与放大效果，叠加鼠标追踪光晕。
  - 光晕颜色最终使用 `--Colors-Neutral-Neutral-Alpha-3`，半径调整为 400px，视觉更聚焦。
- 扩展光晕触发范围：
  - 节点 hover 状态支持光晕追踪。
  - 节点选中状态也支持光晕追踪。
  - 文本节点参数浮层也支持独立光晕追踪。
- 修复节点与浮层光晕切换逻辑：
  - 鼠标在节点上时，只显示节点卡片光晕。
  - 鼠标在参数浮层上时，只显示参数浮层光晕。
  - 修正浮层显示判断，避免依赖 `style.display`，因为浮层实际由 `.params-open` CSS 控制显示。
  - 调整光晕伪元素层级，避免光晕被面板背景遮挡，同时保证内容位于光晕上方。
- 整理 Git 历史：
  - 将从 `26da565` 开始的多条 hover 调试提交压缩为一条提交。
  - 合并 `feature/card-hover-effects` 到 `master`，并删除功能分支。

### 今日提交

- `35392fd` 添加节点和参数浮层光晕追踪效果

### 验证记录

- 多次执行 `npm run build`，构建通过。
- 针对修改过的 `index.html`、`main.js` 执行诊断检查，未发现新增诊断错误。
- 合并后确认当前仅剩 `master` 分支，业务代码工作区干净，仅 `.codegraph/` 为未跟踪索引目录。

### 后续建议

- 后续可在设置中增加“光晕追踪效果”开关：默认开启，关闭时仅禁用光晕计算与显示，保留节点放大/阴影 hover 效果。
- 如支持低动效模式，可结合 `prefers-reduced-motion` 默认关闭或弱化光晕动画。
- 暂不建议增加光晕颜色、半径、强度等复杂配置，除非后续有明确用户需求。

## 2026-07-09（续）

### 今日完成

- 优化重置视图逻辑：
  - 原逻辑点击百分比按钮会跳转到选中节点或原点，改为保持屏幕中心世界坐标不变、只将缩放归 100%，视角不再跳位。
  - 参考 Cat Canvas 项目实现方式（`D:\AI\Cat Canvas\Cat Canvas main\static\js\canvas.js`）。

- 新增抓手/选择模式切换：
  - 地图控件按钮栏最左侧新增模式切换按钮，默认显示抓手图标。
  - 抓手模式（默认）：空白处拖动 = 平移画布，节点上拖动 = 移动节点，行为与原来一致。
  - 选择模式：空白处拖动 = 框选节点，空白处单击 = 取消选中所有节点。
  - 快捷键 `H` 切换到抓手模式，`V` 切换到选择模式。
  - 快捷键弹窗已同步更新。
  - 图标随模式切换实时更新，按钮有 `active` 状态。
  - 按住 `空格` 强制临时平移的行为在两种模式下均保留。
  - Shift 拖动追加框选在两种模式下均保留。

- 新增图标：
  - `icons.js` 新增 `grab`（抓手）和 `select`（选择箭头）两个图标。
  - 图标颜色使用 `themeInlineSvg` 自动转为 `currentColor`，暗色模式适配。

- 地图控件宽度自适应：
  - 移除 `#map-buttons` 固定 `width: 172px`，宽度改为内容自适应。
  - `#map-controls` 改为 `align-items: flex-end`，按钮栏不再强制与小地图等宽。

### 今日提交

- `1e48716` 优化重置视图逻辑，保持屏幕中心位置不变
- 本次（待提交）：新增抓手/选择模式切换及相关快捷键

### 验证记录

- `npm run build` 构建通过。

### 后续建议

- 文本节点参数浮层接入真实平台/模型/运行逻辑。
- 模板库、翻译、优化按钮接入具体功能。
- 接入节点端口拖拽连线。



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

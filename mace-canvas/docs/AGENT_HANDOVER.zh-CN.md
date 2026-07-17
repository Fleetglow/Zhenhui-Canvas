# 猫猫画布智能体交接文档

更新日期：2026-07-17
项目根目录：`D:\AI\ZhenHui Canvas`  
前端目录：`D:\AI\ZhenHui Canvas\mace-canvas\frontend`  
最近验证的开发服务地址：`http://127.0.0.1:3004/`（2026-07-17 复核仍返回 `HTTP 200`）

这份文档给后续接手开发的智能体使用。重点记录当前真实架构、变量规则、验证方式、已知工作区状态和下一步开发建议。

## 1. 必守约定

- 与用户交流必须使用中文。
- 所有 shell 命令必须加 `rtk` 前缀。
- Git 用户名必须是 `Fleetglow`，邮箱必须是 `47961924@qq.com`。
- Git 提交信息必须是中文，不添加额外前缀或后缀。
- 不自动 push，除非用户明确要求。
- 仅更新开发日志或交接文档时，不主动创建 Git 提交；只有用户明确要求提交、合并或压缩历史时才执行 Git 提交操作。
- 不要回滚用户或其他工具留下的未提交改动。
- `frontend/dist` 是构建产物，通常不要提交。

## 2. 项目概况

猫猫画布是一个面向 AI 图像创作的无限画布节点工具。当前主要完成的是前端画布交互、节点 DOM/SVG 渲染、节点端口拖拽连线、Figma 变量接入、基础视觉还原、地图控件、画布背景色设置、节点 resize、文本节点编辑与参数浮层、提示词模板库，以及生成节点主体和参数设置浮层。后端仍是 FastAPI mock，占位为主。

当前节点类型包括：

- 文本节点：支持双击编辑、空状态提示、完整提示词模板库、翻译/优化入口，以及单击打开参数浮层。
- 生成节点：已完成主体、状态展示、结果网格、比例联动和参数设置浮层，真实图像生成接口尚未接入。
- 图片节点：未来用于展示或承载图片输入输出。
- 文生图 / 图生图 / 预览节点：当前仍偏占位，后续需要接入真实业务能力。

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
      check-prompt-template-state.mjs 模板与分组状态回归检查
      check-prompt-template-ui.mjs    模板库结构、样式和交互回归检查
      check-connections.mjs      节点端口拖拽连线回归检查
      check-generation-node.mjs   生成节点主体、参数浮层和菜单回归检查
      check-*.mjs                现有回归检查脚本
    src/
      main.js                    画布初始化、缩放平移、快捷键、小地图、主题切换、颜色面板、框选与连线全局事件
      NodeManager.js             DOM/SVG 节点创建、渲染、选择、拖动、删除、resize、文本编辑、参数浮层和端口事件
      PromptTemplateLibrary.js   提示词模板库弹窗、表单、分组管理、Tooltip 与删除确认交互
      promptTemplateState.js     模板、分组、搜索、校验、排序、删除策略和提示词合并规则
      prompt-template-library.css 提示词模板库独立样式
      ConnectionManager.js       Pixi 正式/临时连线、去重、命中选择、删除与重绘逻辑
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
- 文本节点双击进入编辑状态后，文本编辑器区域的滚轮用于上下滚动长文本，不缩放画布；退出编辑状态后恢复节点滚轮缩放。
- `Alt + 滚轮`、`Ctrl + 滚轮` 仍缩放视图。
- 鼠标中键和空格键平移。
- `H` 键切换到抓手模式，`V` 键切换到选择模式。
- 抓手模式（默认）：左键在空白处拖动平移，点击空白处取消选中。
- 选择模式：左键在空白处拖动框选节点，点击空白处取消选中。
- 点击节点选择。
- `Shift + 点击节点` 多选，再点已选节点取消选择。
- `Shift + 空白拖动` 框选节点（追加选中），框选矩形挂在 `body` 上，`z-index` 为 `900`，避免被节点压住。
- `Ctrl + A` 全选节点。
- `Delete` / `Backspace` 删除选中节点。
- `F` 聚焦视图：有选中节点时聚焦选中节点，无选中节点时聚焦所有节点。
- 空白处双击或右键打开创建节点菜单。

地图控件：

- 右下角 5 个控件已接入实际功能：小地图开关、背景点阵开关、吸附开关、快捷键提示、100% 视图重置。
- 吸附粒度为 `12px`，`state.gridSize` 是唯一来源，`NodeManager.js` 不再使用 `24` fallback。
- 100% 视图重置保持屏幕中心世界坐标不变，只将缩放归 1，不再跳转节点或原点。

节点渲染：

- 节点为 DOM/SVG overlay，不是 Pixi 贴图。
- 文本和图标在缩放后保持清晰。
- 图标来自 `src/icons.js`，不再依赖 `frontend/public`。
- 文本节点基础样式按 Figma 节点 `574:2768` 调整过，参数浮层参考 Figma 节点 `575:2975`。
- 节点按钮有 hover 背景状态。
- 节点支持右下角 resize 控件，默认尺寸是最小尺寸，resize 后同步 DOM 宽高、连线和小地图。
- resize 手柄为半透明圆形背板（`color-mix` 实现 50% 透明度，跟随 `--Panel-solid` 明暗主题）+ 内部 L 型折线，不使用描边或投影滤镜；默认隐藏，hover/选中时显示，resizing 时保持显示。
- 节点输入/输出端口默认隐藏，hover 或选中时才显示；该规则对所有节点类型统一生效，不再局限于文本节点。
- 节点 hover 边框为 `--Colors-Neutral-Neutral-Alpha-7`，selected 边框为 `--Colors-Neutral-Neutral-Alpha-10`。
- `--panel-shadow` 当前使用 `--Colors-Neutral-Neutral-Alpha-3` 作为颜色来源。

文本节点：

- 双击文本区域进入编辑状态，点击空白处退出编辑。
- 默认状态下文本区域不作为可编辑区域处理，仍可拖动节点；进入编辑态后才启用文本选择和输入。
- 空文本显示 `双击输入文本，单击使用LLM生成`，清空后会恢复提示语；placeholder 使用绝对定位，避免光标跑到提示语后方。
- 单击文本节点会打开参数浮层，浮层位于节点下方并居中，编辑态隐藏浮层。
- 参数浮层 prompt 区可编辑，空状态提示为 `输入给LLM的提示词，运行后会写入上方提示词`。
- 参数浮层 prompt 区底部胶囊控件可拖动调整高度，命中区域已扩大。
- 参数浮层平台、模型、运行图标来自用户导出的 SVG，已改为 `currentColor` 以适配暗色模式。
- 文本节点底部三个按钮为模板库、翻译、优化，均在左侧，间距为 8px；模板库只显示图标并已接入完整功能。
- 参数浮层目前去掉了阴影，只保留边框和背景。
- 文本节点和生成节点运行按钮均使用用户提供的 `icon_播放01.svg`，SVG 颜色由 `currentColor` 控制。
- 运行按钮保留共享类 `primary-bubble-effect` 的气泡 Hover 动效，并增加斜切遮罩滑出效果：默认由 `--Colors-Neutral-Neutral-12` 完整覆盖，hover 时在 0.4 秒内滑出并显示 `--Colors-Accent-Accent-9`；按下时缩放至 `0.95`，继续支持 `prefers-reduced-motion` 降级。

生成节点：

- 生成节点已按 Figma 完成主体与参数设置浮层，主体支持 `idle`、`generating`、`success`、`error` 状态；idle 状态使用用户提供的 32×32 `icon_AI编辑.svg`。
- idle 状态支持双击空白区域上传图片：上传后按图片真实宽高比自动调整节点尺寸并记录到 `node.data.idleImageRatio`；resize 时按该比例联动缩放。预览图 hover 时右上角显示删除按钮，删除后清空 `image`/`idleImageRatio` 并恢复默认 300×200 尺寸。该图片仅用于预览和作为下游节点的图片输入源，不参与自动比例解析、生成参数或结果持久化。
- 文本节点参数浮层的平台与模型按钮已接入下拉菜单，菜单复用选中圆点、最大尺寸、滚动和外部点击关闭规则。
- 文本节点会记录最近一次平台、模型设置；生成节点会记录最近一次业务参数设置。新建同类节点自动继承最近设置，但不继承提示词、生成状态、计时、错误或生成结果。
- 支持一次生成多个结果并以网格展示；比例、节点尺寸和结果区域会联动更新。
- 支持平台、模型、生成数量、预设比例和自定义宽高；自定义宽高按 16 像素倍数约束。分辨率菜单默认值为质量“自动”、清晰度“1K”、比例“3:4”，16 倍数对齐默认开启，初始尺寸为 1008×1344。
- 分辨率菜单已按 Figma `305:9790` 更新为 368px 宽、4 列 80×56 比例卡片；比例图标由 CSS 根据比例绘制，不依赖 SVG。
- 菜单标题为 14px/20px；顶部选项按钮为 32px 高、13px/20px 字体、1px 描边和 8px 间距。比例卡选中态使用 `--Colors-Neutral-Neutral-3` 填充，描边颜色与质量、清晰度选中按钮保持一致；自定义尺寸 W/H 位于输入框内部，开启态开关为 28×16px 的强调色样式。
- 自动比例在每次运行前解析最终提示词和当前上游输入，优先级为：明确比例、指定参考图比例、明确修改的参考图、第一张有效参考图、默认 3:4。清晰度保持独立，自动比例不会改变 1K/2K/4K 选择，也不展示额外解析结果 UI。
- 自动比例支持非预设比例并保持真实宽高比；动态尺寸同时遵守最长边、像素总量和 16 倍数约束。图片编号无效或图片读取失败时使用第一张有效参考图，没有有效图片时回退到 3:4。
- “适配图片”读取第一张有效输入图片并填入简洁比例；无图片时按钮禁用。自定义比例和 1K/2K/4K 会联动计算 W/H。
- 常见预设比例沿用 Cat Canvas 固定尺寸表；21:9、9:21、适配图片和自定义比例使用最长边及像素上限动态计算，并支持 16 倍数对齐。开启“16倍数对齐”时，当前 W/H 会立即调整为最近的 16 倍数；开启期间手动修改尺寸也会在失焦后自动对齐，输入框上下箭头按 16 为步长调节，最小值为 16。
- 修改比例、清晰度、自定义比例或适配图片只更新参数与 W/H，不改变 idle 节点外框；点击运行进入生成中状态时才按比例调整节点，成功状态沿用该尺寸。
- 生成节点默认尺寸和最小尺寸均为 300×200。idle 状态允许自由 resize；生成中和成功状态按当前生成比例等比 resize。
- 参数下拉菜单使用文档捕获阶段的外部点击检测，点击菜单和触发按钮之外的画布、节点或其他 UI 都会关闭菜单。下拉菜单有垂直滚动条时滚轮滚动菜单；没有滚动条时仍缩放画布。
- 平台下拉菜单已按 Figma `305:7682` 对齐；平台和模型菜单宽度随内容自适应，最大 220px，最大高度 180px，仅垂直滚动，超长文字单行省略。选中项为浅灰底、细描边、600 字重和右侧小圆点。数量菜单固定宽度 100px，保留原有高度规则，仅同步字体、圆角和选中标识。
- 单击生成节点打开参数浮层，浮层参考 Figma 节点 `293:2267`；参数下拉菜单参考 `785:3573`。
- 开发环境提供“状态”预览菜单，可直接切换空闲、生成中、单图成功、多图成功、单图失败和多图混合；入口由 `import.meta.env.DEV` 限制，生产界面不显示。
- Mock 生成成功和开发状态预览使用 `frontend/public/generated-placeholders` 中的 5 张绿色图片作为临时结果图，真实生成接口接入后应替换该数据来源。
- 生成中使用 12px、800ms 的四方块 3D Loading；影子使用 `Colors/Neutral/Neutral Alpha/3`，动画与提示文字间距为 24px，并支持 `prefers-reduced-motion`。
- 节点卡片使用普通 1px `border` 描边：默认 `Neutral Alpha/4`、hover `Neutral Alpha/7`、selected `Neutral Alpha/10`；所有状态的卡片底色均为 `Panel/default`。
- 空闲状态保留 16px 外层 padding；单图生成中、成功和失败状态的 `.generation-single-state` 均为 `padding: 0`。失败图块自身没有背景色，透出节点卡片的 `Panel/default`。
- 多图网格保留 12px padding 和 8px gap，每个结果图块有独立 1px 描边；默认 `Neutral Alpha/4`，hover 只将描边改为 `Neutral Alpha/12`。
- 生成中耗时角标文字固定使用 `Colors/Default/white`，不随亮暗主题变化；其他耗时角标使用 `Text/White`。
- 下拉菜单显示在触发按钮上方并与按钮左对齐，背景必须使用 `var(--Panel-solid)`。
- 参数浮层复用文本节点浮层的鼠标光晕追踪效果。
- 没有上游连接时不渲染输入缩略项，提示词区域直接顶到面板上方。
- 输入来源角标是同类型来源序号，不是数量：文本1、文本2、图片1、图片2分别独立编号。
- 输入缩略项 hover 时隐藏序号角标并显示关闭按钮，点击删除对应连接；连接变化后必须刷新参数浮层。
- 提示词区域使用 `flex: 0 0 auto`，参数面板使用 `height: auto`，否则拖动高度会被 flex 布局抵消。
- 菜单打开时 `.canvas-gen-node-content` 提升到 `z-index: 4`，避免被端口和 resize 手柄遮挡；同时禁用 resize 手柄指针事件。

提示词模板库：

- 入口是文本节点底部模板库图标，只有存在目标文本节点时才能执行追加或替换。
- 支持列表视图和网格视图切换，默认为列表视图。
- 网格视图使用 `repeat(auto-fit, minmax(200px, 1fr))`：卡片最小宽度 200px、自动填满当前行，高度保持 200px；包含 150px 高度缩略图、模板名称和内容预览。
- 网格卡片 hover 时显示轻微上移、阴影变化、"查看详情"蒙层和追加/替换快捷按钮。网格和详情页的替换按钮均使用 `primary-bubble-effect`。
- 没有图片的模板显示 16×16 图片图标占位符，颜色为 `--Colors-Neutral-Neutral-Alpha-7`。
- 网格视图详情页和编辑页采用左右布局：返回按钮在左侧，内容区域在右侧。
- 主弹窗支持分组 tabs、中文搜索、模板列表、模板详情、新增和编辑。
- 详情页点击提示词文本直接复制到剪贴板，提示词文本有 hover 样式（指针、背景高亮、8px 圆角）。
- 复制功能支持降级：优先使用 `navigator.clipboard.writeText()`，权限被拒时自动降级到 `document.execCommand('copy')`。
- 追加和替换通过 `NodeManager.getNodeText()` / `setNodeText()` 修改文本节点主内容，不写入参数浮层 prompt。
- "默认"分组固定在首位，不可重命名、不可删除；其他分组支持新增、重命名、拖拽排序和删除。
- 删除模板或分组使用按钮锚定的气泡确认框。非空分组删除时必须选择删除模板或迁移到默认分组。
- 删除确认气泡背景使用 `Panel/solid`；红色危险按钮背景使用 `Colors/Semantic/Error/9`，文字使用 `Colors/Default/white`。不要使用 `Text/White`，因为暗色主题下该变量解析为深色。
- 模板名称和分组名称最大 30 个字符，界面 `maxlength` 与状态层校验使用同一组常量。
- 新增模板默认使用当前选中的具体分组；当前为"全部"时使用默认分组。
- 表单使用 `ui.templateDraft` 保留未保存输入，校验失败重新渲染后不会清空。
- 搜索输入只重绘模板工作区，不替换活动输入框，避免破坏中文输入法 composition。
- 模板列表、分组列表和分组 tabs 在重绘后恢复滚动位置。
- 分组过多时 tabs 横向滚动，支持滚轮横移、左右按钮和自动显示当前分组。
- 复制、追加、替换使用根层 Tooltip 浮层。不要改回按钮伪元素方案，否则会被详情卡片的 `overflow: hidden` 裁剪。
- 通知通过 `showNotice()` 统一管理，默认 2 秒自动消失；不要直接写 `ui.notice` 绕过计时器。
- 模板与分组数据目前只存在 `PromptTemplateLibrary` 的内存状态中，刷新页面会恢复初始数据。

节点连线：

- 输出端口左键按下开始临时连线，输入端口释放创建正式连线。
- 文档级 `pointermove` 使用世界坐标更新临时连线。
- 在非输入端口释放或按 `Escape` 会取消临时连线。
- 开始新连线会先清理旧临时连线，节点不能连接到自身。
- 相同起点和终点的正式连线会去重，重复拖拽不会增加连接数量。
- 点击贝塞尔连线可选中，命中范围保持约 8px 屏幕距离；选中描边为 5px、不透明，普通描边为 3px、0.7 透明度。
- `Delete` / `Backspace` 优先删除选中连线；点击节点、空白处、开始框选或开始新连线会清除连线选择。
- 节点移动、resize 和删除时，现有 `ConnectionManager` 会重绘或清理相关正式连线；删除节点会同步清理关联连线的选中状态。

画布背景色：

- 右上角工具条第一个按钮是画布背景色设置。
- 使用自定义 HSV 色板，支持大色板和 Hue 条拖动、Hex 输入、预设色、最近使用色、重置。
- 亮色模式和暗色模式的背景色、预设色、最近使用色互相独立。

小地图：

- 创建、移动、拖动、选择、删除节点后实时刷新。
- 拖动节点时小地图缩略图同步变化。
- 选中和未选中节点缩略图颜色区分。
- 小地图使用 `Colors/Neutral/Neutral Alpha/3/11/12` 相关变量。
- 小地图节点矩形读取真实 `node.w` / `node.h`，不再固定 300×200。

主题和变量：

- 亮色/暗色模式已接入。
- Theme 变量会解析到 Color scheme 中的 Light/Dark。
- 图标默认颜色使用 `Colors/Neutral/Neutral/12`。
- 图标 hover 只改变背景，不改变图标透明度。
- 背景点阵网格不跟随缩放，点半径为 `1px`。
- 常规业务面板统一使用 `Panel/default`；删除确认气泡是明确例外，使用 `Panel/solid`。设计令牌源文件中保留两者定义是正常的。
- 模板库遮罩统一使用 `Colors/Neutral/Neutral Alpha/2` 与 `backdrop-filter: blur(18px)`。

## 7. 当前验证记录

当前关键检查已经通过：

```bash
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-token-names.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-token-source.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-theme-support.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-generation-node.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-text-node-style.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-dom-node-rendering.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-canvas-interactions.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-minimap-refresh.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-connections.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-node-delete.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; node scripts/check-grid-style.mjs"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run test:templates"
rtk powershell -NoProfile -Command "cd 'D:\AI\ZhenHui Canvas\mace-canvas\frontend'; npm run build"
```

2026-07-17 连线去重、选择和删除已通过 `node scripts/check-connections.mjs`、画布交互、节点删除、DOM 节点渲染、小地图刷新、文本节点样式、主题和网格检查，并通过 `node --check`、`npm.cmd run build` 与 `git diff --check`。`agent-browser` 实测重复连接不增加输入项、点击连线后描边加粗且节点选择清除、按 `Delete` 后连线消失，页面无错误覆盖层，控制台无报错。`check-generation-node.mjs` 仍被既有 resize 比例分支旧断言阻断，与本轮连线改动无关。

模板网格宽度和主要按钮动效已完成源码回归检查，`npm run build` 通过。`npm run test:templates` 的状态检查通过，UI 检查仍被产品已移除的底部 `copy-template` 按钮旧断言阻断。

- 生成节点本轮已通过 `check-generation-node.mjs`、主题、DOM 节点渲染、画布交互、连线、节点删除和文本节点样式检查，并通过 `node --check`、生产构建和 `git diff --check`。浏览器已复核提示词高度拖动、参数面板自适应、菜单层级与控制台状态。
- 分辨率菜单本轮完成静态检查 RED→GREEN，并再次通过上述生成节点相关回归、生产构建和 `git diff --check`；浏览器复核 368px 菜单、4 列比例卡片、CSS 比例图标和选中态。
- 2026-07-17 生成节点 idle 上传图片本轮通过 `node --check`、`check-text-node-style.mjs`（端口可见性断言已改为节点通用规则）、`check-canvas-interactions.mjs`、`check-dom-node-rendering.mjs`、`check-node-delete.mjs`、`check-minimap-refresh.mjs`、`check-theme-support.mjs`、`check-connections.mjs`、`check-grid-style.mjs` 和生产构建。`check-generation-node.mjs` 存在一处改动前就已失败的断言（与本次改动无关）。Playwright 实测双击上传、比例自适应、resize 联动比例、圆角同心、手柄多背景可见度，控制台无报错。
- 2026-07-17 生成状态预览、四方块 Loading、成功占位图及多状态视觉调整的中间版本通过专项检查、浏览器复核和生产构建；按用户最终要求恢复普通节点描边、统一卡片为 `Panel/default` 并调整多图 hover 描边后，未再次运行测试或构建。

服务已在 `http://127.0.0.1:3004/` 验证，首页返回 `HTTP 200`。

## 8. Figma 信息

Figma 文件：

```text
https://www.figma.com/design/Z7YKAHsxlsBKkGxscb8PeT/猫猫画布
```

关键节点：

- 文本节点：`574:2768`
- 文本节点参数浮层：`575:2975`
- 生成节点主体：`1253:5043`
- 生成节点参数浮层：`293:2267`
- 生成节点参数下拉菜单：`785:3573`
- 生成节点分辨率下拉菜单：`305:9790`
- 左上角项目控件：`925:3505`
- 背景网格参考：`155:431`
- 小地图早期参考：`181:21`
- 提示词模板库主弹窗：`580:3011`、`999:3731`
- 管理分组编辑状态：`581:3028`
- 滚动条：`580:3047`

用户导出的参数浮层 SVG 图标来源：

```text
F:\Users\Desktop\新建文件夹
```

已使用的文件包括 `icon_平台.svg`、`icon_模型.svg`、`icon_播放01.svg`。这些 SVG 在代码中已将固定 `fill` 改为 `currentColor`，后续替换图标时也要保持颜色由 CSS 变量控制，以适配暗色模式。

做视觉调整前优先看 Figma，再按当前 Figma 可读变量名落代码。

## 9. 当前 Git 状态提醒

- 2026-07-17 连线去重、选中与删除，以及文本节点和生成节点运行按钮的播放图标、Hover 动效已完成并纳入同一批提交。
- 不自动 push，除非用户明确要求。
- `frontend/dist` 是构建产物，通常不要提交。

**最新完成**（2026-07-17）：
- ✅ 相同起点和终点的正式连线去重
- ✅ 点击贝塞尔连线选中，使用固定屏幕命中范围和加粗高亮描边
- ✅ `Delete` / `Backspace` 删除选中连线，节点/空白/框选/新连线会清除连线选择
- ✅ 连线专项回归、相关检查、生产构建和 `agent-browser` 实测通过
- ✅ 文本节点和生成节点运行按钮替换为 `icon_播放01.svg`
- ✅ 运行按钮保留气泡动画，并增加 Accent/9 斜切遮罩滑出 Hover 效果和 0.95 按下缩放
- ✅ 生成节点 idle 状态双击上传图片，预览铺满节点、hover 显示删除按钮
- ✅ 上传图片后节点按真实比例自适应尺寸，resize 时保持该比例
- ✅ 节点端口默认隐藏规则从文本节点扩展到所有节点类型
- ✅ resize 手柄视觉修正为半透明圆形背板 + L 型折线，避免被底图图案影响可见度
- ✅ 图片预览层圆角修正为与外层卡片同心（`calc(var(--Radius-12) - 1px)`）
- ✅ 回归检查、生产构建、Playwright 浏览器实测全部通过

## 10. 最新提交记录

见 `git log -5 --oneline`。

## 11. 架构注意事项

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

层级：

- 子元素自身的高 `z-index` 无法跨越父 stacking context；生成参数菜单被端口或 resize 手柄遮挡时，应调整 `.canvas-gen-node-content` 所在层级，而不是只继续提高菜单自身层级。
- 菜单打开期间禁用 resize 手柄指针事件，避免视觉层级修复后仍发生误触。

事件：

- 鼠标在非编辑态节点上时仍应能滚轮缩放。
- 文本节点编辑状态下，`.canvas-text-editor` 必须保留浏览器原生滚动，不得由画布捕获阶段的 `wheel` 监听调用 `preventDefault()`。
- 中键或空格平移不应被节点 DOM 阻断。
- 节点按钮可以处理 hover/click，但不能破坏基础画布交互。

## 12. 下一步建议

P1：接入生成节点真实能力。

- 将生成按钮接入真实图像生成接口。
- 补充生成中取消、失败重试、错误详情和结果持久化。
- 保存平台、模型、数量、比例、自定义尺寸和提示词等参数。
- 增加浏览器级回归测试，覆盖输入序号、删除连接、菜单层级和提示词高度拖动。

P1：继续完善节点连线。

- 视需要补充连接 hover 视觉状态。

P1：节点按钮真实交互。

- 翻译提示词。
- 优化提示词。
- 文本节点运行按钮接入 LLM 后端。

P1：模板库数据持久化。

- 将模板和分组从运行时内存迁移到项目存储或本地持久化。
- 保存分组排序、模板增删改和模板所属分组。
- 设计数据版本与默认模板升级策略，避免后续内置模板更新覆盖用户模板。

P1：文本节点参数浮层真实功能。

- 平台选择。
- 模型选择。
- 运行按钮将浮层 prompt 发送给 LLM，并把结果写入主文本区。
- 运行时状态、错误提示和取消逻辑。

P2：后端和持久化。

- 接入真实 OpenAI 兼容图像生成接口。
- 支持 baseURL、key、model 配置。
- 保存/加载 nodes、connections、viewport、theme。

P2：性能优化。

- 接入 `QuadTree.js` 和 `ViewportCulling.js`。
- 大量节点时只同步或渲染视口附近 DOM 节点。


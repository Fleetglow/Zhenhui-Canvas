# ZhenHui Canvas 智能体交接文档

更新日期：2026-07-30
项目根目录：`D:\AI\ZhenHui Canvas`  
前端目录：`D:\AI\ZhenHui Canvas\mace-canvas\frontend`  
最近验证的开发服务地址：`http://127.0.0.1:3004/`（2026-07-29 图片预览浏览器复核使用）

这份文档给后续接手开发的智能体使用。重点记录当前真实架构、变量规则、验证方式、已知工作区状态和下一步开发建议。

## 1. 必守约定

- 与用户交流必须使用中文。
- RTK 元命令直接使用 `rtk gain`、`rtk discover` 等；普通 Git、Node、npm 命令按标准命令书写。当前环境可能提示未安装 RTK hook，不要为此把命令改成 `rtk powershell` / `rtk cmd` 包装形式。
- Git 用户名必须是 `Fleetglow`，邮箱必须是 `47961924@qq.com`。
- Git 提交信息必须是中文，不添加额外前缀或后缀；使用简洁标题并补充 1–2 段适度详细的正文，不只写一句，也不要过长。
- 不自动 push，除非用户明确要求。
- 仅更新开发日志或交接文档时，不主动创建 Git 提交；只有用户明确要求提交、合并或压缩历史时才执行 Git 提交操作。
- 不要回滚用户或其他工具留下的未提交改动。
- `frontend/dist` 是构建产物，通常不要提交。

## 2. 项目概况

ZhenHui Canvas 是一个面向 AI 图像创作的无限画布节点工具。当前已完成前端画布交互、DOM/SVG 节点渲染、双向端口拖拽连线、节点复制与组合拖动、Figma Design Token、地图控件、画布背景色、节点 resize、文本节点与提示词模板库、生成节点多状态及参数浮层、预览节点、全屏图片查看/参考图对比、生成日志、设置中心、单项目持久化与图片资源本地落盘。API 平台配置已经具备后端安全持久化、平台/模型增删和排序基础，但生成节点仍使用硬编码平台与模型；后端仍使用 Mock 生成结果，真实图像生成与文本模型能力尚未接入。

当前节点类型包括：

- 文本节点：支持双击编辑、空状态提示、提示词模板库、翻译/优化入口、参数浮层和输入/输出连接。
- 生成节点：支持 idle 上传图片、参数设置、自动比例、1/2/4 张模拟生成结果、结果删除、双击结果进入普通图片预览，以及作为图片来源连接下游。
- 预览节点：支持多个生成节点追加结果、自定义列数、图片排序/删除、拖出图片创建生成节点、普通图片查看和参考图对比。
- 生成日志：每张生成图片独立一条记录，保存批次、运行快照、结果元数据和失败信息；支持跨全部记录翻页、删除、下载、再次运行、图生图和发送到画布。
- 独立图片节点当前没有形成主要业务路径；图片落到画布时统一创建现有生成节点的 idle 上传状态。
- 创建菜单中的“文生图 / 图生图”是复合创建动作，分别生成 `text → generation` 与 `generation → generation` 横向节点链。

节点已经从 Pixi texture 渲染迁移到 DOM/SVG overlay。这样文字和 SVG 图标在放大后保持清晰，不会因为被做成贴图而模糊。

## 3. 运行方式

推荐从项目根目录双击：

```text
D:/AI/ZhenHui Canvas/mace-canvas/run.bat
```

`run.bat` 在同一个终端中启动 FastAPI `8000` 与 Vite `3004`，启动前会处理这两个端口上的旧开发进程，`Ctrl+C` 会关闭本轮前后端进程。

需要分别启动时，前端目录为：

```text
D:\AI\ZhenHui Canvas\mace-canvas\frontend
```

启动前端：

```bash
npm run dev -- --host 127.0.0.1 --port 3004
```

另一个终端启动后端：

```bash
npm run backend
```

构建：

```bash
npm run build
```

重新生成 Figma 变量：

```bash
npm run tokens
```

## 4. 关键文件

```text
mace-canvas/
  run.bat                       Windows 单终端启动入口
  run.py                        FastAPI/Vite 子进程与端口生命周期管理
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
      check-settings-interactions.mjs 设置 API 交互与响应式结构检查
      check-*.mjs                现有回归检查脚本
    src/
      main.js                    画布初始化、缩放平移、快捷键、小地图、主题切换、颜色面板、框选与连线全局事件
      NodeManager.js             DOM/SVG 节点创建、渲染、选择、拖动、删除、resize、文本编辑、参数浮层和端口事件
      PromptTemplateLibrary.js   提示词模板库弹窗、表单、分组管理、Tooltip 与删除确认交互
      promptTemplateState.js     模板、分组、搜索、校验、排序、删除策略和提示词合并规则
      prompt-template-library.css 提示词模板库独立样式
      ImageLightbox.js           全屏图片预览、参考图对比、缩放平移、属性栏和结果操作
      image-lightbox.css         图片预览独立样式
      GenerationLog.js           生成日志数据、弹窗、删除和跨记录图片浏览
      generation-log.css         生成日志独立样式
      SettingsPanel.js           设置中心、通用设置、API 配置、数据保存、关于与赞助弹窗
      settings-panel.css         设置中心独立样式
      ConnectionManager.js       Pixi 正式/临时连线、双向拖线、去重、命中选择、删除与重绘逻辑
      icons.js                   行内 SVG 图标注册表
      design-tokens.css          亮色 CSS 变量，自动生成
      design-tokens-dark.css     暗色 CSS 变量，自动生成
      design-tokens-radius.css   圆角变量，自动生成
      design-tokens.js           JS token 映射，自动生成
  backend/
    main.py                      FastAPI 项目/API 设置保存、图片资源接口及 Mock 生成后端
  tests/
    test_api_settings.py         API Key 后端保存与前端脱敏读取检查
  .mace/                         运行时项目数据，已被 Git 忽略
    project.json                 单项目状态
    settings.json                API 平台配置与后端专属密钥
    assets/input/                上传参考图
    assets/output/               生成结果图片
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
- `Ctrl/Cmd + C` / `Ctrl/Cmd + V` 复制粘贴单个或多个选中节点；粘贴使用旧 ID → 新 ID 映射，并按设置决定是否复制相关连线。
- `Alt + 左键拖动` 复制当前选中节点后继续拖动；多选节点普通拖动时保持组合相对位置。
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
- 节点卡片、文本参数浮层和生成参数浮层的鼠标追踪光晕已在 `89f59c8` 中移除；当前只保留普通 hover/selected 边框、阴影和背景反馈，不要按旧开发日志恢复光晕。
- 没有上游连接时不渲染输入缩略项，提示词区域直接顶到面板上方。
- 输入来源角标是同类型来源序号，不是数量：文本1、文本2、图片1、图片2分别独立编号。
- 输入缩略项 hover 时隐藏序号角标并显示关闭按钮，点击删除对应连接；连接变化后必须刷新参数浮层。
- 提示词区域使用 `flex: 0 0 auto`，参数面板使用 `height: auto`，否则拖动高度会被 flex 布局抵消。
- 菜单打开时 `.canvas-gen-node-content` 提升到 `z-index: 4`，避免被端口和 resize 手柄遮挡；同时禁用 resize 手柄指针事件。

预览节点与图片预览：

- 预览节点允许多个生成节点同时连接并持续追加图片；删除连线只停止后续追加，不清除已接收结果。
- 图片图块固定为 `180×180px`，生成比例以结果记录的 `width/height` 为权威，不使用占位文件的 `naturalWidth/naturalHeight` 覆盖。
- 预览节点支持最少 2 列的自定义列数、图片原生拖拽排序、Hover 删除和加载失败占位；将图片拖到空白画布会创建生成节点的 idle 上传状态，原图片保留。
- 单击预览图片约 250ms 后打开普通模式；双击在存在第一张参考图时进入对比模式，无参考图时打开普通模式。
- 生成节点成功结果使用同一图片预览模块，但仅支持双击进入普通模式。由于结果图片本身承担节点拖动，使用同一图片在 360ms 内的第二次 `pointerdown` 判断双击。
- `ImageLightbox` 采用懒创建 DOM，外壳铺满 `100vw × 100vh`；右侧属性栏固定 320px，显示生成快照和四个结果操作。
- 普通和对比模式的生成图使用结果快照宽高；参考图使用自身比例。对比为同舞台重叠裁切：左侧参考图、右侧生成图，2px 滑竿和 40px 手柄基于舞台坐标固定，不进入图片缩放/平移 transform。
- 支持滚轮鼠标位置缩放、拖动平移、10%–800% 范围、点击百分比恢复原始像素 100% 并居中，以及最长边适配。
- 提示词默认最多 7 行，仅溢出时显示展开/收起。复制完整快照提示词；成功时复制图标和“已复制”变为 `Colors/Semantic/Success/9`，3 秒后恢复 `Text/Second` 灰色。
- 图片预览和快捷键弹窗遮罩统一使用 `Colors/Neutral/Neutral Alpha/2` 与 `blur(18px)`。

生成日志、项目持久化与图片资源：

- 右侧工具栏最左侧使用原始 `历史记录.svg` 作为日志入口；日志弹窗为 `1200×800px`，默认 5 列，窄屏响应式降列。
- 每张生成图片独立写入一条日志；同批记录共享 `batchId`，并保存 `resultIndex` / `resultCount`。记录按时间倒序，不设置数量上限，标签完整显示且空间不足时自动换行。
- 日志结果复用 `ImageLightbox`。翻页范围为全部日志记录，不局限于单批输出；上一条支持 `←` / `↑` / `A` / `W`，下一条支持 `→` / `↓` / `D` / `S`。
- 当前日志支持成功/失败数据、单条删除、下载、再次运行、图生图和发送到画布；再次运行仍是创建恢复参数的新节点，不会立即发起 API 请求。
- `main.js` 每秒比较一次项目快照，仅在变化时保存；启动时恢复节点、连线、视口、主题、亮暗背景色和生成日志。生成中的节点持久化时归一为 idle，避免刷新后卡在运行中。
- 项目数据写入 `.mace/project.json`；上传参考图写入 `.mace/assets/input/`，生成结果写入 `.mace/assets/output/`，项目和日志保存稳定的 `/api/assets/...` URL。
- 删除节点或日志暂不自动删除磁盘资源；后端已有单资源删除接口，但资源引用分析与孤儿清理尚未实现。

提示词模板库：

- 入口是文本节点底部模板库图标，只有存在目标文本节点时才能执行追加或替换。
- 支持列表视图和网格视图切换，默认为列表视图。
- 网格视图使用 `repeat(auto-fit, minmax(200px, 1fr))`：卡片最小宽度 200px、自动填满当前行，高度保持 200px；包含 150px 高度缩略图、模板名称和内容预览。
- 网格卡片 hover 时显示轻微上移、阴影变化、"查看详情"蒙层和追加/替换快捷按钮。网格和详情页的替换按钮均使用 `primary-bubble-effect`。
- 没有图片的模板显示 16×16 图片图标占位符，颜色为 `--Colors-Neutral-Neutral-Alpha-7`。
- 网格视图详情页和编辑页采用左右布局：返回按钮在左侧，内容区域在右侧。
- 主弹窗支持分组 tabs、中文搜索、模板列表、模板详情、新增和编辑。
- 模板可保存可选图片；新增/编辑支持文件选择、拖放、剪贴板粘贴、预览和删除图片，详情页可打开模板大图查看器。图片当前与模板数据一起保存在运行时内存中。
- 详情页点击提示词文本直接复制到剪贴板，提示词文本有 hover 样式（指针、背景高亮、8px 圆角）。
- 复制功能支持降级：优先使用 `navigator.clipboard.writeText()`，权限被拒时自动降级到 `document.execCommand('copy')`。
- 追加和替换通过 `NodeManager.getNodeText()` / `setNodeText()` 修改文本节点主内容，不写入参数浮层 prompt。
- "默认"分组固定在首位，不可重命名、不可删除；其他分组支持新增、重命名、拖拽排序和删除。
- 删除模板或分组使用按钮锚定的气泡确认框。非空分组删除时必须选择删除模板或迁移到默认分组。
- 主弹窗与分组管理弹窗背景当前使用 `Panel/solid`；遮罩使用 `Colors/Neutral/Neutral Alpha/2` 与 `blur(18px)`。删除确认气泡同样使用 `Panel/solid`。
- 删除确认气泡中的红色危险按钮背景使用 `Colors/Semantic/Error/9`，文字使用 `Colors/Default/white`。不要使用 `Text/White`，因为暗色主题下该变量解析为深色。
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

- 输出端口按下开始正向临时连线；拖到目标节点卡片任意位置松开即可尝试连接，不要求精确命中输入端口。
- 输出端拖到空白画布松开时复用创建菜单，过滤掉不兼容类型与“文生图 / 图生图”复合入口；选择后创建目标节点并连接 `原节点 → 新节点`。
- 文本节点和生成节点的输入端口支持反向临时连线；拖到空白画布松开时菜单固定只显示“生成 / 文本”，选择后连接 `新节点 → 原目标节点`。
- `ConnectionManager.drawingConnection` 根据方向保存 `fromNodeId` 或 `toNodeId`；临时贝塞尔曲线、直接落到现有节点和菜单创建均保持来源到目标方向。
- 文档级 `pointermove` 使用世界坐标更新临时连线；按 `Escape` 或不满足创建条件时取消。
- 相同起点和终点的正式连线去重；预览节点不能作为来源，预览目标只接受生成或图生图来源，非法连接静默拒绝。
- 单击连线选择；双击命中同一贝塞尔曲线立即断开；`Delete` / `Backspace` 优先删除选中连线。
- 鼠标悬停正式连线时，贝塞尔中点显示圆形断开按钮；按钮位于独立 `#connection-control-layer`，不能放回会被 `restoreNodes()` 清空的 `#node-layer`。
- 正式线和临时线为 2px `Neutral Alpha/8`；选中节点的全部输入/输出线叠加约 15% 线长、1.5 秒周期的 `Neutral Alpha/12` 短流光，`prefers-reduced-motion` 时停用。
- 节点移动、resize、主题切换和删除会重绘或清理相关 Graphics；删除节点同步移除关联连接和动画层。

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
- 节点卡片和大部分参数浮层使用 `Panel/default`；提示词模板库主面板、分组弹窗、图片预览右侧栏和删除确认气泡使用 `Panel/solid`。不要再把所有业务面板概括为同一个 Panel Token。
- 模板库遮罩统一使用 `Colors/Neutral/Neutral Alpha/2` 与 `backdrop-filter: blur(18px)`。

设置中心：

- 右侧工具栏设置入口打开 `SettingsPanel`；弹窗为 Figma `651:15541` 对应的四页结构：通用、API 配置、数据保存、关于。
- 通用设置使用 `localStorage` 保存：启动时加载最近画布、复制节点时保持连线、显示图片生成时间、鼠标滚轮缩放、X 键删除节点、输出至预览。
- “输出至预览”在点击生成时立即查找或创建右侧预览节点并连接；生成成功后写入本次捕获的预览节点，失败时保留空预览和连线。
- API 配置通过 `GET/PUT /api/settings` 保存到 `.mace/settings.json`。完整 API Key 只存在后端文件中；读取接口只返回 `hasApiKey` 和末四位掩码，空白 Key 保存表示保留旧密钥。
- API 页支持平台切换、输入编辑、新增/删除/保存平台、手动增删生图/文本模型；真实“拉取模型”仍禁用。平台列表高度随数量实时变化，六点手柄用于原生拖动排序，排序后保存数组顺序。
- 删除平台使用与提示词模板库同构的按钮锚定气泡确认框，不再使用浏览器原生 `confirm`；点击外部或按 `Esc` 关闭。
- API 页在完整弹窗宽度保持 Figma 比例；小屏时平台栏在 180–240px 间收缩，右侧内容填满剩余宽度且不产生水平滚动。数据保存页按钮强制单行。
- 数据保存页当前只有 Figma 静态结构，目录迁移、打开目录、ZIP 导入导出和清除数据仍禁用；关于页的赞助弹窗使用用户原始支付宝/微信二维码，支持关闭按钮、`Esc` 和点击外部遮罩关闭。
- 关于页的检查更新和 GitHub 入口仍禁用：当前没有发布更新机制，也没有已确认的规范仓库 URL。

## 7. 当前验证记录

2026-07-30 最新状态：

- 统一滚动条、连线悬浮断开按钮、节点复制粘贴、多选组合拖动和 `Alt` 拖动复制已完成真实浏览器验证；复制后的内外部连线映射符合 Cat Canvas 语义。
- “输出至预览”已在浏览器验证：点击生成时立即创建并连接预览节点，后续生成复用同一预览节点。
- 设置四页主要 Figma 几何、API 小屏响应式、数据保存按钮单行、赞助二维码和 API 基础交互已经过浏览器测量或操作验证。
- API 设置安全检查通过：`python tests/test_api_settings.py` 为 1/1 OK；公开读取不返回 `apiKey`，只返回掩码。`node frontend/scripts/check-settings-interactions.mjs` 通过。
- 平台列表自适应高度已浏览器验证：3 项为 212px，4 项为 260px，删除后恢复 212px。
- 2026-07-30 最后补充的平台删除气泡、拖动排序和赞助弹窗点击外部关闭已完成源码与语法检查，但尚未进行最终浏览器验收；新会话应先验证这三项，不要直接标记为用户已验收。
- 本批次未运行完整生产构建；按用户约定只执行了聚焦检查、语法检查和 `git diff --check`。

- 图片预览普通/对比模式、生成节点结果查看和输入端反向创建节点均已完成浏览器验收。
- 生成日志已由用户完成浏览器验收：一次生成 4 张会产生 4 条记录；全记录方向键与 `W/A/S/D` 翻页、标签换行、5 列布局、删除和派生操作正常。
- 单项目持久化已由用户验收：节点、连线、视口、主题、背景、生成结果和日志刷新后可恢复。
- `run.bat` 单终端启动、旧 Vite/FastAPI 端口处理已由用户验收。
- 上传参考图和 Mock 生成结果本地落盘已由用户验收，项目 JSON 与日志使用稳定 `/api/assets/...` 地址。
- 上述日志、持久化与资源落盘批次按用户约定未运行自动测试、生产构建或额外浏览器验证；验收结论来自用户实际操作。

历史关键检查记录：

```bash
node scripts/check-token-names.mjs
node scripts/check-token-source.mjs
node scripts/check-theme-support.mjs
node scripts/check-generation-node.mjs
node scripts/check-text-node-style.mjs
node scripts/check-dom-node-rendering.mjs
node scripts/check-canvas-interactions.mjs
node scripts/check-minimap-refresh.mjs
node scripts/check-connections.mjs
node scripts/check-node-delete.mjs
node scripts/check-grid-style.mjs
npm run test:templates
npm run build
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
- 图片预览普通模式：`1407:4094`
- 图片预览对比模式：`1507:4270`
- 图片预览总入口：`1508:4395`

用户导出的参数浮层 SVG 图标来源：

```text
F:\Users\Desktop\新建文件夹
```

已使用的文件包括 `icon_平台.svg`、`icon_模型.svg`、`icon_播放01.svg`。这些 SVG 在代码中已将固定 `fill` 改为 `currentColor`，后续替换图标时也要保持颜色由 CSS 变量控制，以适配暗色模式。

做视觉调整前优先看 Figma，再按当前 Figma 可读变量名落代码。

## 9. 当前 Git 状态提醒

- 2026-07-30 设置与画布交互批次在 `feature/settings-and-canvas-interactions` 开发；包含设置中心、API 配置安全持久化、复制/组合拖动、连线悬浮断开和输出至预览。
- 本地提交尚未推送远程；除非用户明确要求，不自动 push。
- `2026-07-21-preview-node-connection-plan.zh-CN.md`、`superpowers/specs/2026-07-24-connection-interaction-design.md`、`frontend/AGENT_HANDOVER.zh-CN.md` 与 `frontend/DEVLOG.zh-CN.md` 已由用户删除或整合，不要恢复。
- 工作区长期存在未跟踪的 `.learnings/`、`mace-canvas/.hermes/` 和异常 `nul`，不要误加入业务提交；未获确认前不要删除。
- `frontend/dist` 是构建产物，通常不要提交。

**最新完成**（2026-07-30）：

- ✅ 统一全局滚动条并增加连线中点断开入口
- ✅ 节点复制粘贴、组合拖动与 `Alt` 拖动复制
- ✅ 设置中心四页 Figma UI 与小屏响应式
- ✅ 通用设置接入现有画布行为
- ✅ API 平台配置后端安全持久化、平台/模型增删和排序基础
- ✅ 生成点击时创建或复用预览节点
- ⚠️ 平台删除气泡、拖动排序和赞助弹窗遮罩关闭待新会话最终浏览器验收
- ✅ 图片预览普通/对比模式及双向节点创建已验收
- ✅ 生成日志：每图一条、无上限、完整标签换行、1200×800、默认 5 列
- ✅ 全日志记录翻页，支持方向键与 `W/A/S/D`
- ✅ 批次字段、失败日志数据、单条删除及结果派生操作
- ✅ 单项目自动保存与启动恢复
- ✅ `run.bat` 单终端统一启动 FastAPI 与 Vite
- ✅ 上传参考图和生成结果本地落盘
- ⏭️ 下一阶段：接入真实图像生成

## 10. 最新提交记录

```text
5a739eb 实现节点复制与组合拖动交互
23f66ff 统一滚动条并增加连线断开入口
c14cedf 同步生成日志现状与真实生成规划
b17f9c3 实现画布图片资源本地落盘
2d4033a 实现单项目持久化与统一启动入口
6cd6eb0 完善生成日志批次与失败记录
4cf83fc 实现生成日志与跨记录图片浏览
ca7365e 扩展生成结果预览与双向节点创建交互
2d3e21f 完善图片预览交互与弹窗样式
b47fe9c 实现预览图片查看与对比功能
```

## 11. 架构注意事项

DOM/SVG overlay：

- 节点 DOM 在 `#node-layer` 中。
- Pixi 负责底层画布、世界坐标、背景网格、正式/临时贝塞尔连线和短流光动画。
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
- 生成结果图片按下会开始节点拖动并触发 pointer capture，不能只绑定原生 `dblclick`；当前使用 360ms 内第二次 `pointerdown` 打开普通预览。
- 连线拖拽在 document 捕获阶段统一消费 `pointerup`；修改输入端/输出端方向时必须同时维护 `drawingConnection`、临时曲线方向、目标节点命中、空白创建菜单和自动连接方向。

## 12. 下一步建议

### P0：真实图像生成前置接通

1. 先浏览器验收平台删除气泡、六点拖动排序、排序刷新持久化和赞助弹窗点击外部关闭；验收后不需要继续扩展设置 UI。
2. 将设置页平台数组接入生成节点平台/模型菜单。当前 `NodeManager.js` 仍硬编码 `GENERATION_PLATFORMS` / `GENERATION_MODELS`，设置改动不会影响节点。
3. 节点改存稳定 `platformId`，日志同时保存运行时平台名称快照；处理平台改名、删除和旧项目名称字段迁移。
4. 修正生成节点作为上游图片来源的收集：当前 `getGenerationInputs()` 只读取 `source.data.image`，不会读取上游成功结果 `source.data.results`。最小方案按连线和结果顺序传全部成功图片并去重。
5. 收紧本地后端边界：真实付费 API 接入前把监听地址从 `0.0.0.0` 改为 `127.0.0.1`，CORS 不再使用 `*`。
6. 定义画布统一生成协议：前端发送 `platformId/model/prompt/count/width/height/quality/referenceImages`；后端按 `platformId` 读取密钥，统一处理远程 URL / Base64 并直接落盘。
7. 增加生成前配置校验和过期响应保护；节点删除或重新运行后，旧请求不得覆盖新结果。

### P0：真实图像生成（前置完成后）

- 先参考 Cat Canvas 的配置与生成调用方式，第一版只接入一个同步 OpenAI 兼容接口，不同时扩展多个供应商专用协议。
- API Key 只保存在后端 `.mace/settings.json`；前端、项目 JSON、生成日志和控制台输出都不得保存或回显密钥。
- 用真实请求替换 `NodeManager.runGeneration()` 中的固定计时器与占位图片，完成真实 `generating → success / failed`。
- 后端返回稳定 `/api/assets/output/...` URL；节点、预览和日志继续消费现有本地资源结构。
- 保存真实耗时、错误信息与服务端请求标识；取消、超时、重试和异步任务轮询在同步接口稳定后继续补齐。

### 生成日志尚未完成部分（按实施阶段）

> **重点：以下内容不是当前第一版遗漏 Bug，应按依赖阶段实施，不要一次性塞回日志模块。**

#### 真实生成阶段

- 将真实 API 成功、失败、超时和取消状态写入现有日志结构。
- 失败记录增加可见的错误详情、再次运行/重试入口；当前失败数据已能保存，但没有完整失败操作 UI。
- 保存真实请求 ID、任务 ID、种子、服务商返回元数据和真实耗时，但不得保存密钥或完整认证头。
- 请求取消与失败重试应复用生成节点运行入口，日志模块只传递历史快照，不直接耦合具体服务商 SDK。

#### 日志增强阶段

- 提示词搜索，以及按状态、平台、模型、时间筛选。
- 多选、全选、批量删除、批量下载和清理全部失败记录。
- 记录数量不设上限；当真实数据量出现性能问题时，再增加分页、虚拟列表、缩略图或懒加载，不提前引入复杂缓存层。

#### 图片资产生命周期阶段

- 明确“删除日志”“删除节点”“删除磁盘原图”三者的独立语义。
- 根据节点、预览和日志引用关系识别孤儿资源，再提供安全清理入口；当前 `DELETE /api/assets/...` 已存在，但不会自动调用。
- 处理磁盘文件缺失、URL 失效、项目迁移和资源目录备份。

#### 视频生成阶段

- 增加视频结果记录、视频缩略图、播放预览、下载和再次运行；不要在图片生成接口稳定前混入视频日志。

### 后续阶段

- 文本与模板真实能力：接入翻译、优化提示词和文本节点 LLM 运行；模板、分组、排序和视图偏好仍需纳入项目持久化。
- 多项目管理：当前仅保存一个 `.mace/project.json`；数据结构稳定后再增加项目列表、切换、重命名、备份和导入导出。
- 大画布性能：大量 DOM 节点出现真实瓶颈后再接视口裁剪或空间索引。


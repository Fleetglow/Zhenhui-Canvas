# ZhenHui Canvas 智能体交接文档

更新日期：2026-08-18
项目根目录：`D:\AI\ZhenHui Canvas\mace-canvas`
当前开发分支：`master`

本文只记录当前现役事实。历史过程与正式提交追溯见 `docs/DEVLOG.zh-CN.md`。

## 1. 必守约定

- 与用户交流使用中文。
- Git 作者固定为 `Fleetglow <47961924@qq.com>`。
- Git 提交信息使用中文，不添加额外前缀或后缀；不自动 push。
- 不回滚用户或其他工具留下的改动。
- 不提交 `.mace/`、`frontend/dist/`、`.hermes/`、`.learnings/`、`.pi-subagents/` 或凭据。
- UI 调整优先核对 Figma、Design Token 和用户指定的参考项目；当前 API 设置参考项目为 `D:\AI\Infinite-Canvas`。
- 用户删除或整合的旧计划、旧交接文档不要恢复。

## 2. 项目定位与运行

ZhenHui Canvas 是面向 AI 图像与文本创作的无限画布节点工具。前端使用 Vite、原生 DOM/SVG 和 PixiJS；后端使用 FastAPI。节点 DOM 位于 `#node-layer`，PixiJS 负责画布、网格、连线和流光。

### 悬浮工具条与图像编辑

生成节点选中时，在节点上方 10px 显示悬浮工具条（`fixed` 定位，z-index 99）。工具条按钮根据节点状态动态调整：

- **未上传图片**：不显示工具条
- **上传了图片**：显示编辑、**生成**、用做参考图、上传、下载
- **生成中**：不显示工具条
- **生成成功**：显示编辑、**重新生成**、用做参考图、上传、下载

按钮分为三组并以竖线分隔：编辑、生成（或重新生成）/用做参考图、上传/下载。编辑按钮打开标注、局部重绘、裁剪和扩图菜单；当前仅标注模式已实现。上传会选择新图片并清空原生成结果，仅保留该上传图。下载单图时直接下载；多图时使用 `fflate` 打包为 ZIP，仅弹一次保存窗口。

标注模式使用全屏编辑器，支持自由画笔、矩形、椭圆、数字标签、文字、橡皮擦、颜色、`1–64px` 笔刷大小、撤销、恢复、清空、应用和关闭。`[`、`]`、`【`、`】` 可按 `1px` 调整笔刷；自由画笔显示随笔刷大小与缩放变化的圆形光标，空格平移时显示抓手。应用单图或上传图时更新原节点，多图结果则创建独立拆分节点并保留原节点。

**工具条参数浮层联动规则：**

- 空节点（无上传图、无生成结果）默认显示参数浮层
- 有上传图片或生成成功后自动隐藏参数浮层；生成中时强制隐藏
- 点击"生成"按钮：打开参数浮层
- 点击"重新生成"按钮：将选中图片的生成参数带回参数浮层并打开
- 点击"用做参考图"按钮：创建后续生成节点并建立连线；多图且选中某张结果时，先拆分该结果，再从拆分节点创建连线
- `openGenerationParams(id)` 方法负责设置 `openGenerationParamsNodeId` 和 `forceOpenGenerationParams` 标志

**节点标题名称：** 无图片时显示"生成"，有上传图或生成成功时显示"图片"

工具条在以下情况下自动隐藏：

- 取消选中节点
- 拖动节点（`startDrag`）
- resize 节点（`startResize`）
- 节点未上传图片或生成中

拖动/resize 结束后工具条会在新位置重新显示。生成失败时，错误复制按钮点击后显示"已复制"提示（绿色，1.5 秒自动恢复）。相关方法：`createFloatingToolbar()`、`updateFloatingToolbar()`、`hideFloatingToolbar()`、`openImageEditMode()`、`openImageAnnotation()`。

```bash
python run.py
```

或双击：

```text
run.bat
```

服务地址：

- 前端：`http://127.0.0.1:3004/`
- 后端：`http://127.0.0.1:8000/`
- 健康检查：`GET /api/health`

`run.py` 只关闭由 `node.exe` / `python.exe` 占用的旧开发端口，并在退出时结束本轮前后端进程。

生产构建：

```bash
cd frontend
npm run build
```

## 3. 关键目录与文件

```text
backend/main.py
  设置、项目、资源、模型拉取、协议验证、图片生成后台任务、文本生成

frontend/src/NodeManager.js
  节点状态、平台/模型回退、文本与图片生成、生成结果布局和画布节点交互

frontend/src/ConnectionManager.js
  节点连线、选中节点的流动效果和连线删除

frontend/src/SettingsPanel.js
  设置中心、通用交互开关、平台/模型草稿、验证地址、验证协议和保存策略

frontend/src/GenerationLog.js
frontend/src/generation-log.css
  生成日志弹窗、图片预览入口、彻底删除确认、失败原因复制和日志卡片视觉层

frontend/src/ImageLightbox.js
  图片预览、下载、缩放、彻底删除确认和图片操作分发

frontend/src/ImageAnnotationEditor.js
frontend/src/image-annotation-editor.css
  全屏图像标注、工具状态、历史、笔刷快捷键和圆形光标

frontend/src/PromptTemplateLibrary.js
frontend/src/promptTemplateState.js
  提示词模板库交互、状态恢复和项目序列化

frontend/src/settings-panel.css
frontend/src/model-selector.css
  设置中心和模型选择弹窗样式

frontend/scripts/check-canvas-history.mjs
frontend/scripts/check-canvas-interactions.mjs
  画布撤销/反撤销、图片导入和交互契约检查

frontend/scripts/check-generation-node.mjs
frontend/scripts/check-generation-protocol.mjs
frontend/scripts/check-generation-result-actions.mjs
frontend/scripts/check-settings-model-selector.mjs
frontend/scripts/check-text-node-style.mjs
  生成节点、生成协议、设置交互和文本节点样式契约检查

tests/test_api_settings.py
tests/test_image_generation_contract.py
  设置安全、协议分发、本地假上游、图片生成和多图图像理解契约测试

.mace/settings.json
  本地平台地址、协议、模型和完整 API Key；已被 Git 忽略

.mace/project.json
  单项目画布、生成日志和提示词模板库状态

.mace/assets/input/
.mace/assets/output/
  输入素材与生成结果
```

## 4. API 设置现状

### 4.1 平台结构

平台主要字段：

```json
{
  "id": "stable-id",
  "name": "平台名称",
  "baseURL": "https://example.com",
  "apiKey": "仅后端保存",
  "protocol": "openai | apimart",
  "imageModels": [],
  "textModels": []
}
```

- 新平台和缺少 `protocol` 的旧配置默认使用 `openai`。
- 已明确保存为 `apimart` 的平台保持不变。
- 公开设置接口不返回完整 Key，只返回 `hasApiKey` 和掩码；输入框留空保存时保留旧 Key。

### 4.2 保存策略

只有以下两种操作会写入 `.mace/settings.json`：

1. 用户点击“保存”；
2. 平台列表拖动排序。

下列操作只修改当前页面草稿，不自动保存：

- 验证地址、验证协议；
- 新增、删除、切换平台；
- 编辑名称、地址、Key、协议；
- 拉取模型后应用选择；
- 手动添加、编辑、删除、清空模型；
- 图片模型和文本模型拖动排序。

关闭页面前未点击保存的草稿不会写入设置文件。平台拖动排序是唯一自动保存例外。
新建但未保存的平台可以验证地址、协议和拉取模型，但不会进入画布节点的平台菜单；手动保存成功后才对节点可见。

翻译优化 Tab 使用独立的单个平台配置：平台可编辑但不可删除，只配置文本模型；首个文本模型是翻译和优化的默认模型，设为默认会将模型移至首位。该平台与生成 Tab、普通文本节点完全隔离；默认模型为空时提示检查翻译优化配置，不自动回退。

### 4.3 验证 UI

基础信息卡参考 Infinite-Canvas：

```text
验证地址  验证协议  [OpenAI 直连 ▼]
验证结果
```

- “验证地址”只调用 `/v1/models`，检查当前表单地址与 Key，不修改协议。
- “验证协议”先探测 `/v1/tasks/healthcheck_probe_do_not_submit`，再探测 `/v1/models`，识别 `apimart` 或 `openai`。
- 验证使用当前未保存草稿；新输入 Key 只发送到本机后端完成验证，不写设置文件。输入框为空时后端复用已保存 Key。
- 验证结果在操作行下方独立显示；修改地址、Key 或协议后清除旧结果。

### 4.4 模型管理

- “拉取模型”始终打开选择弹窗，即使没有新增模型。
- 后端分类优先级：视频、图片、文本；视频模型当前隐藏。
- 已添加模型重新拉取时默认选中，可取消后应用为最终集合。
- 模型弹窗对齐 Figma `645:9660`：`700×522px`，列表 `668×310px`。
- 图片模型和文本模型各自支持独立拖动排序，不跨类型。
- 文本节点的平台菜单只显示至少有一个文本模型的平台；生成节点只显示至少有一个生图模型的平台。
- “清空”只在列表非空时显示，使用 `template-delete`，宽度由内容和 padding 自适应。
- 模型排序重渲染会保持设置页面 `scrollTop`。

## 5. 生成协议

### 5.1 前端安全边界

图片和文本节点只发送：

- `platformId`
- 模型名称
- 提示词和生成参数

生成请求不发送 API Key、Base URL、Authorization 或完整平台配置。后端按 `platformId` 从 `.mace/settings.json` 读取真实凭据。

### 5.2 APIMart 异步图片生成

```text
POST /v1/images/generations
→ task_id
→ GET /v1/tasks/{task_id}
→ 下载结果到 .mace/assets/output/
```

- 初始等待 10 秒；轮询间隔 5 秒；总超时 1800 秒。
- 尺寸映射为比例与 `1k/2k/4k`。
- Base URL 已包含 `/v1` 时不会重复拼接。
- 本地参考图最长边压到 1536px 后转 JPEG/PNG data URL；外部 HTTP(S) URL沿用远程地址。

### 5.3 OpenAI 直连图片生成

无参考图：

```text
POST /v1/images/generations
```

有参考图：

```text
POST /v1/images/edits
Content-Type: multipart/form-data
```

- 支持 `data[0].url` 和 `data[0].b64_json`。
- 远程 URL 和 Base64 最终统一落盘到 `.mace/assets/output/`。
- `gpt-image-2` 不强制发送 `response_format`。

### 5.4 图片生成任务与刷新恢复

前端不再把图片生成生命周期绑定到单次浏览器请求：

```text
POST /api/generate/image/jobs/{job_id}
GET  /api/generate/image/jobs/{job_id}
```

- 点击生成后，前端先创建生成节点和已连接预览节点的 `generating` 占位，再把 `generationJobId`、`generationStartedAt`、`generationBatchId`、`generationPreviewIds`、`generationRequest`、`generationSnapshot` 与占位结果强制写入项目快照。
- 后端使用 `asyncio.create_task` 运行独立后台任务；页面刷新或轮询请求断开不会取消任务。状态为 `generating`、`success` 或 `error`，完成结果在当前后端进程内保留 24 小时。
- 页面恢复顺序为节点、连线、`resumeGenerations()`；生成节点和预览节点按原 `batchId` 恢复占位，并继续轮询同一个任务。
- 计时基于持久化的 Unix 毫秒时间 `generationStartedAt`，刷新后从原耗时继续，不回到 `0s`。
- 恢复轮询遇到 `404` 时，前端会使用已保存的请求和同一个任务 ID 重新创建任务；这可处理任务尚未成功创建或后端进程重启后的记录丢失，但会重新发起生成，不是恢复原进程中的上游请求。
- 原 `POST /api/generate/image` 保留，用于兼容旧调用。

### 5.5 OpenAI 文本生成

文本节点运行按钮已真实接入：

```text
POST /api/generate/text
→ POST /v1/chat/completions
```

- 下方提示词与上游文本输入按现有顺序合并。
- 后端校验平台和 `textModels`，读取本地凭据并调用上游。
- 文本节点运行按钮：图片输入且提示词为空时调用 `/api/image-to-text` 反推提示词；填写提示词后按用户提示词调用 `/api/generate/text`；无图片且无提示词时提示输入内容。
- 图片描述结果和文本生成结果一样写回文本节点上方文本区；文本节点提示词会作为可选描述要求发送。
- 翻译和优化按钮调用 `/api/translate-optimize`，只使用翻译优化 Tab 的独立平台和首个文本模型；文本节点将结果写入上方文本区，生成节点将结果写入提示词输入。
- 翻译由模型判断目标语言；优化由模型判断文本润色或生图提示词扩写。
- 请求期间被点击图标显示 loading，同组两个按钮禁用；配置缺失、平台不可用或请求失败时，按钮下方显示 3 秒后消失的错误气泡。

### 5.6 图像转文本

图像理解使用配置平台的文本模型，通过 OpenAI 兼容多模态 Chat Completions 接口：

```text
POST /api/image-to-text
→ POST /v1/chat/completions
```

- 请求只发送 `platformId`、模型、图片地址数组和提示词；API Key、Base URL 由后端从 `.mace/settings.json` 读取。
- 多图输出默认按图片分段；如果用户提示词明确要求其他输出格式，优先遵循用户提示词，默认格式不强行覆盖。
- 图片描述最多支持 32 张图片；连接后超过上限会立即在文本节点设置浮层提示，不发送请求。
- 文本节点运行按钮状态：点击后前 15 秒显示 loading；超过 15 秒切换为停止图标，点击可取消请求。
- 文本节点正文编辑态拦截粘贴，只读取剪贴板 `text/plain` 并插入当前光标位置；网页 HTML 样式、图片和其他富内容不会进入 `contenteditable`，也不会触发画布全局图片/节点粘贴。
- 文本节点有图片输入且提示词为空时，点击运行按钮调用 `/api/image-to-text` 反推提示词；填写提示词后按用户提示词调用 `/api/generate/text`。
- 文本节点连接多张图片时，会在同一个多模态请求中描述全部图片，但默认按图片拆成独立段落；相同 URL 来自不同节点时仍视为独立图片。
- 文本节点和生成节点的输入预览始终将文本项排在图片项之前,同类型缩略图可拖动排序;输入数字角标 Hover 后显示 16px 多色删除图标,分别使用 `Neutral/1` 底色、`Neutral Alpha/4` 半透明描边和 `Neutral/12` 叉号,Hover 时隐藏角标黑色背景以避免露出;文本缩略图 Hover 时在 `body` 层、缩略图上方显示浅色气泡式来源文本预览,宽度按内容自适应且最大 240px,默认底部箭头对准缩略图;上方空间不足时自动切换到下方,并改用顶部箭头指向缩略图。气泡外层允许箭头溢出,正文由内部容器单独截断,避免箭头被裁剪,同时不受横向滚动区域影响。用户缩放或平移画布时预览提示自动隐藏。顺序写入 `node.data.inputOrder` 并影响后续文本/图片序号。排序在不会被 `updateParamPanels()` 重建的输入列表上使用事件委托,并通过 Pointer Events 与 document 级捕获监听实现;移动超过 4px 后启动,拖动期间只更新插入线、松开时才移动缩略图,靠近列表左右边缘时自动滚动;缩略图内容禁用指针命中,删除按钮仍可点击。输入项全部显示,数量超过面板宽度时出现横向滚动条;输入区域高度为 72px、顶部内边距 10px,避免右上角数字角标被裁剪。只有在输入列表范围内松开才提交排序,目标项边缘显示强调色插入线,拖到画布或列表外会取消。
- 平台模型必须存在于 `textModels`；本地 `/api/assets/...` 图片会由后端转换为 data URL，远程 HTTPS/HTTP 图片沿用原地址。
- 图像理解上游返回模型不支持图片输入时，前端显示“当前文本模型不支持图片输入，请选择视觉模型”；平台仍复用生成 Tab 的文本模型配置。
- 多图中某张图片地址无效时，返回具体图片序号，不发送上游请求。

## 6. 节点配置与回退

- 节点保存稳定 `platformId`、平台名称快照和模型。
- 图片节点使用 `imageModels`，文本节点使用 `textModels`。
- 平台或模型失效时自动回退到其他具有对应模型的可用配置。
- 没有任何对应模型时才显示“暂无可用模型”。
- 已保存平台的模型草稿变化会同步当前运行时节点菜单；新建未保存平台保持隐藏。是否持久化仍遵守手动保存策略。
- 生成节点收集上游全部成功图片，并在没有结果时保留 idle 上传图片；URL 去重。

## 7. 画布、节点交互与结果持久化

- `Ctrl+Z` 撤销、`Ctrl+Y` / `Ctrl+Shift+Z` 反撤销保存节点与连线快照，最多 30 步；视口不进入历史。文本编辑保留浏览器原生文字撤销。撤销/重做前立即同步捕获待处理的历史快照，解决快速删除后撤销失败的问题。
- 支持粘贴截图、网页图片、资源管理器图片，以及拖入一个或多个图片文件；图片保存到 `.mace/assets/input/` 后创建生成节点。抓手/选择模式使用 `mace-canvas-interaction-mode` 记忆；小地图开关（`mace-canvas-minimap-visible`）、网格开关（`mace-canvas-grid-visible`）与吸附开关（`mace-canvas-snap-enabled`）均使用 localStorage 记忆，启动时恢复上一次开关状态。
- 生成节点新建默认 `300×200`；空闲空节点可自由缩放。修改分辨率、比例或自定义比例只更新生成参数，不调整卡片尺寸；点击生成后才按目标比例调整。自定义比例与自定义尺寸双向联动，尺寸反算为简化比例，分辨率入口显示实际自定义比例而非自定义。上传图片、生成中或已有结果时缩放锁定比例，最长边至少 200px、最短边至少 160px；成功结果优先使用实际宽高。节点 resize 时悬浮工具条自动隐藏，resize 结束后更新位置并重新显示。
- 生成节点空闲态双击：已上传图片则打开图片预览（imageLightbox 单图查看），未上传则打开文件选择框上传素材。该双击检测复用文本节点的 `lastTextPointerDown` 计时。
- 图片预览“再次运行”创建默认 `300×200` 生成节点并带入原提示词、生成参数和参考图；“用做参考图”创建载入当前图片的生成节点，并在右侧连接一个参数保持默认的生成节点；“发送到画布”创建载入当前图片的单个生成节点。载图节点复用上传图片尺寸规则，不小于默认宽度或图片最小边限制。存在参考图时，Lightbox 可在结果图与参考图之间切换对比，并保留当前缩放和视图状态。
- 跨浏览器实时同步：后端新增 `GET /api/project/stream`（SSE，纯 HTTP 无新增依赖），保存项目（`PUT /api/project`，带 `X-Client-Id` 头）后向所有已连接客户端广播快照并排除发送方；前端 `connectProjectSync` 用 `EventSource` 接收并 `applyProject(project, true)`，远端同步跳过 viewport 与 theme 以保留各自本地偏好，并写回 `lastSavedProject` 防回环。节点拖动结束（`endDrag`）强制保存以近实时传播移动。
- 生成运行时先按本次数量创建 `generating` 占位结果。若已连接预览节点，占位会立即同步到预览；成功后按同一 `batchId` 替换，失败后移除。`outputToPreview` 只控制无连接时是否自动创建预览节点。
- 多图生成成功后可单击某张结果切换选中状态；选中态沿用 hover 描边颜色并加粗为 2px，再次点击同一张或点击画布其他位置取消选中。选中索引保存在 `node.data.selectedResultIndex`，删除结果时同步校正。渲染多图网格时只读取不修改 `selectedResultIndex`，确保选中状态不被渲染流程重置。
- 多图生成结果右键菜单提供“拆分”，可把目标图片创建为独立生成节点并保留图片 URL、尺寸、生成参数、提示词和参考图信息；单图结果不显示拆分菜单。
- 多图生成和失败均显示对应数量的网格格子；成功后替换为实际响应图片。参数“生成数量”只影响下一次请求，不改变已有结果的 resize 布局。
- 创建菜单面板使用半透明背景和 `backdrop-filter` 背景模糊，提高复杂画布背景上的文字可读性。
- 临时生成状态菜单、Mock 成功占位图及其专用检查已退役；不要恢复。
- 文本节点参数浮层默认隐藏，仅由工具栏的“模型图标 + LLM”按钮开关；浮层宽度为 480px，切换节点、多选或进入文本编辑会关闭。
- 文本节点已输入文字使用 `Text/Sub`，空文本节点占位提示使用 `Text/Disable`；对应 CSS 为 `var(--Text-Sub)` 和 `var(--Text-Disable)`。
- 通用设置分为“基础设置”和“交互与显示”；节点悬停放大默认关闭，开启时同时启用上浮与缩放；连线流动特效默认开启。
- 统一图片生成成功响应使用稳定 `/api/assets/output/<filename>` URL。
- 上游图片生成错误由后端提取 `detail/error/message/msg` 等字段并转为具体原因；前端按同样字段解析，常见英文原因本地化后保留原始信息。生成节点失败格可直接选中错误文字，也可用复制按钮复制。
- 生成日志每图一条、无数量上限，保存 `batchId/resultIndex/resultCount`；失败也记录。日志弹窗最大 `1240×820px`，默认 5 列并随视口降为 4/3/2 列；图片缩略图带内边距，提示词固定单行省略。
- 失败日志使用浅红虚线错误面板；点击失败原因可复制完整错误。生成节点错误复制按钮点击后显示已复制提示 1.5 秒并变为绿色，自动恢复原样。
- 图片预览和日志卡片的“彻底删除”均使用提示词模板库同款页面内确认气泡。确认后同步删除日志记录、预览/生成节点图片引用及匹配的 `.mace/assets/output/` 本地文件；取消不修改数据。关联优先使用 `logId/logOutputId/sourceResultId`，旧数据兼容 URL 匹配。
- 项目每秒比较快照，仅变化时写 `.mace/project.json`。
- 提示词模板、分组、排序和图片 URL 位于项目快照的 `promptTemplates`；旧项目缺少该字段时恢复内置模板。
- 模板图片先保存到 `.mace/assets/input/`，项目文件只保存 `/api/assets/input/...` URL；取消未保存模板可能留下孤儿图片，当前不自动清理。
- 生成中的任务和占位会原样持久化；刷新后恢复节点与连线并继续轮询后台任务，不再归一为 idle。
- 从图片预览或生成日志彻底删除时会删除关联输出文件；单独删除画布节点仍不会自动进行孤儿资源扫描，资产孤儿分析仍未实现。

## 8. 安全与本地边界

- 后端只监听 `127.0.0.1`。
- CORS 只允许 `127.0.0.1:3004` 和 `localhost:3004`。
- Pydantic 生成请求使用 `extra="forbid"`；验证错误固定返回 `请求参数无效`，不回显凭据。
- 凭据不得进入项目 JSON、节点数据、生成日志、控制台、错误总结或 Git。

### 8.1 运维操作红线（验证与重启）

- **禁止向真实持久化端点灌测试数据**：验证 `PUT /api/project`、广播、SSE 等写接口时，绝不能用脚本向真实端点发送测试数据。这类请求会立刻写盘覆盖 `.mace/project.json`，并经由 SSE 广播推送到用户已打开的浏览器窗口，造成画布数据丢失且难以回滚（`.mace/` 被 gitignore，无历史可恢复）。只做**只读验证**（如健康检查、只读读取快照）；必要时临时加一个不落盘的验证端点。
- **重启后端**：Bash 默认 `python` 已配置为 `C:/Users/Administrator/AppData/Local/Python/bin/python.exe`（3.14.6，已有 fastapi + uvicorn）。`run.py` 启动前会先 `taskkill` 占用 3004(node)/8000(python) 的旧进程，重跑即干净重启。
- **诊断脚本须在同一 Bash 调用内写完即运行**：Write 工具与无沙箱 Bash 的文件系统视图可能不一致，诊断脚本应在同一 Bash 调用里用 heredoc 写入并立即执行；`python -c` 多行在本环境会解析失败；SSE 流式读取须用 `read(1)` 逐字节，不可用 `read(1024)`（不足 1024 字节会阻塞到断连）。

## 9. 最近验证状态

2026-08-18：

- 全屏图像标注编辑器已接入“编辑 > 标注”，支持完整标注工具、撤销/恢复、清空、应用、关闭、笔刷数值提示、方括号快捷键及随缩放变化的圆形笔刷光标。
- 标注结果会持久化到输出资源；多图标注创建独立拆分节点，单图结果或上传图更新原节点。
- JavaScript 语法检查和 `git diff --check` 通过；按协作约定未运行测试、生产构建、开发服务器或浏览器自动化。

2026-08-17：

- 已提交 `3d8b4a3`：图片 Lightbox 支持结果图/参考图对比，并统一下载按钮样式。
- 已提交 `6dd5195`、`87022c3`：多图结果支持拆分；“用做参考图”改为创建后续节点和连线，选中多图结果时先拆分再连接。
- 已提交 `2bea20c`：生成节点工具条合并为“编辑”入口，下拉菜单提供标注、局部重绘、裁剪和扩图。

2026-08-14：

- 已提交 `7483fe3`：节点内图片不响应 Alt+点击保存，图片预览 Lightbox 保留保存能力；节点 Alt+拖拽复制不受影响。
- 已提交 `9604747`、`6456103`、`f0919f6`：平移期间通过 `body.is-panning` 隐藏悬浮工具条和参数浮层，结束后按最新画布坐标重算工具条位置；删除节点时隐藏工具条。
- 已提交 `6770116`：彻底删除图片时同步清理生成节点主图与参考图缩略图引用。
- 已提交 `d8b7028`：图片预览“再次运行”会带入原任务参考图；生成节点提示词区域只接受纯文本粘贴和输入。
- 有上游文本节点连接时，生成节点只使用上游提示词，自身提示词输入禁用；“重新生成”仅带入参数，避免重复提示词。
- 后端 `/api/translate-optimize` 已禁止输出比例、横竖版和构图描述，并在返回前过滤对应句段；修改 `backend/main.py` 后必须重启后端，尚待用户验证。
- 本轮仅执行 `git diff --check`，未运行测试或生产构建。

2026-08-13：

- `feat/generation-node-behavior` 的 5 个提交已通过 fast-forward 合并到 `master`（`0fe97a9..661c5ea`）；该分支实现以下功能，并在合并前通过生产构建（`✓ built in ~4s`，主 JS chunk ~623KB）：
  - 生成节点参数浮层与悬浮工具条联动：空节点默认显示，有图片或生成结果后隐藏，工具条按钮可强制打开
  - "重新生成"将选中图片参数带回参数浮层；"用做参考图"将图片加入本地参考缩略图（不创建连线）
  - 多图时尊重已选中索引，选中状态不被渲染流程重置，工具条点击不触发 `clearGenerationResultSelection`
  - 生成成功时只使用当前生成结果作为参考图，不包含上传的原图
  - 复制生成中节点粘贴为 idle 状态
  - 节点标题随图片状态动态显示"生成"或"图片"
  - 修复撤销功能：撤销/重做前立即同步捕获待处理状态，解决快速删除后撤销失败的问题
  - 弹窗遮罩统一使用 `--modal-backdrop` / `--modal-backdrop-blur` CSS 变量，支持亮暗主题（新增 `--Custom-modal-backdrop`）
  - 生成日志弹窗样式统一（面板、描边、阴影、卡片背景全改用 Design Token）；卡片底部时间和提示词固定布局；小标签颜色适配暗色模式；耗时格式化修复小数精度
  - 图片预览右侧参数区：无参数时隐藏对应项；尺寸/比例由实际数据计算；无提示词时隐藏提示词区域；上传图片不显示"再次运行"和"发送到画布"；无耗时时隐藏耗时和分隔符（注意 `data-il="elapsed-separator"` 需用 `this.elements['elapsed-separator']` 访问）；"图生图"改名为"用做参考图"
  - 按协作约定，以上改动均运行了生产构建和 `git diff --check`，未运行测试或浏览器自动化

2026-08-11：

- Figma Theme 新增 `Text/Sub`，引用 `Colors/Slate Alpha/11-2`；已同步 Light/Dark/Theme 源文件并重新生成 CSS/JS Token。
- 文本节点已输入文字改用 `Text/Sub`，空文本节点占位提示仍使用 `Text/Disable`。
- Text/Sub 定向样式检查和 `git diff --check` 通过；完整文本节点样式契约仍被既有占位符位置断言阻断，未运行生产构建。

2026-08-10：

- 创建菜单背景模糊、预览节点生成中占位和刷新后继续生成已实现；刷新续跑改动执行 `git diff --check` 通过，按协作约定未运行测试、构建或浏览器自动化验证。
- 验收刷新续跑前必须重启后端以加载新任务接口；生成期间刷新页面，预期生成节点和预览节点占位保留、耗时连续，完成后自动显示结果。
- 后端图片生成契约测试 25 项通过；`check-generation-protocol.mjs`、Python/JavaScript 语法检查和 `git diff --check` 通过。
- 生成日志已按 Cat Canvas 参考项目完成卡片、失败态与图片内边距重做；最后的失败原因点击复制反馈按协作约定未额外运行测试、构建或浏览器自动化验证。

2026-08-07：

- 用户已手动验证画布撤销/反撤销；后续浏览器自动化覆盖创建、移动、删除、连线、文本原生撤销、redo 分支、双图导入立即撤销和撤销自动保存，期间修复了异步导入时撤销被忽略的问题。
- 本轮新增的生成节点多图占位、失败格数量、文本 LLM 浮层入口与通用设置调整，按当前协作约定尚未运行测试、构建或浏览器刷新验证。

2026-08-06：

- 提示词模板库持久化已实现；按当前协作约定，尚未运行新增契约检查、构建或浏览器刷新验证。

2026-08-05：

- 翻译优化独立平台默认模型的后端契约测试通过。
- 浏览器确认翻译优化前端可加载；未运行生产构建或真实上游请求。

2026-08-04：

- Python 全量测试：22 项全部通过。
- `check-settings-model-selector.mjs` 通过。
- `check-generation-protocol.mjs` 通过。
- JavaScript/Python 语法检查和 `git diff --check` 通过。
- 生产构建通过：`✓ built in 14.35s`。
- 已知非阻塞警告：主 JS chunk 约 `552.61 kB`，超过 Vite 500 kB 提示线。
- 浏览器控制台无 JavaScript 错误。
- 浏览器网络验收：验证地址 0 次设置 PUT、验证协议 0 次、模型排序 0 次、手动保存 1 次、平台排序移动并恢复共 2 次。
- 平台和模型排序验收后均已恢复原顺序。
- 真实平台已验证 APIMart 协议识别；OpenAI 文本成功路径使用本地假上游完成契约测试，未主动产生真实计费文本请求。

## 10. 当前未完成项

- 图像编辑菜单中的局部重绘、裁剪和扩图仍未实现。
- 视频模型被分类但在 UI 中隐藏，视频生成未实现。
- 资产孤儿检测与安全清理未实现。
- 多项目、数据导入导出和目录迁移未实现。
- 主 JS chunk 超过 500 kB；当前只是警告，尚未出现真实性能问题，不提前拆包。

## 11. Git 与工作区

- 当前分支：`master`。
- 不自动 push。
- `frontend/dist/` 是构建产物，不提交。
- 用户已删除或整合的旧计划、旧交接文档不要恢复。

## 12. 下一步建议

1. 手动验收图像标注的工具切换、笔刷快捷键、圆形光标、撤销/恢复、清空、应用与关闭，再按优先级实现局部重绘、裁剪和扩图。
2. 如需真实翻译优化或 OpenAI 文本验收，先由用户确认平台和可能计费，再发起最小请求。
3. 根据真实使用反馈决定是否实现资源清理、多项目或代码拆包，不提前扩展。

# 未提交代码审查报告

**审查时间**：2026-09-15
**审查范围**：工作区未提交改动（含未跟踪新文件）
**审查方式**：全量 diff 逐行核读 + `py_compile` 语法校验 + 全仓调用方交叉检索

---

## 一、审查对象

```
 M backend/main.py                       170 +-  (最大改动，HTTP 客户端复用重构)
 M frontend/canvas.html                    3 +-
 M frontend/src/AgentPanel.js             20 +-
 M frontend/src/PromptTemplateLibrary.js  13 +-
 M frontend/src/SettingsPanel.js           6 +-
 M frontend/src/main.js                   56 +-
?? frontend/src/SpatialIndex.js           59 行（新文件）
共 6 文件修改 + 1 文件新增，125 插入 / 143 删除
```

**改动主线**：三条并行重构
1. 后端由「每次请求新建 `httpx.AsyncClient`」改为「lifespan 内建共享客户端 `app.state.http_client`」；
2. 资源上传接口由「JSON + base64 dataURL」改为「multipart/form-data 文件上传」，前端删掉全部 `FileReader` 封装；
3. 新增 `SpatialIndex` 空间索引类，Agent 任务轮询加指数退避，小地图样式微调。

---

## 二、结论摘要

**当前状态：不可提交。后端无法启动，前端存在功能回归。**

- 🔴 **阻断级 4 项**：`backend/main.py` 有 4 处缩进破损（语法错误，`py_compile` 已复现）；`client` 变量残留导致 NameError；`raw` 变量未赋值导致 UnboundLocalError；`requirements.txt` 缺少 `python-multipart`。
- 🟠 **高优先级 6 项**：共享客户端重构与现有测试夹具不兼容（约 25 处测试用例将全部报错）；超时由 15s 放大到 300s；引入连接池超时新失败模式；关闭期竞态；轮询退避造成长任务 UI 最长 30s 才刷新；`blob:` URL 泄漏且降级路径失效。
- 🟡 **中优先级 10 项**：新增文件为无引用死代码、索引类逻辑缺陷、上传内存校验顺序、死代码与未使用变量、小地图层级可能回归。
- ⚪ **低优先级 3 项**：Content-Type 依赖、静态门禁缺失、边界容错。

**根本原因判断**：`backend/main.py` 的缩进破损形态高度一致 —— 删掉 `async with` 外层但未同步减少其语句块缩进。说明本次 diff **未经任何语法检查即被保存**，属于机械式重构中的批量遗漏，而非设计问题。

---

## 三、🔴 P0 阻断级问题

### P0-1　`backend/main.py` 4 处缩进破损，后端无法启动

**证据**：
```
$ python -m py_compile backend/main.py
Sorry: IndentationError: unexpected indent (backend/main.py, line 914)
```

`py_compile` 在首个错误即终止，逐处核读后确认完整清单如下：

| # | 函数 | 行号 | 破损形态 |
|---|------|------|----------|
| 1 | `submit_apimart_task` | **913→914** | 913 新语句缩进 4 空格，914 `raise_for_upstream` 仍为 8 空格 |
| 2 | `poll_apimart_task` | **946→947** | 946 `response =` 在 `while` 体内缩进 8 空格，947 `raise_for_upstream` 仍为 12 空格（947–969 整段随之错位） |
| 3 | `fetch_platform_models` | **1133** | 1125–1131 `response = await app.state.http_client.get(` 缩进 8 空格，1133 `if response.status_code == 401:` 仍为 12 空格（1133–1178 整段错位） |
| 4 | `detect_platform_protocol` | **1210** | 1209 语句缩进 8 空格，1210 `try:` 仍为 12 空格（1210–1226 整段错位） |

**影响**：`import backend.main` 直接抛 `IndentationError`，服务完全无法启动，测试全部无法收集。

**修复方向**：4 处均将后续错位语句块的缩进统一减少 4 空格，与新增的 `app.state.http_client` 调用对齐。修复后建议立即跑一次 `py_compile` 复验（`py_compile` 只报首个错误，需循环校验直到通过）。

---

### P0-2　`backend/main.py:1221` 残留 `client.get(...)`，必触发 NameError

```python
1209:        task_response = await app.state.http_client.get(f"{api_root}/tasks/healthcheck_probe_do_not_submit", headers=headers)
...
1221:            models_response = await client.get(f"{api_root}/models", headers=headers)
                                  ^^^^^^ 该变量已不存在
```

本次重构删除了全部 `async with httpx.AsyncClient(...) as client:` 语句，但 `detect_platform_protocol` 中第二处请求被遗漏。
**影响**：P0-1 的缩进问题修复后，该函数仍会在探测的第二步抛 `NameError: name 'client' is not defined`，表现为「协议探测接口 500」。
**修复方向**：改为 `await app.state.http_client.get(...)`。

---

### P0-3　`backend/main.py:1017-1025` 参考图分支 `raw` 未赋值，且错误处理被错误缩进

```python
1017:        response = await app.state.http_client.post(edit_url, headers=..., data=data, files=files)
1018:    else:
1019:        response = await app.state.http_client.post(generation_url, headers=headers, json=body)
1020:        raise_for_upstream(response, "OpenAI 图片生成失败")   # ← 被缩进进 else 分支
1021:        try:
1022:            raw = response.json()                              # ← 只在 else 分支赋值
1023:        except ValueError as error:
1024:            raise HTTPException(status_code=502, detail="OpenAI 图片生成返回了无效 JSON") from error
1025:    if isinstance(raw, dict) and any(key in raw for key in ("error", "detail", "message")):
```

原结构中 `raise_for_upstream` 与 `raw = response.json()` 位于 `async with` 块内（8 空格），对 `if`/`else` **两个分支共同生效**。删除 `async with` 后这两行落进了 `else` 分支，产生两个缺陷：

1. **`UnboundLocalError`**：走参考图（`images/edits`）路径时 `raw` 从未赋值，第 1025 行即抛异常 → 接口 500。
2. **错误处理失效**：参考图路径不再执行 `raise_for_upstream`，上游返回 4xx/5xx 时不会被识别为上游错误。

**证据佐证**：`tests/test_image_generation_contract.py:569` 的 `test_openai_reference_image_uses_multipart_edits_endpoint` 正是覆盖该路径，修复缩进后仍会失败。

**修复方向**：将 1020–1024 反缩进 4 空格，恢复为 `if`/`else` 之后的共同后续逻辑。

---

### P0-4　`backend/requirements.txt` 缺少 `python-multipart`

```
fastapi>=0.104.0
uvicorn>=0.24.0
pydantic>=2.5.0
httpx>=0.25.0
Pillow>=10.0.0      ← 无 python-multipart
```

`main.py` 新增 `from fastapi import UploadFile, File, Form`，并在 `save_template_asset`(2023) 与 `save_asset`(2462) 的路由签名中使用了 `File(...)` / `Form(...)`。FastAPI 在**路由注册（模块导入）时**即校验该依赖，缺失时抛出：

```
RuntimeError: Form data requires "python-multipart" to be installed.
```

**影响**：与 P0-1 同级的启动阻断。两个问题相互独立，修完语法错误后仍会卡在这里。
**修复方向**：`requirements.txt` 增加 `python-multipart>=0.0.9`，并确认部署环境实际安装。

---

## 四、🟠 P1 高优先级问题

### P1-1　共享 HTTP 客户端与现有测试夹具不兼容，约 25 处测试将全部报错

`tests/test_image_generation_contract.py` 中所有用法均为：

```python
client = TestClient(backend.app)          # 行 192/488/529/552/574/640
response = TestClient(backend.app).post(...)  # 另约 18 处
```

**均未使用 `with` 上下文管理器**。Starlette 仅在 `TestClient.__enter__` 中触发 lifespan，因此 `lifespan()` 不会执行 → `app.state.http_client` 从未被创建 → 任何走到 `app.state.http_client` 的请求都抛：

```
AttributeError: 'State' object has no attribute 'http_client'
```

受影响范围：`/api/generate/image`、`/api/generate/text`、`/api/image-to-text`、`/api/translate-optimize`、`/api/settings/platforms/*/detect-protocol`、`*/test-connection`、`*/fetch-models` —— 即该文件绝大部分用例。

**性质说明**：这不仅是测试改造问题，它暴露了**共享客户端对生命周期有强隐式依赖**：任何未启用 lifespan 的 ASGI 调用方（测试夹具、脚本直调、部分 ASGI 挂载场景）都会失败。原实现「每次请求自建 client」没有这个约束。

**修复方向（择一，建议后者）**：
- 短期：测试改为 `with TestClient(backend.app) as client:`；但需确认其余 3 个测试文件是否有同类用法。
- 推荐：不在 `app.state` 上挂载，改为模块级惰性单例（首次使用时创建），或通过 FastAPI `Depends` 注入，使调用方不依赖 lifespan 是否执行。

---

### P1-2　探测类接口超时由 15 秒放大到 300 秒

| 接口 | 原超时 | 现超时 |
|------|--------|--------|
| `fetch_platform_models` | `httpx.AsyncClient(timeout=15.0)` | 共享 client `read=300.0` |
| `detect_platform_protocol` | `httpx.AsyncClient(timeout=15.0)` | 共享 client `read=300.0` |
| `test_platform_connection` | `httpx.AsyncClient(timeout=15.0)` | 共享 client `read=300.0` |

这三个接口是设置页的「拉取模型 / 验证协议 / 测试连接」按钮，原本设计为**快速失败**（15s 内给出「连接超时」提示）。改用共享客户端后统一继承 `read=300s`。

**影响**：上游地址不可达但未立即拒绝（如黑洞路由、企业防火墙丢包，TCP 已建连但无响应）时，用户点击按钮后界面将无反馈地等待最多 **300 秒**（前端 `SettingsPanel.apiVerifyResult` 也不会在此期间更新）。
**修复方向**：共享 client 使用较短默认超时，长耗时接口按请求覆盖 `timeout=` 参数（httpx 支持 per-request timeout）。

---

### P1-3　连接池上限引入新的失败模式（`httpx.PoolTimeout`）

```python
limits=httpx.Limits(max_connections=100, max_keepalive_connections=20)
timeout=httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0)
```

原实现每个请求独立创建 client，**不存在连接池竞争**；现在全局共享 100 连接上限。而本项目的在途请求生命周期极长：生图轮询 `GENERATION_TIMEOUT = 1800` 秒、文本/视觉 `read=300` 秒。

**影响**：并发在途请求超过 100 时，第 101 个请求会在池中排队 20 秒（`pool` 超时）后抛 `httpx.PoolTimeout`，被现有 `except` 兜底为 502/500。这是重构前不存在的失败模式，属于**容量上限从「无限」变为「100」**的隐性降级。
**修复方向**：结合真实并发量上调 `max_connections`；或将轮询类任务与实时交互请求分离到不同的客户端实例，避免长任务饿死交互请求。

---

### P1-4　关闭期竞态：`agent_chat_tasks` 未回收即关闭客户端

`backend/main.py:280-291`：

```python
finally:
    persist_task.cancel()
    gc_task.cancel()
    running = [task for task in generation_tasks.values() if task and not task.done()]
    for task in running:
        task.cancel()
    await asyncio.gather(persist_task, gc_task, *running, return_exceptions=True)
    await flush_dirty_projects()
    await _app.state.http_client.aclose()      # ← 此后 client 不可再用
```

`generation_tasks` 被正确 cancel 并等待，但**并行的 `agent_chat_tasks`（第 298 行定义）未被收集**。若此时有在途 agent 对话任务，其 `client.post(...)` 会命中：

```
RuntimeError: Cannot send a request, as the client has been closed.
```

**影响**：仅在「关闭服务时有 agent 任务在跑」时触发，概率不高但结果明确（任务异常终止、错误信息方向误导）。原实现自建 client 不受此影响。
**修复方向**：将 `agent_chat_tasks` 一并纳入 cancel/gather 清单，再执行 `aclose()`。

---

### P1-5　Agent 轮询退避使长任务 UI 最长 30 秒才刷新一次；旧常量变成死代码

```javascript
const AGENT_JOB_POLL_MS = 800;          // AgentPanel.js:5 —— 改动后已无任何引用
const POLL_BACKOFF_INITIAL = 1000;      // 新增
const POLL_BACKOFF_MAX = 30000;         // 新增
```

`pollAgentJob` 内 `backoff` 每轮翻倍（1s→2s→4s→8s→16s→30s 封顶），且**任务进行中不回退、收到进度也不重置**。轮询时刻变为 t=0, 1, 3, 7, 15, 31, 61, 91… 秒。

**影响**：
- 800ms 固定轮询改为退避后，一个 90 秒的 agent 任务在最后阶段**每 30 秒才更新一次界面**，中间过程（节点逐步创建、操作日志滚动）对用户近乎静止。若产品定位是「实时看到 agent 在画布上操作」，这是明显的体验回归。
- `AGENT_JOB_POLL_MS` 成为未使用常量，会被 ESLint `no-unused-vars` 报错。

**待确认**：退避是否为**有意优化**（降低服务端 `/api/agent/chat/jobs/{id}` 压力）？若是，建议改为「仅在连续失败/无进展时退避，收到新进度即重置为初始值」，兼顾负载与响应性。**该决策需产品确认后再改，不建议直接回滚。**
**修复方向**：确认策略后，同步删除 `AGENT_JOB_POLL_MS`。

---

### P1-6　`blob:` URL 泄漏，且降级路径产生后端不可访问的引用

前端删除了 `FileReader` 封装，降级分支改用 `URL.createObjectURL(file)`：

```javascript
// AgentPanel.js:921-923
const url = (await this.state.persistAsset?.(file, "input", file.name)) || URL.createObjectURL(file);

// PromptTemplateLibrary.js:296
const source = URL.createObjectURL(file);
```

全仓检索确认：**这两个文件内没有任何 `URL.revokeObjectURL` 调用**（对比 `ImageAnnotationEditor.js:284/299/323`、`NodeManager.js:1093`、`ImageLightbox.js:611` 均有正确回收）。两个缺陷：

1. **内存泄漏**：每次选择图片都会把整个文件内容钉在内存中，直到页面销毁。批量上传 16 张图（`addLocalImages` 上限 16 × 50MB）最坏可累积数百 MB 且永不复用。
   - `PromptTemplateLibrary.js:296` 的 `source` 更严重：它在**成功路径上也不回收**（decode 完成后即为无用对象）。
2. **降级路径功能失效**：原降级值 `dataUrl` 是自包含的，可直接上传给上游模型 API；`blob:` URL 只在当前页面上下文中有效，后端无法访问。
   - `AgentPanel.js:923`：`persistAsset` 失败时，`blob:` URL 被写入 `draftAttachments[].imageUrls` 并随后发送给后端 → 后端拿不到图，用户看到的是「上传失败的图被静默接受」。
   - `PromptTemplateLibrary.js:303/308`：若 `onPersistImage` 未注入（构造函数默认 `null`），`blob:` URL 直接写入 `ui.templateDraft.image` 并被持久化为模板图片 → **页面刷新后图片全部失效**。当前 `main.js:947` 已注入该回调，故正常路径不受影响，但默认值 `null` 的兜底逻辑已不安全。

**修复方向**：降级分支改回 `dataUrl`（保留一个最小 `blobToDataUrl` 工具函数），或在 decode 完成后与赋值完成后分别 `revokeObjectURL`，并禁止 `blob:` URL 进入持久化数据。

---

## 五、🟡 P2 中优先级问题

### P2-1　`frontend/src/SpatialIndex.js` 为无引用死代码

全仓（排除 `node_modules`/`dist`）检索 `SpatialIndex`，仅命中其自身定义（`SpatialIndex.js:1`），**无任何 import**。

值得注意的是：本项目的 `reviews/修复计划.md` 阶段零已记录「P0-3 死代码删除 —— `Canvas.js` / `QuadTree.js` / `ViewportCulling.js` 已删」。本次又新增一个功能定位高度重合的空间索引类且未接入任何调用点，存在**误提交或未完成工作被夹带**的可能。

**修复方向**：确认是否应随本次提交进入版本库。若为未来工作，建议移出版本控制或补齐调用方后再提交。

---

### P2-2　`SpatialIndex.insert()` 对同一 `id` 重复插入时不清理旧格子

```javascript
insert(id, rect) {
  for (const key of this._cells(rect)) { ... bucket.add(id); }
  this.rects.set(id, { ...rect });     // ← 覆盖了旧 rect
}
remove(id, rect = this.rects.get(id)) {
  ...
  this.rects.delete(id);
}
```

`insert` 覆盖 `rects` 中记录的旧矩形，导致**旧格子中残留的 `id` 永远无法被清除**（`remove` 只按当前记录的矩形清理）。

**影响**：调用方若以「重复 `insert` 移动对象」而非 `update` 的方式使用（这是空间索引最常见的使用模式），索引会积累幽灵条目，`query` 结果出现已移出区域的 id，且内存只增不减。
**修复方向**：`insert` 内先调用 `this.remove(id)`，或在文档中强制要求移动必须走 `update`。

---

### P2-3　`SpatialIndex.query()` 只做格子粗筛，不按矩形精筛，命名有歧义

```javascript
query(rect) {
  const candidates = new Set();
  for (const key of this._cells(rect)) { ... candidates.add(id); }
  return candidates;
}
```

返回的是「与查询矩形**所覆盖格子**有交集」的所有 id，**未做矩形相交判定**，因此包含大量假阳性。方法名 `query` 与返回类型 `Set<id>` 容易让调用者误认为结果是精确命中。

**修复方向**：重命名为 `queryCandidates`，或在文档注释中明确「调用方需自行精筛」，或直接在此处用 `rects` 做一次相交过滤。

---

### P2-4　`SpatialIndex._cells()` 对非正尺寸矩形返回空数组

```javascript
const x2 = Math.floor((rect.x + rect.w) / this.cellSize);
for (let cy = y1; cy <= y2; cy++) ...
```

当 `w <= 0` 或 `h <= 0` 时 `x2 < x1`，循环体不执行 → 该 `id` **完全不会进入索引**，之后 `query` 永远查不到它，且 `insert` 仍会写入 `rects`，形成「已登记但不可检索」的不一致状态。
**修复方向**：对非正尺寸做 `Math.max(0, w)` 归一化或显式拒绝。

---

### P2-5　上传大小校验在读入全部内容之后，内存峰值无上限保护

```python
content = await file.read()                                  # 2026 / 2469
if not content or len(content) > MAX_ASSET_BYTES:            # 2027 / 2470
    raise HTTPException(status_code=400, detail="图片为空或超过 50MB")
```

先全量读入内存再判上限。虽然 `409` 请求体的全局限制与 Starlette 的 multipart 落盘（默认超过 1MB 转存磁盘）能提供部分缓冲，但 `await file.read()` 会把内容重新聚合为单个 `bytes` 对象。

**影响**：并发上传 N 个接近上限的文件时，单进程内存峰值约为 N × 文件大小，缺乏硬约束。相比原 base64 方案（还额外有 33% 编码膨胀）虽有改善，但「先读后判」使 50MB 上限在内存维度并未真正生效。
**修复方向**：改为分块读取并累计长度，超限即中断；或先读 `Content-Length` 做前置拒绝。

---

### P2-6　仅信任客户端声明的 `Content-Type`，无文件魔数校验

```python
if file.content_type not in IMAGE_MIME_EXTENSIONS:      # 2024 / 2467
    raise HTTPException(status_code=400, detail="不支持的图片格式")
```

`file.content_type` 完全由客户端 multipart 头决定，可任意伪造。当前写入磁盘的文件未做任何真实格式校验。

**评估**：与改动前（客户端在 dataURL 中自报 MIME）相比**未引入新漏洞**，风险等级不变。但既然本次已在重构该接口，且项目已依赖 `Pillow`，属于低成本可一并加固的点。
**修复方向**：`PIL.Image.open(BytesIO(content)).verify()` 校验后再落盘；同时统一扩展名取自已验证的真实格式，而非客户端声明值。

---

### P2-7　`AssetSaveRequest` 成为死代码（3 处）

| 位置 | 内容 |
|------|------|
| `backend/models/schemas.py:101` | `class AssetSaveRequest(BaseModel)` 定义 |
| `backend/models/__init__.py:12, 29` | 导入与 `__all__` 导出 |
| `backend/main.py:35` | 导入但已无任何使用点 |

两个接口改为 multipart 后，该模型不再被任何路由签名引用。
**修复方向**：删除定义、导出与导入三处。

---

### P2-8　残留未使用的 `timeout` 变量（3 处）

| 行号 | 内容 |
|------|------|
| `backend/main.py:912` | `timeout = httpx.Timeout(...)`（`submit_apimart_task`，已改用共享 client） |
| `backend/main.py:940` | 同上（`poll_apimart_task`） |
| `backend/main.py:1057` | 同上（`download_image_to_output`） |

属于重构残留，静态检查可自动发现。
**修复方向**：删除这 3 行赋值。

---

### P2-9　`canvas.html` 去掉 `#minimap-viewport` 的 `z-index`，节点将覆盖视口框

```css
/* 改动前 */
#minimap-viewport { position: absolute; z-index: 1; ... }
/* 改动后 */
#minimap-viewport { position: absolute; ... }          /* z-index 被移除 */
.minimap-node     { position: absolute; }              /* z-index: auto */
```

DOM 结构（`canvas.html:2853-2855`）：`#minimap-content` 内**预置** `#minimap-viewport`，而 `.minimap-node` 由 `renderMinimap()` 在 `main.js:1557` 通过 `content.appendChild(el)` **动态追加到其后**。

元素均为 `position: absolute` 且 `z-index: auto` 时，绘制顺序按 DOM 顺序 → 改动后**节点将绘制在视口框之上**，视口矩形的边框与半透明填充会被节点遮住。

**判断**：本次同时把 `.minimap-node` 的背景由 `Neutral-Alpha-11` 调浅为 `Neutral-Alpha-9`，与「让视口更明显」的意图一致 —— 但移除 `z-index` 的实际效果与之相反，**很可能是一次无意改动**。
若目的是避免视口遮挡节点，`.minimap-node` 上方的遮罩问题应由 `pointer-events: none`（已存在，第 251 行）解决，无需调整层级。

**修复方向**：确认设计意图。若视口框应可见，恢复 `z-index: 1`；若确实希望节点在最上层，则需接受视口边框被遮挡并说明原因。

---

### P2-10　`main.js:1517` 多出一行无意义空行

```javascript
 state.requestMinimapRender = scheduleMinimapRender;
+
 let minimapNodeCache = new Map();
```

纯噪声 diff，建议还原以保持提交历史干净。

---

## 六、⚪ P3 低优先级 / 加固建议

### P3-1　`file.content_type` 在若干部署环境下会退化为 `text/plain` 导致误拒

链路：`persistImageUrl`（`main.js:604-606`）先 `fetch` 本地 `/api/...` 资源，取 `response.blob().type` 作为上传时的 Content-Type；后端 `get_asset`（`main.py:2491`）使用 `FileResponse(target)`，其媒体类型依赖 `mimetypes` 按扩展名推断。

本机 `mimetypes` 未登记的扩展（如部分 Windows 环境下的 `.avif`）会使 Starlette 回落到 `text/plain`，该 blob 再次上传时被判为「不支持的图片格式」。
**建议**：`FileResponse` 显式传入 `media_type=IMAGE_MIME_EXTENSIONS[...]`，或在服务端按扩展名固定映射。

### P3-2　缺少静态门禁，本次问题本可被自动拦截

本次 4 处 `IndentationError`、1 处未定义变量、1 个未使用常量、2 处未回收的 `objectURL`，全部可由基础工具在提交前发现。
**建议**：引入 pre-commit / CI 门禁：
- Python：`python -m py_compile backend/main.py`（或 `ruff check` / `flake8`，可同时覆盖 F821 未定义名、F841 未使用变量）
- 前端：ESLint（`no-unused-vars` 可捕获 `AGENT_JOB_POLL_MS`）

### P3-3　`save_template_asset` 与 `save_asset` 的写盘方式不一致（既有问题）

`save_asset`（`main.py:2478-2480`）使用 `临时文件 + replace` 保证原子性，`save_template_asset`（`main.py:2034`）直接 `write_bytes`。本次改动已同时触及这两个函数，建议顺带统一为原子写入。注：该差异在改动前即存在，非本次引入。

---

## 七、建议修复顺序

修复存在依赖关系，建议按以下顺序推进：

**第一批 —— 恢复可启动（必须先做）**
1. P0-1 修正 4 处缩进，循环 `py_compile` 直到通过
2. P0-2 替换残留的 `client.get`
3. P0-3 恢复 `request_openai_image` 的 `if`/`else` 共同后续逻辑
4. P0-4 补齐 `python-multipart` 依赖

**第二批 —— 恢复可测（P0 修完后立即验证）**
5. P1-1 决定共享客户端的注入方式（建议改为不依赖 lifespan 的惰性单例），同步调整 `TestClient` 用法
6. 跑一次 `test_image_generation_contract.py`，确认 P0-3 涉及的参考图路径与 P1-1 影响面

**第三批 —— 行为回归确认**
7. P1-2 探测接口超时恢复为短超时（per-request 覆盖）
8. P1-4 关闭流程补收 `agent_chat_tasks`
9. P2-9 小地图层级、P1-5 轮询退避 —— **这两项需先确认产品意图再改**
10. P1-6 `blob:` URL 泄漏与降级路径

**第四批 —— 清理与加固**
11. P2-1 决定 `SpatialIndex.js` 去留；P2-7 删除 `AssetSaveRequest`；P2-8 删除未使用变量；P2-10 还原空行
12. P2-5 / P2-6 / P3-1 上传接口加固
13. P3-2 建立静态门禁，避免同类问题复发

---

## 八、需产品/设计确认的开放问题

| 编号 | 问题 | 影响面 |
|------|------|--------|
| Q1 | Agent 任务轮询退避（1s→30s）是否为有意的服务端减压措施？ | 若否，需回退为固定短间隔；若是，建议改为「无进展时才退避」 |
| Q2 | 小地图视口框是否应绘制在节点之上？ | 决定 `#minimap-viewport` 的 `z-index` 去留 |
| Q3 | `SpatialIndex.js` 是否应随本次提交进入版本库？ | 若为未完成工作，建议移出本次提交 |
| Q4 | 共享 HTTP 客户端的并发上限 100 是否匹配实际并发预期？ | 决定 `max_connections` 取值及是否拆分长短任务客户端 |

---

*本报告仅记录问题与修复方向，未对任何代码做修改。*

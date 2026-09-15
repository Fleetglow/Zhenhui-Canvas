# 未提交代码审查

- 范围：工作区未提交 diff（`review/code-audit`，相对 `HEAD`）
- 变更：`backend/main.py`、`frontend/canvas.html`、`frontend/src/AgentPanel.js`、`frontend/src/PromptTemplateLibrary.js`、`frontend/src/SettingsPanel.js`、`frontend/src/main.js`；未跟踪 `frontend/src/SpatialIndex.js`
- 意图：共享 `httpx.AsyncClient`、资源上传改 multipart、Agent 轮询退避、小地图样式、协议验证空平台提示
- 结论：**CHANGES_REQUIRED**。后端当前无法 import，不能合并。

`python -m py_compile backend/main.py` → `IndentationError: unexpected indent (backend/main.py, line 914)`

未跑测试套件。下列契约脚本按源码对照会失败。

---

## P0 必须先修

### 1. 拆除 `async with httpx.AsyncClient` 后缩进没对齐，模块无法加载

**场景**：启动后端、任何 `from backend import main`、全部 `TestClient` 测试。

拆共享客户端时删了 `async with`，内层语句仍多一级缩进。Python 不允许普通语句后面再挂 suite。

| 位置 | 现状 |
|---|---|
| `backend/main.py:913-915` `submit_apimart_task` | `post(...)` 后 `raise_for_upstream` / `raw = response.json()` 多缩进 |
| `backend/main.py:946-948` `poll_apimart_task` | `get(...)` 后同样多缩进 |
| `backend/main.py:1132-1178` `fetch_platform_models` | `get(...)` 后整个 status/解析块多缩进 |
| `backend/main.py:1209-1226` `detect_platform_protocol` | `get(...)` 后整个探测块多缩进 |

**最小修复**：这些块全部对齐到 `response = await app.state.http_client...` 同级。改完再 `py_compile`。

---

### 2. `detect_platform_protocol` 仍调用已删除的 `client`

**位置**：`backend/main.py:1221`

```python
models_response = await client.get(f"{api_root}/models", headers=headers)
```

**场景**：协议探测走 OpenAI 回退（`tests/test_image_generation_contract.py` 的 `test_protocol_detection_falls_back_to_openai_models_endpoint`）。缩进修好后这里 `NameError`。

**修复**：改成 `await app.state.http_client.get(...)`。

---

### 3. `request_openai_image` 参考图分支不解析响应

**位置**：`backend/main.py:1017-1025`

`raise_for_upstream` + `raw = response.json()` 只挂在 `else`（无参考图）里。有参考图时 `post(edit_url)` 后直接用 `raw` → `NameError`。图生图/编辑接口直接炸。

**修复**：两个分支都赋值 `response` 后，把校验/解析收到 `if/else` 外面：

```python
response = await app.state.http_client.post(...)  # edit 或 generations
raise_for_upstream(response, "OpenAI 图片生成失败")
raw = response.json()
```

---

### 4. Agent 附件 persist 失败改成 `blob:` URL，后端用不了

**位置**：`frontend/src/AgentPanel.js:921-924`

旧：`(await persistAsset(dataUrl, ...)) || dataUrl`  
新：`(await persistAsset(file, ...)) || URL.createObjectURL(file)`

**场景**：`/api/assets` 失败或 `persistAsset` 返回 `null`。附件仍显示，发给 Agent 的是 `blob:...`。后端不能拉 blob URL，对话/识图静默坏。对象 URL 也不 revoke。

**修复**：persist 失败就报错，不要 fallback。需要本地预览可以另外存 `previewUrl`，发送仍用已落盘 URL。

---

## P1 行为回归 / 契约

### 5. 上传只信 `Content-Type`，空 type 或 `image/jpg` 会 400

**位置**：
- `backend/main.py:2024-2029` `save_template_asset`
- `backend/main.py:2467-2473` `save_asset`
- `frontend/src/main.js:555-576` `persistAsset`
- `frontend/src/main.js:580-597` `persistTemplateImage`

后端：`file.content_type not in IMAGE_MIME_EXTENSIONS`。字典只有 `image/png|jpeg|webp|gif|avif|bmp`。

浏览器 `FormData.append('file', blob, name)` 的 part Content-Type = `blob.type`。空字符串、`application/octet-stream`、`image/jpg` 全部 400。

`NodeManager.prepareGenerationImageFile` 仍传 dataURL，`fetch(dataUrl).blob()` 一般有正确 type，这条还行。剪贴板/无 type 的 `File`、远程图 `Content-Type: application/octet-stream` 会挂。`persistImageUrl` 失败虽能退回原 URL，模板/输入图会丢。

**修复**（选一）：
- 前端：`blob.type` 空时按扩展名补 MIME 再 append
- 后端：`content_type` 不在表里时看魔数（`\x89PNG` / `\xff\xd8\xff` / `RIFF....WEBP`），不要只信客户端 header

不要按用户 `name` 当 MIME，可伪造。

---

### 6. 模板图 `blob:` 未 revoke；无 persist 时会写进状态

**位置**：`frontend/src/PromptTemplateLibrary.js:295-307`

`URL.createObjectURL(file)` 只给 `decodeImage`。成功/失败都不 `revokeObjectURL`。`onPersistImage` 缺失时把 blob URL 写进 `templateDraft.image`，存盘后刷新失效。

**修复**：`finally` 里 revoke。无 persist 回调不要用 blob URL 当正式 image。

---

### 7. `frontend/scripts/check-prompt-template-ui.mjs` 没跟上

对照会挂：

| 断言 | 现状 |
|---|---|
| `onPersistImage(source, 'input'` | 已改 `onPersistImage(file, 'input'` |
| `onPersistImage:\s*persistAsset` | `main.js` 已改 `persistTemplateImage` |
| stub `readFileAsDataUrl` | 方法已删。测试传 `{ type: 'image/png' }` 普通对象，`URL.createObjectURL` 会抛，走「图片读取失败」 |

改实现同时改脚本，或脚本改成 stub `onPersistImage` + 真 `File`/`Blob`。

---

### 8. 健康检查超时从 15s 变成 300s

**位置**：`backend/main.py:272-275` 共享客户端 `read=300`；`fetch_platform_models` / `detect_platform_protocol` / `test_platform_connection` 以前 `timeout=15.0`。

**场景**：上游挂起，设置页「拉取模型 / 验证协议 / 测连通」最多卡 5 分钟。

**修复**：这几个请求显式 `timeout=15`：`await app.state.http_client.get(url, headers=..., timeout=15.0)`。

---

### 9. Agent 轮询退避过猛

**位置**：`frontend/src/AgentPanel.js:5-6, 1156-1200`

`1000 → 2000 → 4000 → ... → 30000`。第一次 poll 立刻打，之后指数涨。10–20s 完成的任务可能多等一轮 16–30s。`AGENT_JOB_POLL_MS = 800` 已无引用。

**修复**：上限 3–5s，或仅连续 pending 才退避。删掉未使用常量。

---

### 10. `python-multipart` 未写入依赖

**位置**：`backend/requirements.txt`（现无此项）

`File()` / `Form()` 运行时需要 `python-multipart`。本机有 0.0.32，干净安装 `pip install -r backend/requirements.txt` 后打 `/api/assets` 会 `RuntimeError: Form data requires "python-multipart"`。

**修复**：依赖里加上 `python-multipart`。

---

## P2 视觉 / 死代码 / 重复

### 11. 小地图视口被节点盖住

**位置**：`frontend/canvas.html:247` 删了 `#minimap-viewport { z-index: 1 }`

`#minimap-viewport` 在 HTML 里是 `#minimap-content` 第一个子节点。`renderMinimap`（`frontend/src/main.js:1557`）`appendChild` 节点，节点叠在视口上。视口 `pointer-events: none`，只是看不见框。

背景色改成 `--Colors-Neutral-Neutral-Alpha-9` 像有意的。`z-index` 不要删，或渲染完把 viewport `appendChild` 到最后。

---

### 12. `SpatialIndex.js` 未接入

**位置**：未跟踪 `frontend/src/SpatialIndex.js`

全仓无 import。网格索引本身没问题，提交它只是死代码。要做空间索引就接到查询热路径；否则别提交。

---

### 13. 共享客户端改造残留

| 位置 | 问题 | 处理 |
|---|---|---|
| `backend/main.py:912, 940, 1057` | `timeout = httpx.Timeout(...)` 未使用 | 删 |
| `backend/main.py:35` + `backend/models/schemas.py:101-106` | `AssetSaveRequest` 无引用 | 删 import；确认无其它调用后删 schema |
| `frontend/src/main.js:555-597` | `persistAsset` / `persistTemplateImage` 几乎复制 | 抽一个 `postAsset(url, blob, fields)` |
| `frontend/src/main.js:554, 579` | 注释只复述函数名 | 删 |

---

## 不修

- `frontend/src/SettingsPanel.js:678-682`：平台中途消失不再静默 return，有错误文案。对。
- 共享 `httpx.AsyncClient` + lifespan `aclose`：方向对，先修缩进/`client`/`raw`。
- 资源上传改 multipart、去掉 dataURL 请求体：方向对，先补 MIME 与依赖。
- `NodeManager` 继续传 dataURL：`persistAsset` 仍收 string，兼容。
- CORS 仍本机 origin；`RequestSizeLimitMiddleware` 100MB 仍在。上传不再走 JSON+base64，体变小，这是收益。

---

## 建议修复顺序

1. 对齐 `backend/main.py` 四处缩进，`client` → `app.state.http_client`，`request_openai_image` 两分支统一解析。`py_compile` 必须过。
2. 健康检查 `timeout=15`。
3. 上传 MIME 兜底；`requirements.txt` 加 `python-multipart`。
4. Agent 失败不要 `blob:`；模板图 revoke。
5. 改 `check-prompt-template-ui.mjs`。
6. 恢复 minimap `z-index`（或保证 viewport 在最上层）。
7. 删未使用 timeout / `AssetSaveRequest` / `AGENT_JOB_POLL_MS`；`SpatialIndex.js` 不提交或真正接入。

---

## 验证缺口

本次未跑：

- `python -m unittest`（`tests/test_image_generation_contract.py` 等）
- `node frontend/scripts/check-prompt-template-ui.mjs`
- 手动：图生图、模板图上传、Agent 附图、设置页拉模型/验协议、小地图视口框

缩进未修前跑后端测试无意义，import 即失败。
)

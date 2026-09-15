# 代码审查报告 — `review/code-audit` 分支未提交改动

**审查范围**：`backend/main.py`、`frontend/canvas.html`、`frontend/src/AgentPanel.js`、`frontend/src/PromptTemplateLibrary.js`、`frontend/src/SettingsPanel.js`、`frontend/src/main.js`，以及新文件 `frontend/src/SpatialIndex.js`

**改动主题**：后端把每处 `async with httpx.AsyncClient(...)` 临时客户端改为复用 `app.state.http_client`；图片上传从 JSON+base64 DataURL 改为 multipart；前端 `persistAsset` 接受 Blob/DataURL；Agent 轮询加指数退避；minimap 视觉微调。

---

## 阻断性问题（P0 — 必须修复，否则后端无法启动）

### 1. `submit_apimart_task` 缩进错误，IndentationError
[backend/main.py:912-915](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L912-L915)

```python
    timeout = httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0)
    response = await app.state.http_client.post(submit_url, headers=headers, json=body)
        raise_for_upstream(response, "图片生成任务提交失败")
        raw = response.json()
```

`response = await ...` 在 4 空格（函数体），但 `raise_for_upstream(...)` 与 `raw = response.json()` 仍是原 `async with` 块下的 8 空格。Python 加载 `main.py` 时直接 `IndentationError`，后端起不来。

**修复**：把 914、915 两行从 8 空格改成 4 空格。

### 2. `poll_apimart_task` 同样缩进错误
[backend/main.py:945-948](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L945-L948)

```python
    while time.monotonic() < deadline:
        response = await app.state.http_client.get(task_url, headers=headers)
            raise_for_upstream(response, "图片生成任务轮询失败")
            raw = response.json()
```

`while` 体是 8 空格，但 `raise_for_upstream` / `raw = ...` 是 12 空格，`IndentationError`。

**修复**：把 947、948（以及紧随其后的整段处理代码）改成 8 空格。

### 3. `fetch_platform_models` 缩进错误
[backend/main.py:1124-1142](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L1124-L1142)

```python
    try:
        response = await app.state.http_client.get(
            models_url,
            headers={...}
        )
            
            if response.status_code == 401:
                raise HTTPException(status_code=401, detail="API Key 无效或已过期")
            ...
```

`response = await app.state.http_client.get(...)` 在 8 空格（try 体），但后续 `if response.status_code == 401:` 等仍是原 `async with` 块下的 12 空格，`IndentationError`。

**修复**：把 1133 起的整段判断与 `raise` 全部从 12 空格改成 8 空格。

### 4. `detect_platform_protocol` 缩进错误 + 残留对旧 `client` 变量的引用
[backend/main.py:1208-1226](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L1208-L1226)

```python
    try:
        task_response = await app.state.http_client.get(f"{api_root}/tasks/healthcheck_probe_do_not_submit", headers=headers)
            try:
                task_body = task_response.json()
            ...
            models_response = await client.get(f"{api_root}/models", headers=headers)  # ← NameError: client 未定义
```

两个问题：
1. `task_response = ...` 在 8 空格，但后续 `try:` / `if` 全是 12 空格 → `IndentationError`。
2. 行 1221 还在用 `await client.get(...)`，但 `client` 这个变量已经被改造删除。即便修了缩进，运行到这条分支也会 `NameError`。

**修复**：整段从 12 空格改成 8 空格；`client.get` → `app.state.http_client.get`。

---

## 高优先级（P1）

### 5. `lifespan` 启动早期失败会泄漏 `http_client`
[backend/main.py:269-291](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L269-L291)

`http_client` 在 [main.py:272](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L272) 创建后，紧接着调用 `restore_generation_jobs()` / `restore_agent_chat_jobs()`、再 `create_task(_job_gc_loop)` 等。若其中任一步抛异常，控制流不会进入 `try/finally`，`http_client.aclose()` 永不执行，连接池与 keepalive 全部泄漏，进程退出前都占着 100 条连接。

此外即便进入 `finally`，`persist_task` / `gc_task` 在异常路径上可能还没绑定，`persist_task.cancel()` 会抛 `UnboundLocalError`，同样会跳过 `aclose()`。

**修复**：
- 把 `http_client` 创建移到 `try`，`finally` 用 `getattr(_app.state, 'http_client', None)` 取并 `aclose()`。
- 或把 `persist_task` / `gc_task` 预初始化为 `None`，`finally` 里先判 `is not None`。

### 6. 前端 `URL.createObjectURL(file)` 无配对 `revokeObjectURL`，Blob 长期驻留
- [frontend/src/AgentPanel.js:921-923](file:///d:/AI/ZhenHui%20Canvas/frontend/src/AgentPanel.js#L921-L923)
- [frontend/src/PromptTemplateLibrary.js:296-307](file:///d:/AI/ZhenHui%20Canvas/frontend/src/PromptTemplateLibrary.js#L296-L307)

AgentPanel 在 `persistAsset` 返回 null/抛错时回退 `URL.createObjectURL(file)`，Push 进 `draftAttachments.imageUrls`；PromptTemplateLibrary 用 `URL.createObjectURL(file)` 做临时 `source` 给 `decodeImage` 与 `onPersistImage`。两条路径都没有任何地方调用 `URL.revokeObjectURL`。

用户连续上传或反复丢弃图片，对象 URL 会一直占着 Blob 内存直到页面卸载。模板图片成功 persist 后，临时 `source` URL 同样泄漏。

**修复**：
- AgentPanel：给上传附件存一个 `objectUrl` 字段，在 `removeAttachment` / 节点提交后 / `renderAttachments` 重建时 `revokeObjectURL`。
- PromptTemplateLibrary：在 `try` 末尾或 `finally` 里 `URL.revokeObjectURL(source)`；persist 成功后 `source` 已不需要。

### 7. `NodeManager` 多处仍传 DataURL 给改造后的 `persistAsset`，base64 往返浪费
[frontend/src/NodeManager.js:654, 707, 793, 876, 2265, 2271](file:///d:/AI/ZhenHui%20Canvas/frontend/src/NodeManager.js#L654)

`persistAsset` 现在内部用 `fetch(dataUrl).blob()` 把 DataURL 转回 Blob 再走 multipart。NodeManager 仍用 `FileReader.readAsDataURL` 生成 DataURL 后传进去，相比改造前多了一次 base64 解码 + 一次 fetch，内存峰值更高。

不算 bug（功能 OK），但既然改造成 multipart 是为了省 base64 开销，NodeManager 这几处应同步改成直接传 `Blob`/`File`，否则只在 AgentPanel/PromptTemplateLibrary 受益。

**修复**：把 NodeManager 中 `applyImageCrop` / `applyImageExpand` / `applyImageRedraw` / `prepareGenerationImageFile` 等改成直接传 Blob；`readImageFile` 视情况删除。

---

## 中优先级（P2）

### 8. `SpatialIndex.js` 已加入但全仓库无任何 import
[frontend/src/SpatialIndex.js](file:///d:/AI/ZhenHui%20Canvas/frontend/src/SpatialIndex.js)

全仓库 `grep SpatialIndex` 只命中这个文件本身。属于未接线的新代码。要么接入命中检测/拾取，要么删除避免文件膨胀；至少在某处 `import` 它或加 TODO 说明用途。

### 9. Agent 轮询退避在 POST 重试成功后未重置
[frontend/src/AgentPanel.js:1157-1199](file:///d:/AI/ZhenHui%20Canvas/frontend/src/AgentPanel.js#L1157-L1199)

```js
let backoff = POLL_BACKOFF_INITIAL;  // 1000
while (...) {
  // fetch...
  if (!createJob && response.status === 404) {
    createJob = true;
    continue;            // ← 跳过 await + 跳过 backoff 增长，OK
  }
  ...
  await new Promise(... setTimeout(..., backoff));
  backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
}
```

问题：当已经退避到 30s 后，若任务被后端清掉触发 404 → POST 重建 → 重建成功，下一轮 GET 仍用 30s，而不是从 1s 起步。会让用户在 Agent 任务重建后还要等 30s 才看到下一次轮询。

**修复**：在 `createJob = true; continue;` 之前重置 `backoff = POLL_BACKOFF_INITIAL`，或在 POST 成功后的下一轮 GET 前重置。

### 10. `RequestSizeLimitMiddleware` 上限 100MB，但单图上限是 50MB —— 大文件会被先完整读入内存
- [backend/main.py:308-353](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L308-L353) （中间件按 100MB 截断）
- [backend/main.py:2023-2027](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L2023-L2027)、[main.py:2467-2471](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L2467-L2471) （`await file.read()` 全量读出后才校验 50MB）

改造前 DataURL 在 JSON body 内，base64 后 50MB 图约 67MB 文本，仍会被 100MB 上限挡住，行为一致。改造后 multipart 里 ~99MB 图片能通过 100MB 全局上限，被 `await file.read()` 完整读入内存后才被 `> MAX_ASSET_BYTES` 拒绝。开发环境通常无攻击向量，但仍是个 DoS 隐患。

**修复**：在 `await file.read()` 时增量检查累计长度超 50MB 即拒绝，或者把全局上限收紧到 ~52MB（multipart 包封开销不大）。

### 11. `save_template_asset` 与 `save_asset` 写盘策略不一致
- [backend/main.py:2031-2033](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L2031-L2033)：`target.write_bytes(content)` 直接写
- [backend/main.py:2478-2480](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L2478-L2480)：先写 `.tmp` 再 `replace`

同一类操作两种写法。`save_template_asset` 在写入中途崩溃会留下半截文件，下次 `get_template_asset` 仍能命中读出半张图。

**修复**：统一用 `.tmp + replace` 原子写。

### 12. `SettingsPanel.js` 协议验证失败路径可能未触发 render
[frontend/src/SettingsPanel.js:676-682](file:///d:/AI/ZhenHui%20Canvas/frontend/src/SettingsPanel.js#L676-L682)

```js
if (!current) {
  this.apiVerifyResult = '平台配置已变更';
  this.apiVerifyType = 'error';
  return;
}
```

这里设置了错误状态，但本函数后续（在 `current` 非空分支）才有 `this.render()`。需确认调用点是否兜底 render，否则用户看不到这条错误提示。

---

## 低优先级 / 风格（P3）

### 13. `download_image_to_output` 中 `timeout` 变量为死代码
[backend/main.py:1057](file:///d:/AI/ZhenHui%20Canvas/backend/main.py#L1057)

```python
    timeout = httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0)
    response = await app.state.http_client.get(url)
```

`timeout` 定义后没被 `app.state.http_client.get` 使用（共享 client 的全局 timeout）。删除该行避免误导。

### 14. `canvas.html` 删除 `#minimap-viewport` 的 `z-index: 1`
[frontend/canvas.html:237-247](file:///d:/AI/ZhenHui%20Canvas/frontend/canvas.html#L237-L247)

依赖 DOM 顺序保证 viewport 在节点之上。日后若有人调整 DOM 顺序或加 `transform` / `will-change` 创建新 stacking context，viewport 可能被节点遮挡。建议保留或在注释里说明删除理由。

### 15. `main.js` 末尾多余空行
[frontend/src/main.js:1517](file:///d:/AI/ZhenHui%20Canvas/frontend/src/main.js#L1517)

`state.requestMinimapRender = scheduleMinimapRender;` 之后多了一个空行，无功能影响。

### 16. 测试脚本 `check-prompt-template-ui.mjs` 已与现状脱节
[frontend/scripts/check-prompt-template-ui.mjs:188, 353-370](file:///d:/AI/ZhenHui%20Canvas/frontend/scripts/check-prompt-template-ui.mjs#L188)

- 行 188 仍断言 `await this.onPersistImage(source, 'input'` —— 但代码已改成传 `file`，且 `source` 现在是 `URL.createObjectURL(file)` 的 blob URL，不是 DataURL。
- 行 353-370 还在 mock `readFileAsDataUrl`，但该方法已删除。

跑这个脚本会全红。

**修复**：要么同步更新断言，要么删掉这个脚本。

---

## 修复优先级建议

| 优先级 | 编号 | 影响面 |
|---|---|---|
| P0（阻断） | 1, 2, 3, 4 | 后端无法启动 |
| P1 | 5, 6, 7 | 资源泄漏、性能回退 |
| P2 | 8, 9, 10, 11, 12 | 体验/隐患/一致性 |
| P3 | 13, 14, 15, 16 | 风格/测试维护 |

P0 四个全是同一类问题：把 `async with httpx.AsyncClient(...) as client:` 改成 `app.state.http_client` 时，只删了 `async with` 行，没把其下的 4 空格缩进同步上提。建议改完之后 `python -c "import backend.main"` 或 `python -m compileall backend/main.py` 验证一遍，避免遗漏。

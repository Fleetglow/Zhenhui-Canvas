# 未提交代码审查报告

**审查日期：2026-09-15**  
**审查范围：** 当前工作区全部未提交改动（6 个已修改文件、1 个未跟踪文件）  
**结论：** 发现 **6 个需要修复的问题**，其中 P0 4 个、P1 2 个。当前改动不宜提交。

## P0｜阻断提交

### 1. `backend/main.py:914-915`：APIMart 任务提交路径存在非法缩进

`raise_for_upstream()` 和 `raw = response.json()` 比所在代码块多缩进一级，但前面没有开启新代码块。Python 导入 `backend.main` 时会直接触发 `IndentationError`，后端无法启动。

**建议：** 将两行恢复到与 `response = await ...` 相同的缩进层级，并删除已经失效的局部 `timeout` 变量。

### 2. `backend/main.py:947-971`：APIMart 轮询主体整体存在非法缩进

`raise_for_upstream()`、响应解析、状态判断和轮询休眠均比 `while` 主体预期层级多缩进一级。该处同样会造成 `IndentationError`，即使修复上一处，后端仍无法启动。

**建议：** 将轮询主体整体左移一级，保证所有逻辑都位于 `while` 内；同时删除失效的局部 `timeout` 变量。

### 3. `backend/main.py:1020-1024`：参考图编辑成功后 `raw` 未赋值

`raise_for_upstream(response)` 和 `raw = response.json()` 被放进了 `else` 分支，只覆盖“无参考图”的生成接口。使用参考图时会完成 `/images/edits` 请求，随后在第 1025 行读取未定义的 `raw`，任务必然以 `UnboundLocalError` 失败；编辑接口的非 2xx 响应也不会得到统一处理。

**建议：** 把上游状态校验与 JSON 解析移到 `if/else` 之后，让生成和编辑两条路径共用。

### 4. `backend/main.py:1221`：协议检测仍引用已删除的 `client`

本次删除了局部 `async with httpx.AsyncClient(...) as client`，但第二次模型探测仍调用 `client.get()`。只要任务探测没有立即识别为 APIMart，就会触发 `NameError`；异常又不属于现有捕获类型，接口返回 500，OpenAI 直连协议无法自动识别。

**建议：** 改为复用 `app.state.http_client.get()`，与第 1209 行保持一致。

## P1｜高优先级

### 5. `backend/main.py:2023-2028, 2462-2471`：上传大小限制发生在完整读入内存之后

两个上传接口都执行 `await file.read()` 后才检查 50MB 上限。攻击者或误操作仍可提交远大于 50MB 的 multipart 文件，服务器会先把完整内容读进内存；并发上传时可能造成明显内存峰值甚至进程退出。因此当前“50MB 限制”不能阻止请求体内存耗尽。

**建议：** 分块读取并在累计超过上限时立即终止，或在应用/反向代理层先限制请求体；不要先一次性读取全部内容。

### 6. `backend/requirements.txt`：multipart 接口缺少运行时依赖

后端新增 `UploadFile`、`File`、`Form` 参数后，FastAPI 注册路由需要 `python-multipart`。当前依赖文件只有 FastAPI、Uvicorn、Pydantic、HTTPX、Pillow；全新环境按依赖安装后，应用导入阶段会提示必须安装 `python-multipart`，后端无法启动。

**建议：** 在 `backend/requirements.txt` 明确加入兼容版本的 `python-multipart`。

## 其他观察

- `frontend/src/AgentPanel.js:5` 的 `AGENT_JOB_POLL_MS` 已无引用，属于可删除死代码，但不阻断功能。
- `frontend/src/SpatialIndex.js` 是未跟踪文件，当前没有任何导入或调用；若不是本次功能的一部分，应删除，避免误提交孤立代码。
- Blob URL 未调用 `URL.revokeObjectURL()`，只在持久化失败或无持久化回调时产生；属于低优先级会话期内存泄漏，可随上传失败回退逻辑一起处理。

## 修复顺序

1. 先修复 3 处后端语法/变量错误，恢复应用可启动状态。
2. 补齐 `python-multipart` 依赖。
3. 改为受限分块上传，确保 50MB 限制真实生效。
4. 清理未引用常量、Blob URL 和未使用的 `SpatialIndex.js`。

【调用 skill：using-superpowers、caveman-review、ponytail】

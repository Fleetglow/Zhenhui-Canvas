# 代码审查报告

## 1. backend/main.py

### 1.1 HTTP 客户端生命周期管理缺陷
**位置**: `lifespan()` 函数

**问题**:
- 在 `lifespan` 启动时创建了全局共享的 `httpx.AsyncClient`
- 所有 HTTP 请求都复用这个客户端,但没有处理连接池耗尽的情况
- 如果某个请求长时间挂起(如超时边界的请求),可能导致连接池被占满,后续请求被阻塞

**影响**:
- 高并发场景下可能出现请求排队
- 一个慢请求可能影响所有后续请求

**建议**:
- 监控连接池使用情况
- 考虑为不同类型的请求(模型调用、图片下载、轮询)使用独立的客户端实例

---

### 1.2 缩进错误导致逻辑错误
**位置**: 多处 HTTP 请求代码

**问题**:
```python
# 第 679 行附近
response = await app.state.http_client.post(...)
if response.status_code >= 400:
    raise HTTPException(...)
```

删除 `async with httpx.AsyncClient() as client:` 后,后续的错误处理代码缩进没有调整,导致以下代码块可能不在正确的作用域:
- `request_openai_text`: 第 684-691 行的错误处理
- `request_openai_vision`: 第 710-722 行的错误处理
- `poll_apimart_task`: 第 945-980 行的轮询循环和结果处理
- `request_openai_image`: 第 1018-1023 行的文件上传逻辑

**影响**:
- `poll_apimart_task` 中的 `while` 循环缩进错误会导致只轮询一次就退出
- 错误处理可能被跳过

**建议**:
- 检查所有删除 `async with` 后的代码块缩进
- 特别注意 `poll_apimart_task` 的 `while` 循环必须正确缩进

---

### 1.3 multipart/form-data 接口改造不完整
**位置**: `/api/assets` 和 `/api/templates/assets` 端点

**问题**:
- 前端已改为发送 `FormData`,但后端缺少对应的依赖导入验证
- `UploadFile` 的 `content_type` 校验依赖客户端提供的 MIME 类型,可被伪造
- 没有在接口层面限制请求体总大小,只在读取后校验内容长度

**影响**:
- 恶意客户端可以伪造 `content_type` 绕过格式检查
- 大文件上传会占用内存(`await file.read()` 一次性读入)

**建议**:
- 添加 FastAPI 的 `max_upload_size` 限制
- 读取文件时流式处理或限制块大小
- 对上传的内容做魔术头校验(而非仅信任 MIME 类型)

---

## 2. frontend/src/main.js

### 2.1 Blob URL 内存泄漏
**位置**: `persistAsset` 和 `persistTemplateImage` 函数

**问题**:
```javascript
blob = await (await fetch(blobOrDataUrl)).blob();
```

如果 `blobOrDataUrl` 是 `blob:` URL,需要在使用后调用 `URL.revokeObjectURL()` 释放,否则内存泄漏。当前代码没有释放逻辑。

**影响**:
- 用户反复上传图片会累积 Blob URL 占用的内存

**建议**:
- 在 `persistAsset` 和 `persistTemplateImage` 中,判断输入是 `blob:` URL 时,使用后调用 `URL.revokeObjectURL(blobOrDataUrl)`
- 或者在调用方管理 Blob URL 生命周期

---

### 2.2 删除 blobToDataUrl 未清理所有引用
**位置**: 全局

**问题**:
- `blobToDataUrl` 函数被删除,但可能有其他模块(未在本次 diff 显示的文件)仍在调用它

**影响**:
- 如果有其他代码调用,会导致运行时错误

**建议**:
- 全局搜索 `blobToDataUrl` 的调用,确认已全部迁移

---

## 3. frontend/src/PromptTemplateLibrary.js

### 3.1 Blob URL 未释放
**位置**: `processImageFile` 方法

**问题**:
```javascript
const source = URL.createObjectURL(file);
```

创建的 Blob URL 在使用后(`decodeImage` 和 `onPersistImage` 完成后)没有调用 `URL.revokeObjectURL(source)` 释放。

**影响**:
- 用户每次上传模板图片都会泄漏一个 Blob URL

**建议**:
```javascript
try {
  await this.decodeImage(source);
  const persisted = ...;
  ...
} finally {
  URL.revokeObjectURL(source);
}
```

---

## 4. frontend/src/AgentPanel.js

### 4.1 指数退避实现有误
**位置**: `pollAgentJob` 方法

**问题**:
```javascript
let backoff = POLL_BACKOFF_INITIAL;
...
await new Promise((resolve) => {
  ...
  const timer = setTimeout(() => {
    ...
    resolve();
  }, backoff);
  ...
});
backoff = Math.min(backoff * 2, POLL_BACKOFF_MAX);
```

指数退避的更新在每次轮询后执行,但 `createJob` 分支(第 1158-1188 行)的逻辑不清楚是否也会触发退避。如果创建任务失败后重试,退避应该重置。

**影响**:
- 创建任务失败后重试时,退避时间会持续累积,导致不必要的延迟

**建议**:
- 创建任务成功后重置 `backoff = POLL_BACKOFF_INITIAL`
- 或者为创建和轮询使用独立的退避策略

---

### 4.2 Blob URL 未释放
**位置**: `addLocalImages` 方法

**问题**:
```javascript
const url = (await this.state.persistAsset?.(file, "input", file.name)) || URL.createObjectURL(file);
```

如果 `persistAsset` 失败返回 `null`,会创建 `blob:` URL 作为后备,但这个 URL 在附件被移除或面板关闭时没有释放。

**影响**:
- 用户添加大量本地图片后删除,内存不会释放

**建议**:
- 在附件对象中记录是否使用了 Blob URL
- 在移除附件时(如 `removeAttachment`)检查并释放

---

## 5. frontend/src/SettingsPanel.js

### 5.1 验证流程中的竞态条件
**位置**: `detectProtocol` 方法第 678-681 行

**问题**:
```javascript
if (!current) {
  this.apiVerifyResult = '平台配置已变更';
  this.apiVerifyType = 'error';
  return;
}
```

用户在协议验证请求发出后、响应返回前,切换或删除了当前平台,此时 `activePlatform()` 返回 `null`。代码设置了错误提示,但没有调用 `this.render()` 更新 UI。

**影响**:
- 用户看不到"平台配置已变更"的错误提示

**建议**:
```javascript
if (!current) {
  this.apiVerifyResult = '平台配置已变更';
  this.apiVerifyType = 'error';
  this.render();
  return;
}
```

---

## 6. frontend/src/SpatialIndex.js

### 6.1 新文件缺少导出声明
**位置**: 文件全局

**问题**:
- 文件使用 ES6 `export class` 语法,但项目的其他模块使用的导入方式不明确
- 没有看到任何地方导入 `SpatialIndex`

**影响**:
- 如果这是本次新增但尚未使用的文件,会成为死代码
- 如果已在其他地方使用,需要确认导入路径正确

**建议**:
- 确认 `SpatialIndex` 已在实际代码中被导入和使用
- 如果是准备后续使用,本次提交应包含使用它的代码

---

## 7. frontend/canvas.html

### 7.1 移除 z-index 可能影响层叠
**位置**: `#minimap-viewport` 样式

**问题**:
```css
/* 删除了这一行 */
/* z-index: 1; */
```

移除 `z-index: 1` 后,视口框的层叠顺序依赖默认行为(后渲染的元素在上层)。如果小地图节点 `.minimap-node` 是后渲染的,可能会覆盖视口框的边框。

**影响**:
- 视口框可能被节点遮挡,用户看不清当前视野范围

**建议**:
- 测试小地图在大量节点场景下,视口框是否正常显示
- 如果有遮挡,恢复 `z-index: 1` 或给 `.minimap-node` 设置 `z-index: 0`

---

## 总结

**高优先级**(必须修复):
1. `backend/main.py` 中删除 `async with` 后的缩进错误(特别是 `poll_apimart_task` 的 `while` 循环)
2. 前端多处 Blob URL 未释放导致内存泄漏
3. `SettingsPanel.js` 验证失败时缺少 `render()` 调用

**中优先级**(建议修复):
4. 后端 multipart 接口缺少请求体大小限制和内容校验
5. `AgentPanel.js` 指数退避逻辑在任务创建失败时应重置
6. `SpatialIndex.js` 新文件未被使用

**低优先级**(可选优化):
7. HTTP 客户端连接池监控
8. 小地图视口框 z-index 移除后的显示测试

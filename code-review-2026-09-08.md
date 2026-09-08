# ZhenHui Canvas 代码审查报告

**审查范围**：`backend/main.py`（2304 行）、`frontend/src/*.js`（约 1.8 万行）、`run.py`、依赖清单
**审查日期**：2026-09-08

## 总体印象

这是一份完成度相当高的单用户本地应用代码：API Key 做了掩码处理（`public_settings`）、资产路径严格防穿越（`asset_path` / `zip_member_path`）、写文件普遍使用 tmp+replace 原子写入、前端对用户/AI 文本统一走 `escapeHtml`/`textContent` 渲染（XSS 防控扎实）、Agent 任务与生成任务有落盘恢复机制。CORS 也收敛到了本机两个来源，没有偷懒用 `*`。

以下是按优先级整理的问题。

---

## 🔴 Blockers（建议尽快修复）

### 1. 删除节点未中止进行中的文本生成 —— 竞态 + 资源泄漏
**`frontend/src/NodeManager.js:3617`**

`deleteNode` 只调用了 `clearGenerationTimer(id)`（仅清理图像生成），没有调用 `clearTextGeneration(id)`。删除一个正在文本生成的节点后：
- `runTextGeneration` 的 fetch 仍在飞行中，`AbortController` 无人触发；
- 15 秒停止按钮的 `setTimeout`（约 2997 行）继续存活；
- `textGenerationControllers` / `textGenerationTimers` 条目在请求自然结束前不会释放。

虽有 `if (!this.nodes.has(id)) return` 守卫不会写入已删节点导致崩溃，但属于真实的 in-flight 请求泄漏。

**修复**：`deleteNode` 中补一行 `this.clearTextGeneration?.(id);`。

### 2. SSE 断连检测失效 + 队列无界 —— 连接与内存缓慢泄漏
**`backend/main.py:2236-2256`（`/api/project/stream`）、`2191-2205`（`/api/settings/general/stream`）**

```python
while True:
    if await request.is_disconnected(): break
    yield f"data: {await queue.get()}\n\n"
```

`await queue.get()` 会永久阻塞——只有当下一条广播到来时才会检查断连。客户端早已断开但无人广播时，连接和 queue 会一直挂住；且 `asyncio.Queue` 无界，慢客户端会无限堆积整条项目快照（可能是 MB 级 JSON）。

**修复**：
- 用 `asyncio.wait_for(queue.get(), timeout=30)` 加心跳/断连轮询；
- 队列设 `maxsize`（如 8），满时直接丢弃该订阅者（快照类消息，丢帧可接受，客户端重连即可拿到全量）。

### 3. APIMart 轮询对瞬时错误零容错 —— 一次网络抖动毁掉 30 分钟的图
**`backend/main.py:909-911`**

```python
response = await client.get(task_url, headers=headers)
raise_for_upstream(response, "图片生成任务轮询失败")
```

轮询循环里任何一次超时（`read=300s` 内单次请求异常）或上游瞬时 502 都会直接抛 `HTTPException`，整个生成任务失败。`poll_apimart_task` 外层没有针对 `httpx.HTTPError` / 5xx 的重试。

**修复**：轮询循环内对网络错误和 5xx 做有限次重试（如连续失败 3 次才放弃），提交阶段保持快速失败。

---

## 🟡 Suggestions（应当修复）

### 4. Pillow 未声明为依赖，缺失时参考图被"静默丢弃"
**`backend/requirements.txt`** vs **`main.py:1048`（`convert_reference_to_data_url`）、`1433`（`generated_image_dimensions`）**

代码两处 `from PIL import Image`，但 `requirements.txt` 只有 fastapi/uvicorn/pydantic/httpx。更严重的是 `convert_reference_to_data_url` 里 `except Exception: return ""`——Pillow 缺失时本地参考图会**静默变成空串**，`generate_image_result` 直接跳过它继续生成，用户得到一张没有参考图的成果且毫无提示。

**修复**：requirements.txt 加 `Pillow`；`convert_reference_to_data_url` 失败时至少记录原因，关键路径（用户显式传了参考图）应考虑报错而非静默降级。

### 5. SSRF 攻击面（本地单用户场景风险可控，但值得收口）
**`main.py:970`（`request_openai_image` 下载任意 URL 参考图）、`1016-1029`（`download_image_to_output`）、`1075-1218`（fetch-models / test-connection / detect-protocol 接受任意 baseURL）**

后端会拿客户端给的任意 `http(s)` URL 发起服务端请求，无主机/IP 白名单。本机绑定 127.0.0.1 缓解了外部利用，但任何本地进程（或浏览器里的恶意页面绕过 CORS 预检的盲区）都能让后端访问内网地址。

**修复**：`urlparse` 后拒绝 `169.254.169.254`、`10/8`、`192.168/16`、`127/8` 等内网网段（对 baseURL 可放行，因为用户本就连自建中转）。

### 6. 热路径同步文件 I/O 阻塞事件循环
`save_project_by_id`（2140）、`_read_index`（171）、`_read_prompt_templates`（1717）等都在 async handler 里直接 `read_text`/`write_text`。项目 JSON 含节点数据可达 MB 级，每次保存会卡住整个事件循环，SSE 推送和其他请求全部停顿。另外 `_read_index` 每次调用都跑 `_migrate_projects` + `_migrate_project_assets` 全量扫描，属于热路径上的重复迁移检查。

**修复**：大文件读写挪到 `asyncio.to_thread`；迁移检查做成"启动时一次 + 版本标记"。

### 7. 读-改-写竞态（多标签页场景）
`save_project_by_id` 的 `revision = existing + 1`、`_read_index`/`_write_index` 的所有索引操作都是无锁读-改-写。应用本身支持多浏览器 SSE 同步，两个标签页并发保存会互相覆盖索引更新。单个文件写入是原子的（tmp+replace，做得好），但跨请求没有串行化。

**修复**：加一个 `asyncio.Lock` 包住索引和项目文件的读-改-写即可，单进程内成本为零。

### 8. 资产删除接口绕过回收站、不查引用
**`main.py:2293`（`delete_asset`）、`2168`（`delete_project_asset`）**

直接 `unlink`，而项目删除走的是 `trash_project` 回收站 + `retained_asset_refs` 引用检查。两个入口的行为不一致，误删被引用图片后项目里只剩 404。

**修复**：复用 `retained_asset_refs` 检查，或至少移入 `trash/assets`。

### 9. 前端：`QuadTree.js` / `ViewportCulling.js` 是死代码，命中查询仍是 O(n)
全仓确认两者未被任何文件 import。`getNodeAt`（NodeManager.js:4858）和 `findConnectionAt`（ConnectionManager.js:331）每次全量线性扫描；后者在 `pointermove` 悬停路径上对每条连线做 24 段贝塞尔距离计算（O(连线数×24)/帧）。大画布下掉帧可预见。

**修复**：要么接入四叉树做空间索引，要么删除这两个文件减少误导；悬停扫描可用 rAF 节流先行缓解。

### 10. 前端：高频回调里直接写 localStorage 且无 try/catch
**`AgentPanel.js:374`**：resize 的 `pointermove` 里裸调 `localStorage.setItem`——隐私模式/配额耗尽会抛异常中断整个 move 处理（对比 `main.js:963` 已做 try/catch，风格不统一）。**`PromptTemplateLibrary.js:87-88`**：`document`/`window` 上注册的 keydown/resize 监听器永无移除，HMR 场景累积。

---

## 💭 Nits（锦上添花）

- **`main.py` 单文件 2304 行 / `NodeManager.js` 4877 行**：建议按路由域（settings / projects / generation / agent）和节点类型拆分；魔法数字（`0.1` 缩放步长、`24` 段贝塞尔、`1500ms` 动画）抽常量。
- **`main.py:636`** `extract_chat_content` 函数内重复 `import re`（顶部已有）。
- **`main.py:267`** 校验错误用 `print` 输出，全项目无 logging 体系，排障只能靠控制台。
- **`promptTemplateState.js:49`** `nextId` 在 map 回调里每次 `new RegExp`，应预编译到循环外。
- **`classify_upstream_model`（main.py:1064）** 关键词启发式分类，误判的模型会被归入不可用的 "video" 桶，建议界面允许手动改分类。
- **`import_storage`（main.py:1942）** 防了 zip-slip（好），但未限制解压总大小，构造的 zip bomb 可撑爆磁盘——本地威胁低，加个累计字节上限即可。

---

## 做得好的地方（值得保持）

- API Key 全链路掩码返回，`save_settings` 对空 key 自动保留旧值，导出备份明确包含配置——边界清晰
- 路径安全做得系统：`_project_path` 正则白名单、`filename != Path(filename).name` 防穿越、zip 导入逐成员校验
- 生成/Agent 任务双写内存 + 落盘，重启后能恢复或明确标记 interrupted，比"丢任务"的体验好得多
- 前端 XSS 防控一致：`escapeHtml` / `renderTextTokens` / `textContent` 三板斧贯穿所有用户与 AI 内容渲染

## 建议的下一步

1. 先修 🔴 #1（一行）和 🔴 #3（轮询重试），投入产出比最高
2. 🔴 #2 的 SSE 心跳改造顺手把 #7 的锁一起加上
3. 🟡 #9 决定 QuadTree 去留——大画布是这个产品的核心场景，建议接入而非删除

整体质量高于同类个人项目的平均水平，问题集中在"边界情况的资源管理"而非架构，修起来都不伤筋骨。

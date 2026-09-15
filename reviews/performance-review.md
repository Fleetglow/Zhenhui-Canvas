# ZhenHui Canvas 性能审阅报告

## 执行摘要
已完成 `D:\AI\ZhenHui Canvas` 静态性能审阅。当前主要风险集中在画布交互热路径、全量 DOM/数据重建、频繁轮询与同步 JSON I/O。中小规模项目可用，但节点、图片和并发任务增多后，容易出现拖拽掉帧、保存卡顿、内存峰值及后端事件循环阻塞。

## 高优先级瓶颈

1. **画布拖拽/缩放热路径工作过多**
   - 位置：`frontend/src/main.js:1559-1568`
   - 每次 `pointermove`/滚轮事件同步更新 Pixi、DOM 节点、连线、网格、小地图和工具条。
   - 影响：交互帧率，节点越多越明显；高频事件可能一帧执行多次。
   - 建议：以 `requestAnimationFrame` 合帧；拖动期间只更新画布与关键连线，网格/小地图/工具条降频或结束后补齐。
   - 预期：高；成本：中。

2. **网格每次变换全量重绘**
   - 位置：`frontend/src/main.js:989-1007`
   - 1920×1080、24px 间距约绘制 3600 个圆点/次，更高分辨率成本继续上升。
   - 建议：缓存为纹理/平铺背景，只在缩放级别、主题或视口尺寸变化时重建；平移仅改偏移。
   - 预期：高；成本：低至中。

3. **小地图每次变换全量重建 DOM**
   - 位置：`frontend/src/main.js:1442-1509`
   - 每次遍历全部节点、拼 HTML、替换 `innerHTML`。
   - 影响：拖拽缩放时产生 O(N) 遍历、HTML 解析和 GC。
   - 建议：拆分节点层与 viewport 层；节点边界在增删、移动、缩放节点时增量维护，画布变换只更新 viewport 矩形。
   - 预期：高；成本：中。

4. **节点命中与框选为 O(N)**
   - 位置：`frontend/src/NodeManager.js:3499-3515, 4876-4882`
   - 每次框选、点击命中遍历所有节点。项目已有 `ViewportCulling.js`、`QuadTree.js`，但未接入主流程。
   - 建议：接入空间索引；若不希望引入复杂维护，先用固定尺寸网格桶索引。
   - 预期：大节点场景高；成本：中至高。

5. **节点状态更新替换整棵 DOM**
   - 位置：`frontend/src/NodeManager.js:2831-2857, 3436-3446`
   - 设置、生成进度等变化调用 `createNodeElement`、`replaceWith` 并重新绑定监听器。
   - 影响：图片节点复杂时导致布局、解码/绘制、监听器抖动和焦点状态丢失风险。
   - 建议：保留节点 DOM，仅局部更新状态、文字、按钮和图片 tile；节点类型真正变化时才重建。
   - 预期：中高；成本：中。

6. **重复 MutationObserver，全局扫描图片**
   - 位置：`frontend/src/main.js:1994-2009, 2799-2837`
   - 第二个 observer 在每次 DOM 变化后执行全局 `querySelectorAll('img')`。
   - 建议：合并为一个 observer，只遍历 `addedNodes` 及其子树，并用标志避免重复绑定。
   - 预期：中高；成本：低。属于首选快速优化。

## 中优先级瓶颈

7. **每个生成节点独立 100ms 计时器**
   - 位置：`frontend/src/NodeManager.js:3083-3093`
   - 多任务时形成大量定时器和 DOM 查询。
   - 建议：统一 ticker，或降至 500–1000ms；页面隐藏时暂停。
   - 预期：中；成本：低。

8. **任务固定频率轮询**
   - Agent：`frontend/src/AgentPanel.js:1158-1200`
   - 生图：`frontend/src/NodeManager.js:3095-3130`
   - 影响：并发任务/多标签页下 API、JSON 解析和后端文件读取压力线性增长。
   - 建议：优先 SSE；短期可使用指数退避、页面不可见降频、任务结束立即停止。
   - 预期：中高；成本：退避低，SSE 中。

9. **项目保存重复全量序列化**
   - 位置：`frontend/src/main.js:295-318, 529-538`
   - `projectSnapshot`、`projectDataHash` 多次序列化全部节点、日志和 Agent 会话；保存 debounce 仅 100ms。
   - 建议：dirty flag/字段版本号代替反复 hash；延迟提高至 300–500ms；拖拽过程不保存，结束时强制一次。
   - 预期：高；成本：中。

10. **后端 async 路由内同步文件 I/O**
    - 位置：`backend/main.py:1494-1514, 1573-1605, 2258-2280`
    - 项目保存和任务进度同步读写完整 JSON，阻塞 FastAPI 事件循环。
    - 建议：`asyncio.to_thread` 或单独存储线程；任务进度只写内存，按时间/状态变化节流持久化；避免轮询一次就读盘一次。
    - 预期：中高；成本：中。

11. **图片上传链路存在 Base64 膨胀与多份内存副本**
    - 前端：`frontend/src/main.js:590-600`
    - 后端：`backend/main.py:2381-2398`
    - Blob→DataURL→JSON→Base64 解码导致约 4/3 体积膨胀，大图时浏览器和后端均产生额外副本。
    - 建议：改用 multipart/流式上传；预览使用缩略图/Object URL，必要时才读取原图。
    - 预期：大图场景高；成本：中。

12. **HTTP 客户端未复用**
    - 示例：`backend/main.py:929-959, 989-1000`
    - 多处请求时临时创建 `httpx.AsyncClient`，无法充分复用连接池/TLS。
    - 建议：在 lifespan 创建共享客户端，关闭时统一释放。
    - 预期：中；成本：低。

13. **Settings 模型列表渲染退化**
    - 位置：`frontend/src/SettingsPanel.js:617-910`
    - 合并模型用 `.some` 可退化为 O(M²)；搜索每次输入都过滤、生成全部 HTML、替换弹窗并重绑事件。
    - 建议：用 `Set` 合并；输入 150–250ms 防抖；缓存分组统计；超长列表使用分段/虚拟化。
    - 预期：模型较多时中高；成本：Set/防抖低，虚拟化中。

## 打包与首屏
现有 `frontend/dist` 静态产物粗查：Canvas JS 约 650KB、SettingsPanel JS 约 191KB、SettingsPanel CSS 约 118KB，并同时包含 WebGL/WebGPU/Canvas renderer chunks。

建议：
- Settings、Agent、标注、Lightbox 按需动态导入；
- 确认静态服务启用 gzip/brotli；
- 检查 Pixi renderer/plugin 是否可裁剪；
- 避免首屏加载非画布必需功能。

## 快速优化顺序（低成本高收益）
1. 合并 MutationObserver，仅检查 `addedNodes`。
2. 网格缓存，平移只改偏移。
3. `updateTransform` 使用 RAF 合帧。
4. 小地图变换时仅更新 viewport。
5. 保存改 dirty flag，debounce 调至 300–500ms。
6. Settings 模型合并改 `Set`，搜索加防抖。
7. 后端任务 JSON 写入节流。
8. 生成计时器统一并降频。

## 推荐实施阶段
- **第一阶段**：Observer、RAF、网格、小地图、计时器、Set/防抖。
- **第二阶段**：保存 dirty flag、任务持久化节流、共享 HTTP 客户端、轮询退避/SSE。
- **第三阶段**：节点局部 DOM 更新、空间索引、multipart 上传、代码分割与 Pixi 裁剪。

本次仅做静态审阅，未修改代码，未运行测试或构建。

---

**审阅完成时间**: 2026-09-14  
**审阅员**: 性能审阅员

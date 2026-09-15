# 安全审阅报告（已更新质量审核反馈）

## 执行摘要
已完成 ZhenHui Canvas 项目的全面安全审计。总体评级：**B (良好)**。经质量团队核查后，发现 1 个真实 XSS 注入点需要修复。

---

## 🔴 高风险问题（1 项）

### 1. XSS 注入漏洞 - project-home.js CSS 属性注入
**位置**: `frontend/src/project-home.js:167`
**严重程度**: 高危
**发现者**: 质量审阅员复核

**漏洞代码**:
```javascript
// 第 167 行
images.map((url) => `<span style="background-image:url('${url}')"></span>`)
```

**问题分析**:
- `url` 来自项目 JSON 的节点 `image/results` 字段（`:61-71`）
- `projectAssetUrl()` 仅替换路径前缀，不做转义（`:59`）
- 攻击者可通过导入恶意项目 JSON，注入任意内容到单引号 CSS 属性中

**攻击场景**:
```json
// 恶意 project.json
{
  "nodes": [{
    "results": ["')" onmouseover="alert(document.cookie)" data-x=""]
  }]
}
```

生成的 HTML:
```html
<span style="background-image:url('')" onmouseover="alert(document.cookie)" data-x="')"></span>
```

**影响范围**:
- 项目列表页预览图渲染
- 用户打开项目列表页面时触发
- 可窃取会话信息或执行任意 JavaScript

**修复建议**:

**方案 1（推荐）- URL 白名单验证**:
```javascript
// project-home.js
function sanitizeImageUrl(url) {
  // 仅允许本地资源路径
  if (url.startsWith('/api/projects/') || url.startsWith('/api/assets/')) {
    return url;
  }
  // 其他 URL 丢弃
  return '';
}

// 第 167 行改为
images
  .map(sanitizeImageUrl)
  .filter(Boolean)
  .map((url) => `<span style="background-image:url('${url}')"></span>`)
```

**方案 2 - CSS.escape**:
```javascript
images.map((url) => {
  const escaped = CSS.escape(url);
  return `<span style="background-image:url('${escaped}')"></span>`;
})
```

**方案 3 - 改用 DOM API**:
```javascript
images.forEach((url) => {
  const span = document.createElement('span');
  span.style.backgroundImage = `url('${url}')`;  // 浏览器自动转义
  container.appendChild(span);
})
```

**优先级**: **立即修复**

---

## 🟡 中风险问题（1 项）

### 2. 请求体大小限制未配置
**位置**: `backend/main.py` FastAPI 配置
**严重程度**: 中危

**问题**: 
- 未设置全局请求体大小限制
- 单个资源上传有 50MB 限制，但缺少全局防护
- 可能遭受大请求 DoS 攻击

**修复建议**:
```python
# backend/main.py
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware

class RequestSizeLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        content_length = request.headers.get('content-length')
        if content_length and int(content_length) > 100 * 1024 * 1024:  # 100MB
            return JSONResponse(
                status_code=413,
                content={"detail": "请求体过大"}
            )
        return await call_next(request)

# 添加中间件
app.add_middleware(RequestSizeLimitMiddleware)
```

或使用 nginx/反向代理配置 `client_max_body_size`。

---

## 🟢 安全措施良好（10 项）

### 1. ✅ innerHTML 使用 - AgentPanel.js（已验证安全）
**位置**: `frontend/src/AgentPanel.js:145, 2283, 2347, 2362, 2513, 2634`
**质量审核结论**: 安全

- `:145` - 固定 HTML 壳，静态模板
- `:2283` / `:2347` / `:2362` / `:2513` / `:2634` - 字面量字符串
- 用户/模型文本使用 `textContent`，不使用 `innerHTML`
  - 会话标题 `:2320`
  - 思考内容 `:2382`
  - 消息正文 `:2389`
  - 状态文本 `:2363`
  - 计划失败 `:2627`
- SVG 使用 `DOMParser`（`:96-115`），不直接插入用户字符串

**无需修改**。

### 2. ✅ escapeHtml 防护 - 其他组件
**已保护的 innerHTML 使用**:
- `SettingsPanel.js:1158` - 平台名/模型名/错误文案经 `escapeHtml` (`:7-11`)
- `GenerationLog.js:347-366` - 日志 prompt/error/url
- `NodeManager.js:4028/4049/4067` - 节点文本经 `renderTextTokens` / `escapeHtmlWithBreaks`
- `ImageLightbox.js:306` - 参考图 url/name（包含单引号转义）

**注意**: `escapeHtml` 在 5 个文件中重复定义，其中 4 个不转义单引号：
- SettingsPanel / GenerationLog / NodeManager / PromptTemplateLibrary - 不转义单引号
- ImageLightbox - 转义单引号

目前在双引号属性中使用，暂无风险。**建议统一**。

### 3. ✅ API Key 加密存储
**位置**: `backend/utils/encryption.py`, `backend/main.py:415-478`
- DPAPI (v2) + XOR fallback (v1)
- 自动加密明文 key
- 前端仅显示掩码 `••••••••••••{last4}`
- 原子写入防止数据损坏

### 4. ✅ 路径遍历防护
**位置**: `backend/main.py:544-547, 119-122`
- 文件名验证: `filename != Path(filename).name`
- 项目 ID 严格验证: `r"[a-f0-9]{32}"`
- kind 白名单验证

### 5. ✅ 输入验证 - Pydantic
**位置**: `backend/models/schemas.py`
- `extra="forbid"` 拒绝未定义字段
- 类型/范围/正则验证

### 6. ✅ 文件上传安全
**位置**: `backend/main.py:2375-2400`
- MIME 类型白名单
- Base64 验证
- 50MB 大小限制
- UUID 唯一文件名

### 7. ✅ CORS 配置
**位置**: `backend/main.py:288-294`
- 严格限制: `["http://127.0.0.1:3004", "http://localhost:3004"]`
- 仅本地访问

### 8. ✅ 日志安全
**位置**: `backend/main.py:298-300`
- 不记录敏感数据（base64 图片、API keys）
- 日志轮转

### 9. ✅ 错误信息保护
**位置**: `backend/main.py:307-325`
- 不返回堆栈跟踪
- 通用错误消息

### 10. ✅ 原子文件操作
**位置**: `backend/main.py:214-220, 430-441`
- 临时文件 + `replace()` 原子操作

---

## 📊 其余抽查项

### main.js 色板（低危）
**位置**: `main.js:1231-1243`
- `normalizeColor` 仅允许 `#rrggbb` 格式（`:1073-1081`）
- 预置色安全
- localStorage 被篡改属自 XSS，本地单用户可忽略

### main.js 小地图（安全）
**位置**: `main.js:1507`
- 仅数值坐标，无用户字符串

### GenerationLog img src（低危）
- `img src` 经 `escapeHtml`，但未过滤 `javascript:` / `data:` 协议
- 一般情况下 `img src` 不执行脚本，风险较低

---

## 🎯 修复优先级

### 立即执行（本周内）
1. **🔴 修复 project-home.js XSS 注入** - 高危漏洞
2. **🟡 添加请求体大小限制** - 防 DoS

### 短期改进（下个版本）
3. **统一 escapeHtml 实现** - 消除不一致性
4. **过滤 img src 协议** - 添加 `javascript:` / `data:` 过滤

### 中期规划（如需网络部署）
5. 实现认证机制
6. 启用 HTTPS
7. 添加速率限制
8. 实施 CSRF 防护

---

## 📝 最终评估

**总体评级：B (良好，待修复 1 个高危漏洞后升至 B+)**

### 关键发现
- ✅ 后端安全措施完善
- ✅ 大部分前端 XSS 防护到位
- 🔴 **1 个真实 XSS 注入点需立即修复**（project-home.js:167）
- 🟡 缺少全局请求大小限制

### 感谢
感谢质量审阅员的深入复核，发现了我初审遗漏的真实注入点。

---

审阅完成时间：2026-06-17（已更新）
审阅人：安全审阅员
复核人：质量审阅员

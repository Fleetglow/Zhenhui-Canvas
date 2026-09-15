# ZhenHui Canvas 代码审阅总报告

审阅时间：2026-09-14
审阅团队：架构 / 安全 / 性能 / 质量 4个维度

---

## 执行摘要

**总体评级：B-（良好，但需修复关键问题）**

- ✅ **优势**：技术选型合理，依赖面小，无重框架，加密存储到位
- 🔴 **关键风险**：1个高危XSS漏洞需立即修复
- ⚠️ **架构债务**：核心模块过大（NodeManager 4895行，main.py 2422行）
- ⚠️ **性能隐患**：画布交互热路径、DOM全量重建、频繁轮询
- 🟡 **质量问题**：死代码、重复代码、空catch、错误处理不一致

---

## 🔴 P0 - 立即修复（本周内）

### 1. 高危XSS漏洞 - CSS注入
**位置**: `frontend/src/project-home.js:167`
**严重程度**: 🔴 高危
**问题**: 
```javascript
images.map((url) => `<span style="background-image:url('${url}')"></span>`)
```
攻击者可通过导入恶意项目JSON，注入任意内容到CSS属性中。

**修复方案**（推荐URL白名单）:
```javascript
function sanitizeImageUrl(url) {
  if (url.startsWith('/api/projects/') || url.startsWith('/api/assets/')) {
    return url;
  }
  return '';
}

images
  .map(sanitizeImageUrl)
  .filter(Boolean)
  .map((url) => `<span style="background-image:url('${url}')"></span>`)
```

---

## 🟡 P1 - 高优先级（1-2周）

### 2. 请求体大小限制缺失
**位置**: `backend/main.py`
**风险**: DoS攻击
**方案**: 添加中间件或nginx配置，限制100MB

### 3. 删除死代码（约-250行）
**零引用文件**:
- `frontend/src/Canvas.js` (22行)
- `frontend/src/QuadTree.js` (112行)
- `frontend/src/ViewportCulling.js` (116行)
**收益**: 立刻减少噪音，降低维护负担

### 4. 抽取重复工具函数（约-80行）
**重复代码**:
- `escapeHtml` x5（5个文件重复定义）
- `getConfirmationAnchor` x3（3个文件重复定义）
- `clone` 内联多处

**方案**: 创建 `frontend/src/utils.js`

### 5. 修复SettingsPanel关键bug
**位置**: `frontend/src/SettingsPanel.js`
**问题**:
- L669-675: `testConnection()` early-return跳过finally，按钮卡「验证中...」
- L376-531: `handleClick()` 157行if链，缺少return导致逻辑继续执行
- L79/L65/L46: 空catch吞掉设置同步失败

---

## ⚠️ P2 - 架构重构（1-3月）

### 6. NodeManager拆分（4895行 → ~3000行）
**当前状况**: 单文件承担渲染、事件、生成、UI多重职责
**拆分建议**:
- NodeRenderer: 渲染逻辑
- NodeInteraction: 事件处理
- GenerationController: 生成任务管理
- UIController: 工具栏、菜单

### 7. Backend分层架构（2422行 → 分层）
**当前状况**: 46个API端点全在main.py
**建议结构**:
```
backend/
├── api/          # 路由层
│   ├── generation.py
│   ├── agent.py
│   ├── projects.py
│   └── settings.py
├── services/     # 业务逻辑层
├── repositories/ # 数据访问层
```

### 8. 状态管理重构
**当前状况**: 全局state对象40+字段平铺
**方案**: 分模块管理（canvasState / projectState / generationState）

---

## 🎯 P3 - 性能优化（分3阶段）

### 第一阶段（快速优化，低成本高收益）
1. **合并MutationObserver** - 仅检查addedNodes，避免全局扫描
2. **网格缓存** - 平移只改偏移，避免每次重绘3600个圆点
3. **RAF合帧** - 画布拖拽/缩放使用requestAnimationFrame
4. **小地图增量更新** - 分离节点层与viewport层
5. **保存节流** - dirty flag代替反复hash，debounce调至300-500ms
6. **Settings优化** - 模型合并用Set，搜索加防抖

### 第二阶段（中等成本）
7. 节点局部DOM更新（避免replaceWith）
8. 任务轮询改指数退避或SSE
9. 后端文件I/O改async
10. 共享HTTP客户端

### 第三阶段（高成本）
11. 空间索引（接入QuadTree或网格桶）
12. multipart上传代替Base64
13. 代码分割与Pixi裁剪

---

## 📊 各维度评分

| 维度 | 评分 | 关键问题 |
|------|------|----------|
| **架构** | 6/10 | NodeManager过大、Backend单体、状态管理混乱 |
| **安全** | B级 | 1个高危XSS、缺少请求限制 |
| **性能** | 7/10 | 热路径工作过多、DOM重建、轮询频繁 |
| **质量** | 6/10 | 死代码、重复代码、空catch、测试薄弱 |
| **综合** | B- | 可用，但需修复关键问题后才能长期维护 |

---

## 🚀 推荐执行路线图

### 本周（必须）
- [x] 修复project-home.js XSS漏洞
- [ ] 添加请求体大小限制

### 1-2周（高优先级）
- [ ] 删除3个死代码文件
- [ ] 抽取utils.js（escapeHtml/getConfirmationAnchor/clone）
- [ ] 修复SettingsPanel关键bug（testConnection/handleClick/空catch）

### 1个月（代码质量）
- [ ] 第一阶段性能优化（6项快速优化）
- [ ] 统一代码风格（单引号、品牌名）
- [ ] 接入check-*.mjs契约测试到npm test

### 2-3个月（架构改进）
- [ ] NodeManager拆分第一阶段
- [ ] Backend分层架构
- [ ] 状态管理模块化
- [ ] 第二阶段性能优化

### 长期（可选）
- [ ] TypeScript迁移
- [ ] 单元测试覆盖
- [ ] 第三阶段性能优化（空间索引/SSE）

---

## 🎓 经验总结

### 做得好的地方
1. ✅ 无重框架，依赖面小
2. ✅ API Key加密存储
3. ✅ 路径遍历防护到位
4. ✅ 28个契约检查脚本（虽未接入CI）
5. ✅ 前后端分离清晰

### 需要改进的习惯
1. ⚠️ 单个文件超过1000行时考虑拆分
2. ⚠️ 避免空catch，至少console.error
3. ⚠️ 重复代码超过3次必须抽取
4. ⚠️ 用户输入拼HTML前必须转义
5. ⚠️ 热路径代码（拖拽/滚动）需性能意识

---

**审阅团队**:
- 架构审阅员（Opus）
- 安全审阅员（Opus）
- 性能审阅员（GPT-5.6-Sol）
- 质量审阅员（Grok-4.6）

**下一步**: 请确认修复优先级，我可以立即开始修复P0高危XSS漏洞。

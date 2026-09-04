# Learnings

## [LRN-20260811-001] correction

**Logged**: 2026-08-11
**Priority**: medium
**Status**: pending
**Area**: config

### Summary
Pi 会话不能把 `C:\Users\Administrator\.claude\CLAUDE.md` 说成 Pi 的记忆文件。

### Details
当前运行环境是 Oh My Pi。`C:\Users\Administrator\.claude\CLAUDE.md` 是外部注入的通用项目规则文件，文件名属于 Claude 约定，但不是 Pi 原生配置或记忆。Pi 的配置位于 `C:\Users\Administrator\.omp\agent\config.yml`；当前会话记录位于 `C:\Users\Administrator\.omp\agent\sessions\` 下的 JSONL 文件。项目 `.learnings/` 只保存错误和学习记录，不等同于完整会话记忆。

### Suggested Action
回答记忆位置时，明确区分：Pi 配置、会话 JSONL、项目学习记录和外部注入规则。

### Metadata
- Source: user_feedback
- Related Files: C:\Users\Administrator\.claude\CLAUDE.md, C:\Users\Administrator\.omp\agent\config.yml, C:\Users\Administrator\.omp\agent\sessions\

---

## [LRN-20260828-002] correction

**Logged**: 2026-08-28
**Priority**: high
**Status**: pending
**Area**: frontend

### Summary
多图节点描边被图片压住时，先验证节点高度计算，不以叠层描边掩盖问题。

### Details
多图网格的图片尺寸根据节点外宽计算，但实际网格位于带 1px 边框的卡片内容区。卡片内宽比节点宽少 2px，双列图片按更窄宽度产生的行高与节点高度公式不一致，可能使图片溢出并覆盖底部边框。

### Suggested Action
高度公式应以卡片内容宽度计算网格高度，并将上下边框高度计回节点总高度。

### Metadata
- Source: user_feedback
- Related Files: frontend/src/NodeManager.js, frontend/canvas.html
- Tags: image-node, grid, sizing, overflow

---

## [LRN-20260903-001] correction

**Logged**: 2026-09-03
**Priority**: medium
**Status**: pending
**Area**: frontend

### Summary
浮层冲突修复应按实际发生遮挡的菜单收窄范围，不要隐藏所有同类面板。

### Details
节点参数面板与 `body` 工具条存在跨层叠上下文，但实际只有图片节点的分辨率菜单与工具条相交。统一隐藏所有参数面板虽能消除遮挡，却改变了未受影响的文本、平台、模型和张数菜单交互。

### Suggested Action
先确认具体重叠元素与触发状态；仅在 `resolution` 菜单打开期间隐藏工具条，关闭后恢复。

### Metadata
- Source: user_feedback
- Related Files: frontend/src/NodeManager.js
- Tags: stacking-context, toolbar, resolution-menu, scope
- Pattern-Key: frontend.overlay_fix_scope
- Recurrence-Count: 2
- First-Seen: 2026-09-03
- Last-Seen: 2026-09-03

---

## [LRN-20260904-001] correction

**Logged**: 2026-09-04
**Priority**: high
**Status**: pending
**Area**: frontend

### Summary
分辨率菜单故障只在“校园招聘”项目出现，通用实时同步只能解释部分症状，不能作为完整根因。

### Details
项目快照显示“校园招聘”包含多个空闲图片生成节点及参考图连接。`restoreConnections()` 通过带副作用的 `createConnection()` 恢复连线，会再次触发图片比例适配、历史记录和保存；异步图片加载可覆盖用户稍后手动选择的比例。

### Suggested Action
恢复持久化连线时禁止创建新连线专用副作用；项目级问题先比较快照，再修改通用同步代码。

### Metadata
- Source: user_feedback
- Related Files: frontend/src/ConnectionManager.js, frontend/src/main.js
- Tags: project-data, restore, side-effect, image-ratio
- Pattern-Key: frontend.restore_connections_side_effects
- Recurrence-Count: 1
- First-Seen: 2026-09-04
- Last-Seen: 2026-09-04

---

## [LRN-20260904-002] correction

**Logged**: 2026-09-04
**Priority**: high
**Status**: resolved
**Area**: frontend

### Summary
独立聚类网格的行列可能产生单元碰撞，布局算法必须显式保证每行单元唯一。

### Details
按横纵包围盒分别聚类后，原本互相覆盖的两个连通组件会得到相同行列坐标；宽高参与中心距离阈值还会让大组件吞并相邻行列。真实“测试”项目因此出现节点重叠。

### Suggested Action
不要继续推断原始视觉行列。连通组件内部按连线层级整理，组件之间使用固定近方形网格；每个组件独占单元，回归用例断言组件内部对齐和全局包围盒不相交。

### Metadata
- Source: user_feedback
- Related Files: frontend/src/NodeManager.js, frontend/scripts/check-arrange-selected-grid.mjs
- Tags: layout, grid, overlap, collision
- Pattern-Key: frontend.grid_cell_collision
- Recurrence-Count: 3
- First-Seen: 2026-09-04
- Last-Seen: 2026-09-04

### Resolution
- **Resolved**: 2026-09-04
- **Notes**: 真实项目 19 个节点重新计算后重叠数为 0。

---

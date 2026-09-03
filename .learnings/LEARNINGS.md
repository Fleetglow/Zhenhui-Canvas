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

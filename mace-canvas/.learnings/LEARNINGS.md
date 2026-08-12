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

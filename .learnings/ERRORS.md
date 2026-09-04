# Errors

## [ERR-20260806-001] 启动服务命令

- 原因：Bash 双引号先展开 PowerShell 变量 `$p`，导致 PowerShell 收到不完整表达式。
- 修复：用 Bash 单引号包住 PowerShell 脚本，再执行 `Start-Process`。
- 结果：服务成功启动，前端和后端健康检查均返回 `200`。

## [ERR-20260831-001] todo 更新调用

- 原因：更新待办时误传入了无效的任务 ID。
- 修复：后续使用实际创建的数字任务 ID。
- 结果：未影响代码或用户数据。

## [ERR-20260901-001] pi-subagents 子任务启动

- 原因：子进程加载 `C:\Users\Administrator\.pi\agent\extensions\mcp.ts` 失败，报错 `The "file" argument must be of type string. Received undefined`。
- 修复：不重试子任务，改用主线程 CodeGraph 和源码检查完成架构梳理。
- 结果：三个只读 scout/oracle 均未执行，仓库代码未受影响。

## [ERR-20260901-002] 前端验收命令目录

- 原因：验收命令未先进入 `frontend`，导致 Node 和 npm 从仓库根目录查找文件。
- 修复：命令显式使用 `cd frontend && ...`。
- 结果：2026-09-03 再次发生；使用 `cd frontend && node --check src/NodeManager.js` 重跑通过。
- 复发次数：2

## [ERR-20260901-003] 应用启动解释器

- 原因：Bash 中的 `python` 指向 WorkBuddy Python 3.13，未安装 `httpx`，后端启动失败。
- 修复：按 `run.bat` 的优先级使用 `py -3 run.py`；`py -3` 的 Python 3.14 已包含 `httpx` 和 `fastapi`。
- 结果：前端曾单独启动，API 代理返回连接拒绝；需要用正确解释器重启完整应用。

## [ERR-20260901-004] 移动视口浏览器验收

- 原因：当前 `agent_browser` schema 将互斥输入模式全部标为必填，填充占位字段会触发未使用模式的参数校验。
- 修复：停止重试，使用 `browser_open`、`browser_run`、`browser_act` 完成桌面视口验收。
- 结果：桌面截图与布局检查完成；未取得移动视口截图。

## [ERR-20260901-005] Bash 被错误路由到 hypa

- 原因：本轮加载 context-mode 后，普通 Bash 命令被路由为 `hypa`，但 Git Bash 环境中没有可执行的 `hypa` 命令。
- 修复：停止重复调用 Bash，改用 LSP 诊断和文件级工具；测试与构建等待用户授权后在新执行上下文运行。
- 结果：不影响源码修改；当前无法通过 Bash 执行浏览器启动、测试和构建命令。

## [ERR-20260901-006] 无扩展验证子进程仍加载 MCP

- 原因：即使子任务配置 `extensions: []`，运行时仍加载用户级 `mcp.ts`，并因 `HTTP 406: Not Acceptable` 在启动前失败。
- 修复：停止重试子进程，继续使用主线程 LSP、结构诊断与 Figma 对照；命令行验收留待 Bash/Hypa 环境恢复。
- 结果：子进程未执行验证命令，未修改项目文件。

## [ERR-20260903-001] CodeGraph CLI 不可用

**Logged**: 2026-09-03T16:22:53+08:00
**Priority**: medium
**Status**: pending
**Area**: infra

### Summary
仓库存在 `.codegraph/`，但当前 Git Bash 的 `PATH` 中没有 `codegraph`。

### Error
```
/usr/bin/bash: line 1: codegraph: command not found
```

### Context
- 命令：`codegraph explore "..."`
- 环境：`D:/AI/ZhenHui Canvas`

### Suggested Fix
安装 CodeGraph CLI 或将其可执行文件加入 `PATH`；不可用时改用只读 `rg` 与源码检查。

### Metadata
- Reproducible: yes
- Related Files: .codegraph/

---

## [ERR-20260904-001] test_working_directory

**Logged**: 2026-09-04T11:00:00+08:00
**Priority**: low
**Status**: resolved
**Area**: tests

### Summary
从仓库根目录执行前端脚本时遗漏 `frontend` 工作目录，导致模块路径错误。

### Error
```
Error: Cannot find module 'D:\AI\ZhenHui Canvas\scripts\check-project-sync-selection.mjs'
```

### Context
- 命令：`node scripts/check-project-sync-selection.mjs`
- 环境：`D:/AI/ZhenHui Canvas`

### Suggested Fix
在命令中显式执行 `cd frontend && node scripts/check-project-sync-selection.mjs`。

### Metadata
- Reproducible: yes
- Related Files: frontend/scripts/check-project-sync-selection.mjs

### Resolution
- **Resolved**: 2026-09-04T11:01:00+08:00
- **Notes**: 使用正确工作目录后，回归测试按预期命中行为断言。

---

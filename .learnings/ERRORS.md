# Errors

## [ERR-20260806-001] 启动服务命令

- 原因：Bash 双引号先展开 PowerShell 变量 `$p`，导致 PowerShell 收到不完整表达式。
- 修复：用 Bash 单引号包住 PowerShell 脚本，再执行 `Start-Process`。
- 结果：服务成功启动，前端和后端健康检查均返回 `200`。

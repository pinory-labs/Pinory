# 插件安全审查

用户说“安全扫描”“检查风险”“AI 分析”等表达时，在 inspect 请求中传 `security.scan=true` 或 `security.aiAnalysis=true`；AI 分析会自动要求基础扫描。

## 必须检查

- 凭据、Token、Cookie、代理认证信息及秘密持久化。
- `.ssh`、`.aws`、`.config`、`MEMORY.md`、`IDENTITY.md` 等敏感路径。
- Base64 解码、`eval`、`exec`、动态代码和提权命令。
- `curl`、`wget`、`fetch`、`axios`、WebSocket、直接 IP 和数据外传。
- 浏览器会话、系统路径、工作区外文件修改和额外依赖安装。
- manifest 权限、运行入口、安装脚本和路径越界风险。

## 决策

inspect 返回 `security.scanId`、`security.scan.verdict` 和 `security.scan.findings` 后，先向用户展示简短风险摘要，包含来源、下载量或更新时间、文件数量、红旗项、权限范围和最终风险等级。

- `verdict=pass`：仍需用户确认安装目标与作用域。
- `verdict=warn`：只有用户明确确认后，install 才能传 `confirmSecurityWarnings=true`。
- `verdict=block`：停止安装。

启用 AI 分析时，基于扫描证据给出简短结论，并在 install 请求中传 `aiReviewSummary` 和 `aiReviewVerdict`。不要把没有证据的猜测写成确定风险。

# scripts 目录

这里放 Pinory 的启动、依赖准备、构建、打包和维护脚本。

规则：

- 脚本只能默认读写 `F:\PiAgentUI` 下面的目录。
- 不默认读取任何外部旧安装目录或旧数据目录。
- 如果以后需要导入旧数据，必须做成显式导入脚本。
- 启动脚本优先使用 `runtime\` 里的绿色运行时。
- 测试入口是 `pnpm test`（`tests/run.mjs`）；验证、基准测量和测试夹具放在 `tests`，不混入此目录。
- Windows 发布包只保留启动、停止需要的 `stop-pinory.ps1`，不整目录复制开发脚本。

`build-apps.mjs` 构建 App UI，`build-windows-job.mjs` 编译 Core 的 Windows 原生组件，`package-app.mjs` 打包单个 App。`pinory-cli.mjs` 提供本机和 SSH 远程运维，命令及退出码见[运维手册](../docs/public/cli.zh-CN.md)。

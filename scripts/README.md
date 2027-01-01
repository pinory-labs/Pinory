# scripts 目录

这里放 Pinory 的启动、依赖准备、构建、打包和维护脚本。

规则：

- 脚本默认在当前 Pinory 源码树及其运行目录工作。
- 不默认读取任何外部旧安装目录或旧数据目录。
- 如果以后需要导入旧数据，必须做成显式导入脚本。
- 启动脚本优先使用 `runtime\` 里的绿色运行时。
- 测试入口是 `pnpm test`（`tests/run.mjs`）；验证、基准测量和测试夹具放在 `tests`，不混入此目录。
- 发行包按目标平台收录 CLI、启动与停止所需脚本。

`build-apps.mjs` 构建 App UI，`build-windows-job.mjs` 编译 Core 的 Windows 原生组件，`package-app.mjs` 打包单个 [App 或插件](../docs/public/apps.zh-CN.md)。`package-theme.mjs` 打包[工作区主题](../docs/public/workspace-themes.zh-CN.md)，`--examples` 同步三个可安装样例、JSON Schema 和开发源码包 `author-kit.zip`。主题作者 SDK 位于 `sdk/theme/`；修改它后重新生成并运行 `node scripts/check-docs.mjs` 校验接口声明、双语文档和源码包。App 和插件的运行合同仍由 `resources/extension-runtime/` 提供，并由对应文档说明其公开入口。`build-themes.mjs` 将每个内置主题的入口、样式、依赖和许可生成独立的 `main.js` 和 `main.css`，Vite 开发和构建时自动执行。`pinory-cli.mjs` 提供本机和 SSH 远程运维，命令及退出码见[运维手册](../docs/public/cli.zh-CN.md)。

Docker x64 发布包使用根目录 `Dockerfile` 构建并验证镜像。在 Linux 构建机用 `docker buildx build --platform linux/amd64 --load -t pinory:release .` 构建，核对镜像来源和启动结果后，执行 `bash scripts/export-docker-archive.sh pinory:release <新目录>` 组装待压缩的发布目录。导出脚本不重新构建、启动或部署镜像，也不向包中另放宿主 Node。

`build-native-binary.mjs` 用 Go 1.25+ 构建浏览器文件传输的原生适配器。源码测试先运行 `node scripts/build-native-binary.mjs win32 x64`（或在 Mac 上使用 `darwin arm64`），再运行 `node --experimental-strip-types --test app/core/workspace-binary-files.test.ts app/server/app-binary-file.integration.test.ts`。可用 `PINORY_GO` 指定 Pinory 已准备的 Go。默认写入 `build/`，在会清理该目录的服务端构建之后执行。Windows 发布只打包目标系统的可执行文件，不带 Go；macOS 适配器交叉编译不替代 APFS 真机验收。

# 商城扩展的 Linux 运行依赖

[English](marketplace-offline-dependencies.md) · **简体中文**

应用、插件和 Skill 可以只支持本机，也可以支持隔离系统。发布时，在「本机运行」勾选支持的系统（Windows、macOS、Linux）；支持隔离运行的扩展另勾「隔离系统」。四项可独立多选。

- **只选本机**：可以上架，不要求 Linux 离线依赖。例如 Windows C 盘清理工具只勾「Windows」；即使宿主是 Windows，隔离系统也不能安装它。
- **勾选隔离系统**：包中必须带齐所声明 CPU 架构需要的 Linux 运行依赖。没有第三方依赖的脚本或界面无需制作空依赖包。只勾本机运行的「Linux」不会触发隔离要求。
- **同时支持**：例如选择「macOS」和「隔离系统」，不会因此支持 Linux 本机。若架构或必需运行环境不同，用「添加另一种可用环境」分别填写。本机依赖仍按本机规则准备。

主题使用自己的发布规范。

使用者只需要从商城下载安装。Linux 隔离系统第一次使用扩展时，会从包内校验和安装运行依赖；失败不会改去访问公共包源。再次打开复用项目依赖。Windows 上的 Linux 隔离系统同样遵守此规则。本机模式保留按本机平台、权限和锁文件准备依赖的流程。运行解释器由 Pinory 管理；数据库连接、密码和业务数据不进扩展包。

## 作者如何打包

- **Node**：在扩展根目录提供 `package.json` 和 `package-lock.json`（npm v2/v3）。在 Pinory 源码目录运行 `node scripts/bundle-linux-dependencies.mjs "<扩展目录>" x64 arm64`，只列出实际支持的架构。脚本验证 SHA-512，将包含间接依赖的发行文件放入扩展的 `vendor/npm/`。平台无关的相同文件只保存一次，不复制开发机的 `node_modules`。构包可设置 `PINORY_BUNDLE_NPM_REGISTRY` 使用 HTTPS 镜像，或通过 `NPM_CONFIG_CACHE` 复用 npm 内容缓存。锁文件直接引用本机目录、Git 或需要安装脚本临时编译的模块，应先构建成可离线运行的成品。发布流程不会运行依赖的安装脚本。
- **Python**：在声明的 `environment.dependencies.lockFiles` 中给每个目标选择锁文件，逐项列出 `包名==版本 --hash=sha256:摘要`，包含间接依赖。将完整 wheel 集放入 `vendor/linux-x64/`、`vendor/linux-arm64/` 等实际支持的目录。可以在目标 Linux 构建环境使用 `python -m pip download --only-binary=:all: --require-hashes -r requirements.lock -d vendor/linux-x64`。发布用锁文件不接受 URL、嵌套引用或额外包源。隔离端用对应解释器安装，再做 `pip check`。
- **其他语言和原生程序**：把目标 Linux 的成品和运行时需要的库随包发布。比如 C# 应提交 `dotnet publish` 的产物，不在用户第一次打开时运行 NuGet 还原。具体框架版本仍按[运行环境规范](runtime-environments.zh-CN.md)声明。

发布隔离版时，在「隔离运行」勾选「隔离系统」，在「CPU 与运行环境」限定已验证的架构；不限定表示支持所有架构。商城校验清单、锁文件和离线文件的摘要；安装前宿主还会检查项目运行环境。上述静态检查不能替代作者在目标 Linux 的空项目中禁用外部网络后实际打开入口，特别是 Python ABI、系统动态库和延迟加载的模块。需要连接数据库或外部服务的业务功能按正常方式另行配置与授权。

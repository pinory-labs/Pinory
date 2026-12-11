# 安装包与更新

[English](releasing.md) · **简体中文**

## 下载 Pinory

从 [Pinory 最新发行版](https://github.com/pinory-labs/Pinory/releases/latest)下载对应平台的安装包和 `SHA256SUMS`。需要指定版本时，在[发行历史](https://github.com/pinory-labs/Pinory/releases)选择对应标签。仓库处于私有状态时，请用有读取权限的 GitHub 账号登录。

解压前，将下载包的 SHA-256 与 `SHA256SUMS` 中同名文件的校验值比对。Windows PowerShell 使用 `Get-FileHash`，Linux 使用 `sha256sum`，macOS 使用 `shasum -a 256`。

## 从下载的发行包安装

把整个包解压到一个可以写入、打算长期保留的目录。各包均带 Node 运行时。

| 安装包 | 首次使用 |
| --- | --- |
| Windows x64 ZIP | 双击 `Pinory.exe`，服务在后台启动，就绪后打开浏览器。要在任意目录使用 `pinory` 命令，在解压目录执行一次 `powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`，再打开新终端。 |
| Linux x64 tar.gz | 用 `tar -xzf` 解压，进入目录运行 `./install.sh`。 |
| macOS tar.gz | Apple 芯片选 `arm64`，Intel 芯片选 `x64`。解压后在该目录运行 `./install.sh`。 |
| Docker x64 tar.gz | 宿主机需要安装 Docker 和 Compose。解压后，Windows 运行包内的 `install.ps1`，Linux 或 macOS 运行 `./install.sh`。首次 `pinory start` 会导入包内的 `linux/amd64` 镜像。 |

运行 `pinory start` 后打开 `http://127.0.0.1:30143`。用 `pinory status` 查看是否就绪，`pinory logs --follow` 实时查看输出，`pinory restart` 重启，`pinory stop` 停止。Docker 的这些命令在容器外执行。Linux 和 macOS 默认把命令安装到 `~/.local/bin`。如果该目录不在 PATH 中，执行 `export PATH="$HOME/.local/bin:$PATH"`，并把这行加入 shell 配置。也可以直接从解压目录执行 `./scripts/pinory` 或 `.\scripts\pinory.cmd`。详见 [CLI 手册](cli.zh-CN.md)。

## 更新

更新前确认使用中的用户数据目录（默认为安装目录下的 `userdata/`，也可通过 `PINORY_HOME` 指定）。替换程序文件时保留该目录、原项目目录及需要复用的 `runtime/`。如果解压到新目录且仍要沿用原数据，启动前应指向原用户数据根目录。目录里存放什么，参见[目录规范](directories.zh-CN.md)。

## Docker 安装包与镜像

包内的 Compose 服务将 `./userdata` 挂到 `/data`，将 `./runtime-data` 挂到 `/app/runtime`。升级前先停止旧版本，保留原 Compose 项目名、挂载、端口和部署设置。如果移动了安装目录，重新注册一次 CLI。每个同时运行的宿主应使用各自的控制数据库。

在 NAS 上更新前，确认更新目标及其用户数据挂载。更新器只替换目标 Pinory 服务，保留配置和数据，在就绪检查失败时恢复旧版本。旧镜像清理不删除容器、数据卷或项目文件。参见 [Docker 部署](docker.zh-CN.md)。

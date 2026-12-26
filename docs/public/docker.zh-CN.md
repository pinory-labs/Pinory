# Linux 和 Docker 部署

[English](docker.md) · **简体中文**

本页说明 Linux 与容器部署、数据挂载、运行环境和执行边界。源码启动流程见[启动与运行](startup-runtime.zh-CN.md)。

这里的 Docker 部署指把 Pinory 服务本身部署到容器。Windows 桌面版的“项目隔离”在 WSL 2 中由 Pinory 准备 Docker Engine，不需要 Docker Desktop；配置和复用规则见 [沙箱接入](sandbox-adapters.zh-CN.md)。这两种部署用途不要混为同一个设置。

## Docker 镜像源

默认镜像在 `docker-compose.yml` 内为：

- `docker.m.daocloud.io/library/node:22-bookworm-slim`

启动：

```bash
docker compose up --build
```

如果想切回官方 Docker Hub 或其他镜像仓库：

```bash
PINORY_DOCKER_NODE_IMAGE=node:22-bookworm-slim docker compose up --build
```

PowerShell：

```powershell
$env:PINORY_DOCKER_NODE_IMAGE = "node:22-bookworm-slim"
docker compose up --build
```

镜像的 Debian 软件包默认使用清华镜像，apt 下载设置有限重试和超时。镜像的系统 Python 用于 Linux 项目配额，不是扩展的 Python。扩展语言环境和私有依赖按[运行环境规则](runtime-environments.zh-CN.md)准备。覆盖 Debian 镜像源：

```powershell
$env:PINORY_DOCKER_DEBIAN_MIRROR = "http://deb.debian.org/debian"
$env:PINORY_DOCKER_DEBIAN_SECURITY_MIRROR = "http://deb.debian.org/debian-security"
docker compose up --build
```

远程维护建议在运维人员的机器上使用运维 CLI。CLI 使用目标机现有的 SSH 账号，只执行固定的 Compose 或 systemd 操作，不接受任意远程 shell 命令：

```bash
pinory --remote admin@nas --remote-root /srv/pinory status --json
pinory --remote admin@nas --remote-root /srv/pinory doctor
pinory --remote admin@nas --remote-root /srv/pinory logs --follow
pinory --remote admin@nas --remote-root /srv/pinory restart
```

SSH 账号必须已经有权在该目录执行 Docker Compose。`status` 和 `doctor` 只做有界检查，不扫描项目或扩展数据。`logs` 可能包含供应商诊断信息或用户输入，请按敏感运维输出保护。完整命令说明见[运维 CLI](cli.zh-CN.md)。

## 项目隔离 Runner 的镜像准备

如果 Pinory 主服务已经把 Linux 宿主根目录挂载到 `/host`，在 Compose 的环境变量里设置
`DOCKER_HOST: unix:///host/run/docker.sock`，删除单独的
`/var/run/docker.sock:/var/run/docker.sock` 挂载，再重建一次 Pinory 容器使配置生效。
这样 Docker 服务恢复后，Pinory 的下一次容器操作就能连接到当前的套接字。
Docker 停机期间仍不能管理隔离环境；此设置也不能保住 Docker 自己停止的容器。
这个连接仅供受信任的 Pinory 主服务使用，不要把宿主根目录或 Docker 套接字暴露给项目容器。

主服务镜像与项目隔离镜像是两个独立镜像。项目隔离默认使用 `pinory-security-runner:supervisor-v6`；本地已有符合 Supervisor 合同的镜像时直接复用，不访问镜像仓库。首次准备或镜像缺失时才构建。v6包含SquashFS、rclone/FUSE及可信执行所有者来源视图，普通任务仍无挂载管理能力，见[文件来源](file-sources.zh-CN.md)。

更新 Pinory 后，如要让已有项目使用新版的 Bot 工具入口，可用新版源码构建带新标签的项目隔离镜像，并在「设置 → 权限」选用该标签。项目正在运行的任务会先结束，再切换容器。继续使用旧镜像时，Bot 仍可运行。

Runner 的 Node 和 Debian 基础镜像默认通过 `docker.m.daocloud.io/library/` 获取，Debian 软件包默认使用清华源。自动构建同样读取 `PINORY_DOCKER_NODE_IMAGE`、`PINORY_DOCKER_DEBIAN_MIRROR`、`PINORY_DOCKER_DEBIAN_SECURITY_MIRROR`，另可用 `PINORY_DOCKER_RUNNER_BASE_IMAGE` 指定 Debian 基础镜像。设置这些变量后重启 Pinory，使准备环境和任务启动使用相同配置；自定义完整 Runner 镜像仍通过隔离环境设置指定。

文件协议组件在 Runner 镜像构建阶段准备，固定 rclone v1.76.0，构建标识为 `v1.76.0-pinory.1`。构建阶段使用 Go 镜像，最终 Runner 只带二进制和许可文件；应用使用已准备镜像时不下载或编译组件。首次构建需要额外构建空间。`PINORY_DOCKER_FILE_PROTOCOL_BUILDER_IMAGE` 可覆盖 Go 构建镜像，`PINORY_DOCKER_GO_PROXY` 可覆盖构建用 Go 模块代理；这两个参数属于镜像构建环境变量。

基础镜像拉取失败与项目任务的网络权限无关：下载由容器引擎执行，任务禁网权限保持不变。Node/Python 等执行环境继续从安装级 `runtime` 挂载，扩展依赖使用项目 `.pi/dependencies` 目录。

## 查看与清理项目存储

打开「设置 → 项目存储」即可查看当前项目中各类文件占用的空间，不需要接入账号系统。分类按文件大小汇总，Bot 私有数据只显示合计。

工作目录中的普通文件统一计入「项目文件」，包括聊天上传到 `Attachments/` 的文件。宿主只对项目根目录下的 `.pi/` 识别专用目录和文件。

打开页面时先显示上次统计及其时间。首次打开或记录已超过六小时才会在后台重新统计；整理完大文件后可手动更新，两次统计至少间隔五分钟。关闭页面不影响正在进行的统计，也不需要保持页面打开才能保存结果。

展开一个扩展或主题，可以看到它在**当前项目**占用的空间：

| 项目 | 计入的内容 | 如何释放 |
| --- | --- | --- |
| 程序本体 | 安装在项目里的程序，包括随包交付的库。内置、全局和宿主主题库中的本体不计入项目用量。 | 到扩展或主题管理中卸载；存储页不删除本体。 |
| 项目数据 | 这个包在项目里保存的记录、文件或主题布局。 | 「清除数据」会永久删除本项目的这份数据，不影响其他项目。 |
| 项目依赖 | 宿主为这个扩展单独安装的库、缓存，以及缺少所需版本时为它单独准备的运行环境。共享 `runtime` 不计入。依赖清理无需启动容器服务。 | 「清理依赖」保留业务数据；下次使用可能需要联网重新准备。 |

只有本机所有者或项目所有者可以确认清理，普通项目成员可以查看。清理完成后重新统计；若隔离环境不可用，页面会提示依赖统计不完整。未匹配目录规则或无法确定包归属的内容单列为「未识别的项目数据」，不自动清除。

符合旧版命名规则的会话图片和安全审计日志计入「其他」。宿主不会自动删除它们，也不允许通过受管文件接口向这些旧位置写入新数据。

## 隔离项目的 CPU 和内存

要对来源 Agent 与 Bot 合计限制 CPU 和内存，Pinory 需能管理本机 Docker 使用的 systemd cgroup v2（Windows 可通过运行 Docker 的 WSL 发行版）。单有 Docker 套接字不代表拥有这个能力。不满足条件时不能确认共享上限。各项目共享实际资源；在支持的环境中，项目容器的内存总量另受本实例的保护线约束：达到主机内存的 85% 时限制新工作，90% 为硬上限。主机可用内存低于 5% 也会暂缓接入新任务。

## WSL 内 Docker 权限

如果出现 `permission denied while trying to connect to the docker API`，说明当前 WSL 用户不在 docker 组。可先用 root 验证：

```bash
wsl -d Ubuntu -u root -e sh -lc "cd /mnt/f/Pinory && docker compose up --build"
```

打包脚本只在显式设置 `PINORY_WSL_EXE` 时使用 WSL。不要让脚本自动猜测系统里的 WSL 入口：

```powershell
$env:PINORY_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
```

## 容器路径

```text
/app   应用内容（build/dist/resources/node_modules/scripts）
/data  用户数据，对应 PINORY_HOME
/app/runtime  共享运行组件，对应 PINORY_RUNTIME_DIR，挂载与 userdata 同级的 runtime 目录
```

源码根目录的 `docker-compose.yml` 是开发/验证用配置，默认将宿主机 `./docker-data/userdata` 映射到容器 `/data`。它与 Windows 本机运行的 Core 是两套安装，不能共用同一用户数据目录：控制数据库中的项目路径属于各自的宿主系统。宿主 Core 在 Windows 上运行、项目工具进入 Linux Runner 的正常隔离方式不受此限制，路径由统一映射器转换。

发布包里的 `docker-compose.yml` 将解压目录下的 `./userdata` 映射到 `/data`，将同级 `./runtime` 映射到 `/app/runtime`。源码配置对应 `./docker-data/userdata` 和 `./docker-data/runtime`。

## Linux 系统运行

Linux 或服务器环境与 Windows 共用运行环境规则。直接从源码启动时，需要预先提供用于启动的 Node；以下命令假设已将它加入 PATH：

```bash
export PINORY_HOME="${PINORY_HOME:-./userdata}"
export COREPACK_HOME="$PINORY_HOME/.pi/cache/corepack"
node scripts/pnpm.mjs install --frozen-lockfile --ignore-scripts
node scripts/pnpm.mjs run build
PINORY_HOME=/data PINORY_HOST=0.0.0.0 PINORY_PORT=30143 \
  node build/server/server.js
```

`PINORY_HOST=0.0.0.0` 允许局域网或容器端口访问。只允许本机访问时使用默认 `127.0.0.1`。

默认安装可直接用 `http://NAS的IP:30143/`、`http://fnos:30143/` 等局域网设备名访问，也支持 `.local` 和 `.home.arpa` 名称。容器内主机名与 NAS 名称不同不会导致拦截。自定义公网域名需加入 `/data/.pi/settings.json` 的 `pinory.web.allowedHosts`；明确关闭 `allowLocalHosts` 或设置 `deniedHosts` 时仍按该规则限制。完整配置见 [启动和运行时](startup-runtime.zh-CN.md)。

## 运行时边界

Pinory core 只设置通用运行环境：

```text
HOME
USERPROFILE
PI_CODING_AGENT_DIR
PI_CODING_AGENT_SESSION_DIR
PI_PACKAGE_DIR
PINORY_RESOURCES_DIR
PI_OFFLINE
PI_SKIP_VERSION_CHECK
```

Pinory 主服务镜像包含 Node.js 来启动 Core。启动时如果共享 `runtime` 里没有同一版本，会注册镜像里的 Node 和 npm，供内置应用和隔离 Worker 离线复用。主服务镜像只带 Docker 客户端和 Buildx，通过宿主机的 Docker 服务构建和运行隔离环境。Docker/Podman Runner 不另带 Node，隔离 Worker 与扩展所用的 Node、Python 等环境从共享 `runtime` 挂载，`rg` 和 `fd` 也按需准备。Runner 同时挂载 `runtime/commands`，并以非登录 Shell 启动 Agent 命令，确保受管 `PATH` 生效。扩展依赖仍按扩展隔离，规则见 [多语言运行环境](runtime-environments.zh-CN.md)。更新镜像时保留运行组件和用户数据的挂载。

项目 Git 审查继续使用镜像中的 Git。远程桌面保留显示库和字体，并从 Debian 包提取 `xfsettingsd` 及默认配置，不安装无关的邮件辅助工具。

内置浏览器在 Linux x64/Docker 中使用 fingerprint-chromium 时，首次确认安装会将校验后的固定版本写入 `/app/runtime/browsers/fingerprint-chromium/150.0.7871.186/linux-x64`。严格 Runner 只读挂载安装级运行组件，Profile 使用可写的扩展数据层，不在项目中另建 runtime。没有显示服务时省略 `headed` 保持无头；显式 `headed=true` 按 Pinory Browser Display 启动会话独立的 TigerVNC/Xfce，无需物理屏幕。容器内受 Runner 管理的 Chromium 使用 `--no-sandbox`，执行边界由外层容器提供；不能由此宣称 Chromium 自身 sandbox 已启用。

浏览器启动前会验证继承临时目录创建的 `0700` 测试目录没有 group/other 权限位。NAS 挂载或 ACL 将权限扩展为 `0705` 时，仅 Chromium 子进程的 `TMPDIR`、`TEMP`、`TMP` 自动切换到 `/tmp/pinory-browser-<uid>`；Pinory、Agent、Skill 和其他插件仍使用 `/data/runtime-home/Temp`。可通过 `PINORY_BROWSER_TMP_DIR` 指定其他浏览器专用目录，但目录无法保持严格权限时启动会明确失败。Profile 不会移到 `/tmp`。

普通后台浏览器任务不启动桌面。新的 Dockerfile 包含 TigerVNC 和最小 Xfce 依赖，noVNC 是网页依赖且按需加载；更新旧部署需要重新构建镜像。反向代理透传 App `/api/apps/view/<connectionId>/_api/browser/display` 的 WebSocket，RFB 使用私有 Unix socket 和 Worker 隧道，不开放额外 VNC 端口。配置及排错见 [browser.md](browser.zh-CN.md)。

镜像默认入口启动 Pinory 服务器；传入命令时直接执行该命令，不创建服务器数据目录。例如 `docker run --rm pinory:local node --version` 应输出版本后退出。严格 Runner 需要这一行为来启动 Worker，不能把 Worker 命令误当作启动整个服务器。执行边界还取决于 Runner 的只读挂载、网络和 UID 配置；镜像包含桌面依赖本身不提供隔离。

通过外部反向代理访问 noVNC 时，需要验证 WebSocket 持续连接、窗口接管、重连与交还。Compose 的 `privileged`、host PID 和宿主挂载会影响外层隔离，不能因为浏览器运行在容器内就认定整个应用具有严格隔离。实际执行边界见 [安全与隔离](security.zh-CN.md)。

Docker 镜像会直接安装 `fd` 和 `ripgrep`，保证 Pinory 的基础搜索能力可用，不依赖启动时联网下载。

项目明确允许联网时，Runner 默认使用 Pinory 安装级受管 bridge 或管理员创建的 Docker/Podman 网络，并可附加 DNS 服务器；受管 bridge 会关闭容器间直连，不为每个项目单独占用 Docker 子网。项目禁网约束仍由 Supervisor 强制使用 none。权限页可填写 hostname:port 测试地址，检测会在实际网络配置下验证名称解析和 TCP 连通。配置为 host 网络时容器共享宿主网络，Runner 不再传 DNS 覆盖。

## 记忆插件

Docker 镜像内置 `pinory-memory`，使用共享 Node、Markdown 事实文件和 SQLite 历史索引，无需 Python、独立 MCP 或任务 App。

Windows 包采用相同插件。设置、梦境整理和待确认变更都在插件设置面板管理；项目服务停止时暂停调度。详见[长期记忆](memory.zh-CN.md)。

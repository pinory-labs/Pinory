# Linux 和 Docker 部署

Pinory 核心仍以 `@earendil-works/pi-coding-agent` 为基础。这里讨论的是部署层，不是把核心能力下掉。

## Docker 镜像源

默认镜像在 `docker-compose.yml` 内为：

- `docker.m.daocloud.io/node:22-bookworm-slim`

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

镜像内的 Debian 和 Python 依赖默认使用清华镜像，并为 `apt`、`pip` 设置有限重试和连接超时，避免构建长期卡在下载阶段。需要覆盖时设置：

```powershell
$env:PINORY_DOCKER_DEBIAN_MIRROR = "http://deb.debian.org/debian"
$env:PINORY_DOCKER_DEBIAN_SECURITY_MIRROR = "http://deb.debian.org/debian-security"
$env:PINORY_DOCKER_PIP_INDEX_URL = "https://pypi.org/simple"
docker compose up --build
```

## WSL 内 Docker 权限

如果出现 `permission denied while trying to connect to the docker API`，说明当前 WSL 用户不在 docker 组。可先用 root 验证：

```bash
wsl -d Ubuntu -u root -e sh -lc "cd /mnt/f/PiAgentUI && docker compose up --build"
```

打包脚本只在显式设置 `PINORY_WSL_EXE` 时使用 WSL。不要让脚本自动猜测系统里的 WSL 入口：

```powershell
$env:PINORY_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
```

## 容器路径

```text
/app   应用内容（build/dist/resources/node_modules/scripts）
/data  用户数据，对应 PINORY_HOME
/data/runtime  安装级、可重新下载的运行组件，对应 PINORY_RUNTIME_DIR
```

源码根目录的 `docker-compose.yml` 是开发/验证用配置，默认将宿主机 `./docker-data/userdata` 映射到容器 `/data`。不要把 Windows 本机运行用的 `./userdata` 挂进 Linux/WSL/Docker 运行态，否则 Linux 会把 Windows 路径当作普通字符串规范化，污染 `projects.json`。

发布包里的 `docker-compose.yml` 是安装用配置，仍然将解压目录下的 `./userdata` 映射到容器 `/data`。迁移 Docker 安装时优先备份发布包解压目录里的 `userdata`。

## Linux 系统运行

Linux 或服务器环境建议使用系统 Node/Git/Python：

```bash
corepack enable
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
PINORY_HOME=/data PINORY_HOST=0.0.0.0 PINORY_PORT=30143 \
  node build/server/server.js
```

`PINORY_HOST=0.0.0.0` 允许局域网或容器端口访问。只允许本机访问时使用默认 `127.0.0.1`。

默认安装可直接用 `http://NAS的IP:30143/`、`http://fnos:30143/` 等局域网设备名访问，也支持 `.local` 和 `.home.arpa` 名称。容器内主机名与 NAS 名称不同不会导致拦截。自定义公网域名需加入 `/data/.pi/settings.json` 的 `pinory.web.allowedHosts`；明确关闭 `allowLocalHosts` 或设置 `deniedHosts` 时仍按该规则限制。完整配置见 [启动和运行时](startup-runtime.md)。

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

core 只把实际存在的 `runtime/node`、`runtime/git`、`runtime/python` 放到 `PATH` 前面。Linux/Docker 镜像不携带这些便携目录，因此仍由系统环境或镜像提供 Node、Git 和 Python。

内置浏览器在 Linux x64/Docker 中使用 fingerprint-chromium 时，首次确认安装会将校验后的固定版本写入 `/data/runtime/browsers/fingerprint-chromium`。严格 Runner 则使用当前项目可写数据目录中的 runtime。没有显示服务时省略 `headed` 保持无头；显式 `headed=true` 按 Hermes launcher 启动会话独立的 TigerVNC/Xfce，无需物理屏幕。容器内受 Runner 管理的 Chromium 使用 `--no-sandbox`，执行边界由外层容器提供；不能由此宣称 Chromium 自身 sandbox 已启用。

浏览器启动前会验证继承临时目录创建的 `0700` 测试目录没有 group/other 权限位。NAS 挂载或 ACL 将权限扩展为 `0705` 时，仅 Chromium 子进程的 `TMPDIR`、`TEMP`、`TMP` 自动切换到 `/tmp/pi-browser-automation-<uid>`；Pinory、Agent、Skill 和其他插件仍使用 `/data/runtime-home/Temp`。可通过 `PI_BROWSER_AUTOMATION_TMP_DIR` 指定其他浏览器专用目录，但目录无法保持严格权限时启动会明确失败。Profile 不会移到 `/tmp`。

普通后台浏览器任务不启动桌面。新的 Dockerfile 包含 TigerVNC 和最小 Xfce 依赖，noVNC 是网页依赖且按需加载；更新旧部署需要重新构建镜像。反向代理透传同源 `/api/display/ws` 的 WebSocket，RFB 使用私有 Unix socket 和 Worker 隧道，不开放额外 VNC 端口。配置及排错见 [browser.md](browser.md)。

镜像默认入口启动 Pinory 服务器；传入命令时直接执行该命令，不创建服务器数据目录。例如 `docker run --rm pinory:local node --version` 应输出版本后退出。严格 Runner 需要这一行为来启动 Worker，不能把 Worker 命令误当作启动整个服务器。执行边界还取决于 Runner 的只读挂载、网络和 UID 配置；镜像包含桌面依赖本身不提供隔离。

2026-10-06 已在 WSL Docker 和 NAS 独立测试容器验证 fingerprint-chromium 150.0.7871.186 的真实网页 → noVNC → WebSocket → Worker → Xvnc，包括持续连接、两窗口接管、旧窗口重连及交还。NAS 测试通过 SSH 通道访问，未证明用户所有外部反向代理均已正确配置。既有 NAS Compose 的 privileged、host PID 和宿主挂载属于原部署设置，不能据此宣称 NAS 应用外层具有严格隔离。详细发布证据见 [实施报告](../reports/browser-core-service-implementation-2026-10-06.md)。

Docker 镜像会直接安装 `fd` 和 `ripgrep`，保证 Pinory 的基础搜索能力可用，不依赖启动时联网下载。

## MemPalace

Docker 镜像会把 `mempalace` 安装到系统 Python 环境。MemPalace 插件在 Linux/Docker 下默认执行 `python3 resources/extensions/mempalace/launcher.py cli`，不需要 core 写死命令路径。

Windows normal release 可以随内置 MemPalace 插件携带 `resources/extensions/mempalace/vendor` 作为插件依赖，但 Python 解释器属于 `runtime/python` 或系统 PATH。Docker 镜像不使用这份 vendor，而是在镜像内安装 `mempalace` 并走 PATH。需要覆盖时，在插件配置 `plugins.entries.mempalace.config.command` 里指定可执行文件。

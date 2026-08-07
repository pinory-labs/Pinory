# Linux 和 Docker 部署

PiAgentUI 核心仍以 `@earendil-works/pi-coding-agent` 为基础。这里讨论的是部署层，不是把核心能力下掉。

## Docker 镜像源

默认镜像在 `docker-compose.yml` 内为：

- `docker.m.daocloud.io/node:22-bookworm-slim`

启动：

```bash
docker compose up --build
```

如果想切回官方 Docker Hub 或其他镜像仓库：

```bash
PIAGENTUI_DOCKER_NODE_IMAGE=node:22-bookworm-slim docker compose up --build
```

PowerShell：

```powershell
$env:PIAGENTUI_DOCKER_NODE_IMAGE = "node:22-bookworm-slim"
docker compose up --build
```

镜像内的 Debian 和 Python 依赖默认使用清华镜像，并为 `apt`、`pip` 设置有限重试和连接超时，避免构建长期卡在下载阶段。需要覆盖时设置：

```powershell
$env:PIAGENTUI_DOCKER_DEBIAN_MIRROR = "http://deb.debian.org/debian"
$env:PIAGENTUI_DOCKER_DEBIAN_SECURITY_MIRROR = "http://deb.debian.org/debian-security"
$env:PIAGENTUI_DOCKER_PIP_INDEX_URL = "https://pypi.org/simple"
docker compose up --build
```

## WSL 内 Docker 权限

如果出现 `permission denied while trying to connect to the docker API`，说明当前 WSL 用户不在 docker 组。可先用 root 验证：

```bash
wsl -d Ubuntu -u root -e sh -lc "cd /mnt/f/PiAgentUI && docker compose up --build"
```

打包脚本只在显式设置 `PIAGENTUI_WSL_EXE` 时使用 WSL。不要让脚本自动猜测系统里的 WSL 入口：

```powershell
$env:PIAGENTUI_WSL_EXE = "C:\Program Files\WSL\wsl.exe"
```

## 容器路径

```text
/app   应用内容（build/dist/resources/node_modules/scripts）
/data  用户数据，对应 PIAGENTUI_HOME
/data/runtime  安装级、可重新下载的运行组件，对应 PIAGENTUI_RUNTIME_DIR
```

源码根目录的 `docker-compose.yml` 是开发/验证用配置，默认将宿主机 `./docker-data/userdata` 映射到容器 `/data`。不要把 Windows 本机运行用的 `./userdata` 挂进 Linux/WSL/Docker 运行态，否则 Linux 会把 Windows 路径当作普通字符串规范化，污染 `projects.json`。

发布包里的 `docker-compose.yml` 是安装用配置，仍然将解压目录下的 `./userdata` 映射到容器 `/data`。迁移 Docker 安装时优先备份发布包解压目录里的 `userdata`。

## Linux 系统运行

Linux 或服务器环境建议使用系统 Node/Git/Python：

```bash
corepack enable
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build
PIAGENTUI_HOME=/data PIAGENTUI_HOST=0.0.0.0 PIAGENTUI_PORT=30143 \
  node build/server/server.js
```

`PIAGENTUI_HOST=0.0.0.0` 允许局域网或容器端口访问。只允许本机访问时使用默认 `127.0.0.1`。

## 运行时边界

PiAgentUI core 只设置通用运行环境：

```text
HOME
USERPROFILE
PI_CODING_AGENT_DIR
PI_CODING_AGENT_SESSION_DIR
PI_PACKAGE_DIR
PIAGENTUI_RESOURCES_DIR
PI_OFFLINE
PI_SKIP_VERSION_CHECK
```

core 只把实际存在的 `runtime/node`、`runtime/git`、`runtime/python` 放到 `PATH` 前面。Linux/Docker 镜像不携带这些便携目录，因此仍由系统环境或镜像提供 Node、Git 和 Python。

浏览器自动化在 Linux x64/Docker 中使用 fingerprint-chromium 时，首次确认安装会将固定版本的 Linux 构建写入 `/data/runtime/browsers/fingerprint-chromium`，校验完成后由所有项目复用。没有 `DISPLAY` 或 `WAYLAND_DISPLAY` 时，省略 `headed` 会自动使用无头模式；显式要求有头模式则必须由容器提供可用显示服务。容器以 root 运行时，插件只对自己启动的 Chromium 加入 `--no-sandbox`，不会修改业务账号或固定 wrapper。

浏览器启动前会验证继承临时目录创建的 `0700` 测试目录没有 group/other 权限位。NAS 挂载或 ACL 将权限扩展为 `0705` 时，仅 Chromium 子进程的 `TMPDIR`、`TEMP`、`TMP` 自动切换到 `/tmp/pi-browser-automation-<uid>`；PiAgentUI、Agent、Skill 和其他插件仍使用 `/data/runtime-home/Temp`。可通过 `PI_BROWSER_AUTOMATION_TMP_DIR` 指定其他浏览器专用目录，但目录无法保持严格权限时启动会明确失败。Profile 不会移到 `/tmp`。

Docker 镜像不需要额外的 Xvfb、noVNC 或桌面服务来执行普通后台浏览器任务。若确实需要 Browser Panel 的可见窗口，应由部署层提供显示服务并设置 `DISPLAY`/`WAYLAND_DISPLAY`，这属于运维配置，不是插件的自动安装步骤。

Docker 镜像会直接安装 `fd` 和 `ripgrep`，保证 PiAgentUI 的基础搜索能力可用，不依赖启动时联网下载。

## MemPalace

Docker 镜像会把 `mempalace` 安装到系统 Python 环境。MemPalace 插件在 Linux/Docker 下默认执行 `python3 resources/extensions/mempalace/launcher.py cli`，不需要 core 写死命令路径。

Windows normal release 可以随内置 MemPalace 插件携带 `resources/extensions/mempalace/vendor` 作为插件依赖，但 Python 解释器属于 `runtime/python` 或系统 PATH。Docker 镜像不使用这份 vendor，而是在镜像内安装 `mempalace` 并走 PATH。需要覆盖时，在插件配置 `plugins.entries.mempalace.config.command` 里指定可执行文件。

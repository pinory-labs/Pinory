# Linux 和 Docker 部署

PiAgentUI 使用同一套源码支持 Windows 便携版、Linux 系统环境和 Docker。差异只在启动器和打包层，不写进 core。

## Docker 运行

```bash
docker compose up --build
```

默认访问：

```text
http://127.0.0.1:30143
```

容器内目录：

```text
/app    程序、resources、node_modules、dist
/data   用户数据，对应 PIAGENTUI_HOME
```

`docker-compose.yml` 默认把宿主机 `./userdata` 挂载到容器 `/data`。迁移容器时优先备份这个目录。

## 系统启动

Linux 或服务器环境建议使用系统 Node/Git/Python：

```bash
npm ci --ignore-scripts
npm run build
PIAGENTUI_HOME=/data PIAGENTUI_HOST=0.0.0.0 PIAGENTUI_PORT=30143 \
  node --experimental-strip-types ./app/server/server.ts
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

core 不拼接 `runtime/node`、`runtime/git`、`runtime/python` 到 `PATH`。便携 runtime 由 Windows 启动脚本处理；Linux/Docker 由系统环境或镜像处理。

## MemPalace

Docker 镜像会安装 `mempalace` 到 PATH。MemPalace 插件在 Linux/Docker 下默认执行 `mempalace`，不需要 core 写死命令路径。

Windows 便携版可以继续使用 `resources/apps/mempalace/Scripts/mempalace.exe`，或者由启动器设置 `PIAGENTUI_MEMPALACE_COMMAND` 覆盖。

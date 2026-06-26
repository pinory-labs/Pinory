# 启动和运行时

PiAgentUI 的绿色运行时由启动脚本处理，不由 core 决定。

## 一键启动

```cmd
start.cmd
```

启动后打开：

```text
http://127.0.0.1:30142
```

## 开发启动

```cmd
set PATH=%CD%\runtime\node;%PATH%
runtime\node\npm.cmd run server
runtime\node\npm.cmd run dev
```

Linux 或系统 Node 环境：

```bash
npm run server
npm run dev
```

默认端口：

```text
前端：30142
后端：30143
```

## 运行时边界

如果使用便携版，`start.cmd` 负责把这些目录放进当前进程环境：

```text
runtime\node
runtime\git
runtime\python
```

如果不用便携启动脚本，就按系统环境运行。core 只继承当前进程环境，不再根据 `runtime` 目录自动切换 Node/Git。

core 只补 PiAgentUI 自己必须的通用环境变量，例如 `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR`、`PI_PACKAGE_DIR` 和 `PIAGENTUI_RESOURCES_DIR`。Node、Git、Python、MemPalace 等可执行文件来自启动器、系统 PATH 或 Docker 镜像。

## Docker

Docker 生产镜像由后端直接服务 `dist`：

```bash
docker compose up --build
```

默认端口：

```text
30143
```

容器内 `/app` 是程序目录，`/data` 是用户数据目录。详见 `docker.md`。

## Git Bash

需要 bash/git 时，也由启动脚本或系统 PATH 决定：

```text
runtime\git
```

core 不拼接 Git Bash 路径。这样可以避免换机器、换启动方式时出现两套环境规则互相覆盖。

## 脚本边界

`scripts` 目录只放 PiAgentUI 自己的启动、安装、诊断和维护脚本。

脚本默认只读写当前 PiAgentUI 目录下的文件。导入旧数据必须做成显式导入脚本，不要在启动时自动扫描旧安装。

## 端口冲突

如果端口被占用，应提示占用进程并退出，或让用户显式选择其它端口。不要悄悄换端口后继续运行，否则前后端地址会混乱。

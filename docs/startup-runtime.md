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

`start.cmd` 会先启动后端并等待 `http://127.0.0.1:30143/api/health` 可用，再启动前端。后端启动失败时脚本会退出并打印日志尾部，不再只留下一个可访问但无法调用 API 的前端页面。

根依赖使用 pnpm hoisted 布局。启动器只在 `node_modules/.modules.yaml` 不存在时执行冻结安装；停服后会先删除可重建的旧或不完整根依赖树，再按 lockfile 安装，因此旧 npm 嵌套包不会残留在 `.ignored` 中。安装中断时下一次启动会重新生成，正常启动不会重复安装。该清理只允许操作项目根 `node_modules`，不会处理插件 vendor 或 `userdata`。

开发模式的 Vite 不监视 `PIAGENTUI_HOME`（默认 `userdata`）。用户会话、项目文件和全局/项目插件都属于运行数据；把这些目录交给 Vite watcher 会在 Windows 持有大量目录句柄，并阻止插件事务把旧目录 rename 为 backup。排除运行数据不会影响前端源码 HMR。

前端源码可由 Vite 热更新，后端源码不会自动重载。更新后端接口后必须重启 PiAgentUI（便携版重新运行 `start.cmd`）；只刷新网页不能让旧后端加载新接口。例如新增供应商删除功能后，旧后端会对 `DELETE /api/models-config/provider` 返回 `404 Not found`，界面会提示重启，而不是把它当作供应商不存在。

当前启动日志写入：

```text
userdata\logs\server-current.out.log
userdata\logs\server-current.err.log
```

## 开发启动

```cmd
set PATH=%CD%\runtime\node;%PATH%
runtime\node\corepack.cmd pnpm run server
runtime\node\corepack.cmd pnpm run dev
```

Linux 或系统 Node 环境：

```bash
corepack pnpm run server
corepack pnpm run dev
```

默认端口：

```text
前端：30142
后端：30143
```

## 运行时边界

如果使用便携版，`start.cmd` 会把这些目录放进当前进程环境：

```text
runtime\node
runtime\git
runtime\python
resources\tools\win32
```

`runtime\python` 必须是完整 Python 运行时布局，至少包含 `python.exe`、`Lib\site-packages` 和 `pip`。当它存在时，`runtime\python` 与 `runtime\python\Scripts` 会放到 PATH 前面，并设置 `PYTHONNOUSERSITE=1`，保证 Agent 命令里的 `python` / `pip` 使用同一套便携运行时，不读取用户目录的 Python 包。

core 会对后端、Agent、channel 和插件子进程统一补齐实际存在的便携 runtime 路径，并放在继承的系统 PATH 前面。因此即使后端不是由 `start.cmd` 启动，Agent 的 bash 也不会误选 Windows 的 WSL `bash.exe`。目录不存在时不加入 PATH，继续使用系统或镜像环境。

core 还会补 PiAgentUI 自己必须的通用环境变量，例如 `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR`、`PI_PACKAGE_DIR` 和 `PIAGENTUI_RESOURCES_DIR`。MemPalace、fd、rg 等可执行文件继续来自插件 vendor、`resources/tools`、系统 PATH 或 Docker 镜像。

便携子进程的用户主目录统一为 `userdata\runtime-home`，Docker 中对应 `/data/runtime-home`。`HOME`、`USERPROFILE`、Windows `AppData`、XDG、`TEMP/TMP` 以及 npm/pnpm/pip/Corepack 缓存都在这个目录下生成，避免工具把运行文件散落到用户数据根目录。这里不保存 PiAgentUI 会话、项目和配置，停服后可以整体清理并按需重建。

## 启动预热

后端监听端口后会立即异步预热 PiAgent 基础运行时。HTTP 端口不等待预热完成，但项目插件服务会排在基础运行时预热之后，避免插件后台服务和 PiAgent 基础包同时抢启动资源。预热只做通用模块缓存，不启动未启用插件，也不改变插件生命周期规则。

预热顺序按轻重分开：

```text
模型配置基础包
PiAgent 会话基础包
目录限制 / 资源策略
RPC 会话管理
会话读取
```

如果用户先发起对话，请求路径会直接按需加载缺失模块；后台预热失败只记录警告，不影响 Web 先打开。

## 加载顺序

启动加载分三层：

```text
1. 必须先可用：HTTP server、认证、项目列表、静态配置读取。
2. 基础运行时顺序预热：@earendil-works/pi-ai -> @earendil-works/pi-coding-agent。
3. 热路径后台预热：resource-policy -> rpc-manager -> session-reader。
```

第 1 层不等 PiAgent 包导入，保证 Web 可以先打开。第 2 层是会话运行基础，项目级插件服务只等这一层完成后再排队启动，避免插件后台服务和 PiAgent 基础包同时抢启动资源。第 3 层不阻塞项目插件服务；如果用户先发送消息，会话路径会直接按需加载并复用同一份 Promise。

项目级插件服务的导入和 start 走后台队列。队列只等待短时间来避免启动风暴；插件自己的长期监听、MCP worker 预热、知识库索引必须在插件内部异步启动，并且 stop/reload 时可取消。禁用的插件不进入队列、不 import、不连接外部服务。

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

需要 bash/git 时，存在的便携 Git 路径由 core 统一放到系统 PATH 前面：

```text
runtime\git
```

便携 Git 不存在时继续使用系统 PATH。启动脚本和 core 使用同一优先级，避免换启动方式后误选 `C:\Windows\System32\bash.exe`。

## 脚本边界

`scripts` 目录只放 PiAgentUI 自己的启动、安装、诊断和维护脚本。

脚本默认只读写当前 PiAgentUI 目录下的文件。导入旧数据必须做成显式导入脚本，不要在启动时自动扫描旧安装。

## 端口冲突

如果端口被占用，应提示占用进程并退出，或让用户显式选择其它端口。不要悄悄换端口后继续运行，否则前后端地址会混乱。

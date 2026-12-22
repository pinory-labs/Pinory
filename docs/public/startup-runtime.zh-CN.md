# 启动和运行时

[English](startup-runtime.md) · **简体中文**

Pinory 启动器、Core、Agent 与受管扩展共用 `runtime` 中的运行环境。Node 是宿主基础；Python 按需准备，缺少兼容版本时校验后自动下载，不自动借用系统解释器；完整声明见 [多语言运行环境](runtime-environments.zh-CN.md)。

在「设置 → 账户 → 关于 Pinory」查看版本号、作者、联系邮箱和官网。反馈扩展兼容性问题时，请附上这里显示的版本号。

## 发行版启动

运行 `pinory start`，打开 `http://127.0.0.1:30143`。Windows 也可以双击 `Pinory.exe` 自动打开浏览器。各平台的安装方式见[安装与更新](releasing.zh-CN.md)。

## Windows 源码开发启动

```cmd
start.cmd
```

启动后打开：

```text
http://127.0.0.1:30142
```

`start.cmd` 会先启动后端并等待 `http://127.0.0.1:30143/api/health` 可用，再启动前端。后端启动失败时脚本会退出并打印日志尾部，不再只留下一个可访问但无法调用 API 的前端页面。

启动前先快速探测 30142 和后端端口。端口空闲时直接继续；发现占用时才按项目路径识别并清理 Pinory 自己的旧进程，随后重新确认端口已释放。清理失败或端口仍被其它程序占用会明确退出并报告端口和 PID，避免健康检查误认旧服务。开发前端固定使用 30142，端口冲突不会自动换端口。

同一局域网的手机可以使用 `http://电脑名:30142` 或 `http://电脑局域网IP:30142`。生产模式由后端在 30143 直接提供页面。

## 扩展兼容性

Pinory 发现 App 和插件时会核对声明的最低 Core、宿主接口版本，以及 App 每个视图的运行契约。不兼容的包保留在原处但不加载，扩展设置显示原因。换成兼容版本后沿用原来的启用设置。商城从最近发布的最多 100 个版本中推荐兼容的最高稳定版；缺少视图信息的旧包可选择先下载预检，通过后再安装。设备能力在打开视图时检测。替换已安装版本需要确认。

在源码目录执行 `node scripts/check-extension-upgrade.mjs target/pinory-compatibility.json userdata/.pi project/.pi`，参数替换为目标发行版的能力档案和实际安装目录。脚本只读检查 App、插件、技能的发布要求、视图声明和 [MCP 工具静态参数](mcp.zh-CN.md)，不执行扩展代码。非零退出码表示存在问题或输入无效。此检查不验证项目权限、本机依赖和设备能力。

## 工作区安全模式

如果重启时页面的入口脚本下载中断，浏览器会在确认 Pinory 页面恢复后自动重载原地址一次。再次失败时，点击「重试」手动加载。下载超过 15 秒也会显示重试按钮，这时可以继续等待。

登录后，如果所选主题的配置损坏、资源缺失或无效，Pinory 会在当前工作区切回系统默认主题。加载慢、网络中断或提前关闭标签页都不会重置主题或个人布局。

如果主题导致设置打不开，可在地址栏直接输入 `/safe-mode`，例如 `http://127.0.0.1:30142/safe-mode`。已有有效登录时，直接进入会恢复默认主题并重新打开 Pinory。未登录或登录失效时，先登录，再点「恢复默认主题」；从外部链接进入或浏览器无法验证入口时，也需要确认。恢复针对地址中 `projectId` 指定的项目，未指定时使用此浏览器上次打开的项目。该项目切回系统默认主题，并清除本浏览器中当前账号在该项目的会话置顶和快捷栏偏好。全局主题、其他项目、桌面图标布局、文件、会话和后台任务不受影响。

## Web 访问地址

开发服务、预览和生产后端都读取统一的全局配置 `PINORY_HOME/.pi/settings.json`（默认 `userdata/.pi/settings.json`）中的入口规则，修改后重启服务：

```json
{
  "pinory": {
    "web": {
      "allowLocalHosts": true,
      "allowedHosts": [],
      "deniedHosts": []
    }
  }
}
```

`allowLocalHosts` 默认开启，允许 localhost、本机电脑名、本机网络接口 IP，以及 IP 地址、局域网短名称（例如 `fnos`）、`.local` 和 `.home.arpa` 名称。Docker 端口映射后的 NAS 名称和 IP 无需手改配置，新安装直接打开 `http://fnos:30143/` 或 `http://NAS的IP:30143/` 即可；不依赖容器内部的主机名。公网域名默认仍需在 `allowedHosts` 添加，例如 `["pinory.example.com", ".team.example.com"]`，点号前缀同时匹配该域名及其子域名。`deniedHosts` 使用同样格式，优先拒绝，包括默认入口也可以拒绝。关闭 `allowLocalHosts` 后只允许 `allowedHosts` 中的入口；空名单会拒绝全部入口。主机名不带协议、端口或路径，IPv6 写为 `[::1]`；`"*"` 表示任意主机名。升级保留用户明确配置的规则，不自动放宽严格名单。

这些规则校验 HTTP Host，与账号/令牌认证分别生效。Vite 把主机检查交给 Pinory 的共享中间件，不再使用自己的 IP/localhost 例外和独立名单；拒绝提示指向统一 `settings.json`，开发 HMR WebSocket 也应用同一规则。反向代理应保留已配置的 Host，或者把实际转发的主机名加入允许名单。配置只在服务启动时读取，不会在每次请求中读取磁盘，也不启动 Pi 会话或产生模型请求。

私有 `/api/_secret-broker/` 是插件与宿主之间的凭据通道，沿用真实 loopback TCP 连接和运行时令牌校验，不受浏览器入口名单影响。代理转发或仅有 Web 登录凭据不能访问该通道；拒绝 localhost 入口不会中断插件的内部凭据调用。

根依赖使用 pnpm hoisted 布局。启动器会核对补丁文件与哈希、依赖声明与锁文件，以及实际安装的版本和入口；只有缺失、不完整或与锁文件不一致时才执行冻结安装。替换现有依赖前先检查源码输入，补丁缺失或锁文件未同步时直接报错并保留现有 `node_modules`；源码完整且需要重装时，在停服后删除可重建的根依赖树再安装，避免旧 npm 嵌套包残留在 `.ignored` 中。安装中断时下一次启动会重新生成，正常启动不会重复安装。该清理只允许操作项目根 `node_modules`，不会处理插件 vendor 或 `userdata`。

开发模式的 Vite 不监视 `PINORY_HOME`（默认 `userdata`）。用户会话、项目文件和全局/项目插件都属于运行数据；把这些目录交给 Vite watcher 会在 Windows 持有大量目录句柄，并阻止插件事务把旧目录 rename 为 backup。排除运行数据不会影响前端源码 HMR。

开发后端也不因源码或内置 App 文件变化自动重启。后端退出会结束它管理的项目 Worker 和浏览器任务，因此 `start.cmd` 与 `dev:server` 默认保持同一后端进程；修改后端代码后，先结束正在运行的任务，再手动重启服务。前端仍使用 Vite HMR。

当前启动日志写入：

```text
<PINORY_HOME>\logs\server-current.out.log
<PINORY_HOME>\logs\server-current.err.log
```

## 运行时边界

启动器与 Core 使用同一运行环境解析器；运行时选择与私有依赖的完整规则见[多语言运行环境](runtime-environments.zh-CN.md)。Node 是宿主基础，Python 与其它工具按业务需要准备，不因启动 Pinory 就全部下载。

`runtime/commands` 为 Agent 的 Python/pip、Go、Rust 等命令提供按需入口。只把选中的解释器和工具目录加入本次环境，不把所有版本或扩展私有环境加入公共 PATH。Agent 的统一命令入口是 Bash；Windows 使用 `runtime/bash/<版本>/win32-<架构>/usr/bin/bash.exe` 及其 MSYS 运行库，Linux/容器使用目标环境的 POSIX shell。

Core 为后端、Agent、渠道和受管扩展补齐通用变量，如 `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR`、`PI_PACKAGE_DIR` 与 `PINORY_RESOURCES_DIR`。fd/rg 使用随包工具、便携 `runtime/tools` 或系统 PATH，缺少时受管下载。`PI_OFFLINE=1` 禁止上游另行生成 `.pi/bin`。扩展自己的依赖只属于本包，不能充当宿主公共解释器或公共 PATH。

便携子进程的用户主目录统一为 `userdata\runtime-home`，Docker 中对应 `/data/runtime-home`。这里承载 `HOME`、`USERPROFILE`、Windows `AppData`、XDG 配置/数据、`TEMP/TMP` 和已安装全局 npm 工具；工具可能保存证书等配置，不能把整个主目录当可删除缓存。

应用缓存统一为 `PINORY_CACHE_DIR`，默认 `PINORY_HOME/.pi/cache`。MCP 工具清单、模型目录、XDG 缓存与 npm/pnpm/pip/Corepack 下载缓存共用这个根目录。启动直接使用当前布局，不自动扫描旧安装或迁移旧目录。历史数据整理属于停服后的显式维护动作。新的临时工作和诊断报告写入 `PINORY_HOME/runtime-home/Temp`，验证进程结束时删除；需要保留时由调用者显式指定输出路径。

## 启动预热

后端监听端口后会立即异步预热 PiAgent 基础运行时。HTTP 端口不等待预热完成，但项目插件服务会排在基础运行时预热之后，避免插件后台服务和 PiAgent 基础包同时抢启动资源。预热只做通用模块缓存，不启动未启用插件，也不改变插件生命周期规则。

Windows 上只要有项目使用隔离模式，后端也会在后台唤醒已配置的 WSL Docker，并等待 Docker 服务就绪；HTTP 健康检查不等待它。首次隔离任务与后台预热共用同一准备过程。运行期间切换项目到隔离模式或保存新的 WSL/Docker 配置时，会按新配置再次预热；没有可用的 Docker 命令时快速放弃，不安装软件或修改 WSL 配置。预热成功后 WSL 保持热态直到后端关闭，用常驻内存换取隔离任务更快启动。

预热顺序按轻重分开：

```text
模型配置基础包
PiAgent 会话基础包
目录限制 / 资源策略
RPC 会话管理
会话读取
```

如果用户先发起对话，请求路径会直接按需加载缺失模块；后台预热失败只记录警告，不影响 Web 先打开。

建会话时，小型宿主扩展通过动态原生导入和 Pi 的具名 `extensionFactories` 复用模块，避免逐个经过 Jiti 冷加载。目录 guard 只在启用限制时加载；MCP、功能模型和用户插件仍沿用按需路径。无工具模式提前返回，不创建这些扩展或 Codemode worker。

## 加载顺序

启动加载分三层：

```text
1. 必须先可用：HTTP server、认证、项目列表、静态配置读取。
2. 基础运行时顺序预热：@earendil-works/pi-ai -> @earendil-works/pi-coding-agent。
3. 热路径后台预热：resource-policy -> rpc-manager -> session-reader。
```

异常退出后留下的 MCP Worker 所有权文件在 HTTP 监听成功后后台清理。它不阻塞登录、项目列表或首个工作区请求；当前进程使用新的 PID 和启动时间标识，清理不会误认当前进程创建的 Worker。清理失败只记录诊断，后续任务仍按当前所有权和 Runner 规则运行。

第 1 层不等 PiAgent 包导入，保证 Web 可以先打开。第 2 层是会话运行基础，项目级插件服务只等这一层完成后再排队启动，避免插件后台服务和 PiAgent 基础包同时抢启动资源。第 3 层不阻塞项目插件服务；如果用户先发送消息，会话路径会直接按需加载并复用同一份 Promise。

项目后台准备进入有界队列，避免启动风暴。scheduled 的 start 只核对业务数据并登记下次唤醒，不启动长期计时器或预热 MCP；continuous 才启动真正的持续接收器。索引等重工作按计划执行，支持取消和停止。未启用或未开启后台的扩展不进入该队列。完整规则见[后台工作](extension-background.zh-CN.md)。

App 与插件的通用扩展 Worker 按执行入口加载：基础通信启动后，网络 MCP、扩展 Host API 和业务容器在对应入口使用时加载。发布构建保留这些边界，分块位于 `build/server/` 同一目录，发布和隔离挂载必须携带整个目录。纯项目服务不预先建立内部 HTTP 监听，首次业务请求才建立；多个并发请求共用初始化。相同项目、包及执行约束复用模块图，停止和整包重载统一释放，不跨项目或执行边界合并 Worker。Pi 原生扩展和外部 stdio MCP 保留各自加载方式。

最后一个 App 页面关闭后，空闲业务实例与 Worker 会异步回收；活动请求、尚未读完的响应和已登记后台服务保留各自的生命周期。无界面持有的闲置模块，App 最多缓存五分钟，插件最多一分钟，闲置模块总上限为八个，后台服务停止后重新参与回收。MCP 空闲回收与业务 Worker 回收分别管理，断开 MCP 不等于业务进程已经退出。外部资源的所有权和退出合同见 [扩展后端生命周期](extension-backends.zh-CN.md#生命周期与资源所有权)。

静态 App 直接加载页面和业务 HTTP 数据，打开后不预连接后台 MCP。实际 Agent 协作或显式 MCP 操作时才连接，失败不影响界面数据和草稿，也不自动重试；连接连续空闲 5 分钟回收。动态资源入口仍需先通过 MCP 读取 HTML。开发者无需新增清单字段或保活逻辑，详见 [App 数据操作](apps.zh-CN.md#界面自身的数据操作) 和 [多语言运行环境](runtime-environments.zh-CN.md#托管-node-入口的加载)。

首次 MCP 连接在握手完成后即可处理业务请求；可选资源清单读取和资源订阅在后台建立，不阻塞首个 `resources/read`、工具列表或业务调用。订阅失败只记诊断，不会让已连接的 App 失效。

已知包 ID 的运行时查找共用安装索引；目录结构变化才枚举安装目录，包的清单或声明资产变化才重新解析该包。索引仍检查文件修订及启用设置，以发现外部修改、停用和高优先级覆盖，不缓存授权结论。隔离扩展执行直接使用宿主已核定的包路径和数据范围，不再遍历、准备所有已启用扩展的数据目录；Agent 普通命令保留完整安装环境。数据库连接仍由业务代码在需要时建立，不属于页面或 MCP 的统一启动步骤。

宿主的通用进程 Runner 导入本身不加载 Pi Agent；仅真正执行 Shell 命令时才导入 Pi 的 Shell 配置函数，继续复用 Pi 的选择规则。普通可执行文件、扩展 Worker 和运行环境准备不承担这项开销。新版 MCP 客户端 SDK 在实际创建连接时加载，旧协议和普通业务 HTTP 不预先加载它。渠道回复 Worker 本身承担 Agent 对话，因此仍需 Agent 运行模块；浏览器 Worker 和运行环境准备 Worker 使用各自入口，不加载整个通用扩展 Worker。评估启动成本应检查实际导入图和业务完成时间，不能只比较入口文件大小。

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

## Bash 与 Git

Windows 的 Agent 命令固定使用 Pinory 自带的 Bash runtime：

```text
runtime\bash\<版本>\win32-<架构>\usr\bin\bash.exe
```

该目录同时包含 Bash 所需的 MSYS runtime、DLL 和基础 Unix 命令。它不会加入宿主公共 PATH，因此不会覆盖 Windows 原生命令。Git 是独立的系统工具，Pinory 通过系统 PATH 使用它，不再携带便携 Git。

## 端口冲突

如果端口被占用，应提示占用进程并退出，或让用户显式选择其它端口。不要悄悄换端口后继续运行，否则前后端地址会混乱。


App 和插件的定时工作、持续监听、项目身份及资源回收统一遵循[后台工作](extension-background.zh-CN.md)。页面保活与 MCP 协作连接分别管理。

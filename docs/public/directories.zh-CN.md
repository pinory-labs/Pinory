# 目录规范

[English](directories.md) · **简体中文**

Pinory 将安装文件、便携运行环境和用户状态分开。这里的“安装目录”是整个 Pinory 程序目录；用户正在处理的项目是独立的工作目录，不能混为一谈。

## 安装目录

```text
<installation>/
  resources/                   内置扩展、提示词、主题与共享运行组件
  sdk/                         面向扩展作者的公开 SDK 总入口
  docs/                        Agent 和用户使用的正式文档
  scripts/                     安装包的启动与维护入口
  node_modules/                宿主运行依赖
  runtime/                     整个安装共享的便携可执行环境
  build/                       后端与受管执行组件
  dist/                        前端资源
  userdata/                    默认用户数据根目录，可改到其他位置
  start.cmd
```

运行状态、日志、临时文件和扩展数据写入用户数据根目录或各自的项目。全局临时工作目录位于 `PINORY_HOME/runtime-home/Temp`。`runtime/` 存放可按需下载、更新的运行组件，可以和安装文件分开保留。安装或替换程序时参见 [安装包与更新](releasing.zh-CN.md)。

## 用户数据根目录

`PINORY_HOME` 指向用户数据根目录，默认 `<installation>/userdata`，可以是任何获准访问的外部目录。配置、会话、缓存、扩展数据和运行记录都以它为准，不从安装目录或当前工作目录猜测另一份全局数据。

```text
<PINORY_HOME>/
  .pi/
    settings.json              全局配置及 pinory 命名空间设置
    models.json, auth.json     模型配置和凭据
    skills/, prompts/          用户全局资源
    extensions/, apps/         全局插件与 App 安装包
    data/<kind>.<id>/          扩展自身的数据
    cache/                     可重建缓存
    pinory/                    宿主控制数据库、Runner 配置、MCP 子进程归属和协议诊断
      control.sqlite           安装身份、所有者/会话、项目登记、执行/审批模式、后台待审批、来源权限和共享授权
      security/<项目路径摘要>/  宿主安全决策审计日志，按容量与保留时间轮转
  default/                     默认用户工作项目
  logs/                       启动与服务日志
  runtime-home/               第三方进程主目录、配置和临时目录
```

`.pi` 本身就是全局配置目录，不再套 `.pi/agent`。`.pi/extensions` 与 `.pi/apps` 是有效安装位置；`.pi/cache` 是可重建缓存。全局 `.pi/pinory/control.sqlite` 保存宿主拥有的身份、项目登记、执行边界、持久授权和共享关系，不进入普通任务的文件视图。Agent 聊天会话及后台业务记录仍属于各项目，聊天会话保存在所属项目的 `.pi/agents/<agent-id>/sessions/` 和 `.pi/agents/<agent-id>/sessions-trash/`。

项目 `.pi/agents/<agent-id>/sessions-trash/` 在删除会话时创建，保存移走的原始会话文件。移入暂存时更新修改时间；删除会话时，清理已暂存超过 7 天的普通 `.jsonl` 文件，不递归进入子目录或跟随链接。清理失败记录日志，不影响已经完成的会话删除。目前没有回收站列表、恢复按钮或恢复 API；需要恢复时应停服后按原会话文件名移回同一项目的 `.pi/agents/<agent-id>/sessions/`。Pi 原生父会话头部关系保留。

`backups` 不是当前程序自动创建或写入的标准目录，也没有定时全量用户数据备份功能。手动备份可自行选择位置。

全局 `.pi/pinory` 保存控制数据库、机器级 Runner 设置、宿主启动的 MCP 子进程归属和不绑定项目会话的协议诊断。它不是缓存，删除会丢失身份、项目登记或授权，并可能妨碍异常子进程识别。备份控制数据库应先停服，或使用受 SQLite 支持的一致性备份，不能运行中只复制主文件而遗漏 WAL。安装目录根部的 `reports` 只保留明确要求交付的设计与审查报告，不用于堆放自动验证产物，也不随正式程序发布。

| 路径 | 内容与保留要求 |
| --- | --- |
| `sdk/` | 面向扩展作者的公开 SDK 工作区；按 `theme`、`app`、`plugin` 和 `shared` 分域，不是运行时用户数据 |
| `sdk/theme/` | 工作区主题合同、可选 React 组件和主题 starter |
| `sdk/app/` | App 作者入口；版本化的公开 App 合同以后放在这里 |
| `sdk/plugin/` | 插件和 Skill 作者入口；版本化的公开 Node 合同以后放在这里 |
| `sdk/shared/` | 扩展种类之间明确共用的框架无关合同 |
| `.pi/settings.json`、`models.json`、`auth.json` | 持久用户级资产，应备份 |
| `.pi/data` | 扩展数据库、账号/Profile、附件等业务数据；按扩展卸载选项清理 |
| 项目 `.pi/dependencies` | Pinory 为 App、插件和 Skill 安装的依赖；按扩展与平台分开存放。隔离项目在文件系统不适合存放 Linux 依赖时使用项目内的 `linux.squashfs` 文件 |
| `.pi/cache/mcp-tools` | MCP 工具 schema 缓存 |
| `.pi/cache/model-catalog-cache.json` | 供应商目录缓存，不是模型配置 |
| `.pi/cache/{npm-cache,pnpm-store,pip-cache,corepack,xdg}` | 下载与第三方缓存 |
| 项目 `.pi/pinory/security` | 权限使用索引等展示数据；不是审批或授权真值，获“修改项目配置”权限的扩展可以修改 |
| 全局 `.pi/pinory/control.sqlite` | 安装身份、所有者会话、项目登记、执行/审批模式与等待时间、后台待审批、来源权限、持久授权及跨项目共享元数据；不是项目可编辑配置 |
| 全局 `.pi/pinory/security/<项目路径摘要>` | 宿主安全决策审计日志；不挂入普通项目任务 |
| `.pi/pinory/background.sqlite`、`.pi/pinory/background-repairs` | 项目后台任务恢复信息；活跃记录不能清理 |
| `.pi/pinory/agent-state.sqlite` | 本项目的合作任务、分工与会话索引 |
| `.pi/pinory/media-tasks.json` 与 `.bak` | 本项目媒体任务账本及有效快照，是持久状态，不是缓存 |
| `.pi/pinory/platform-activity.json`、`platform-reminders.json`、`app-launches.json` | 本项目 App 活动、提醒选项和快捷入口 |
| 全局 `.pi/pinory` | 控制数据库、Runner 配置、宿主 MCP 子进程归属、宿主协议诊断；不能随单个项目迁移 |
| `runtime-home` | HOME、USERPROFILE、AppData、XDG 配置/数据、证书、已安装 npm 工具及 Temp |

媒体账本保存任务 ID、请求哈希、状态、模型、时间、会话 anchor 和结果位置，用于服务重启后的恢复与防止重复收费；不保存提示词、API Key 或图像内容。已结束记录按 14 天和 200 条双重上限清理，主文件损坏时可从快照恢复。来源 URL 可能含签名，按用户数据保护。

`runtime-home` 不能整体视为缓存。证书、第三方配置与 `npm-global` 中的已安装工具需要保留。下载缓存通过统一环境变量指向 `.pi/cache`；不遵守环境变量的第三方工具需按自身接口处理。`PINORY_CACHE_DIR`、`PINORY_RUNTIME_HOME` 可显式覆盖对应位置。启动不自动扫描旧安装，不保留旧布局回退；历史数据调整属于停服后的明确维护操作。

## 用户工作项目

项目由用户选择的 cwd 决定，可以在用户数据根目录内，也可以在其他获准路径。项目在宿主控制数据库中登记，ID 与路径分离；不能按目录名称把注册工作项目当成旧安装删除。旧 `projects.json` 只由一次性升级工具导入，正常运行不读取或写回旧文件。

```text
<project>/.pi/
  agents/<agent-id>/
    agent.json, AGENTS.md      此 Agent 偏好与补充指令
    sessions/, sessions-trash/ 此 Agent 会话与防误删暂存
    session-index/             可重建会话列表索引
  pinory/agent-state.sqlite    合作、工作会话索引与扩展业务绑定
  pinory/                      当前项目审计、MCP、后台、协作、媒体和 App 运行数据
  settings.json, app-launcher.json, file-associations.json
  AGENTS.md, SYSTEM.md, APPEND_SYSTEM.md
  skills/, prompts/
  extensions/, apps/
  data/<kind>.<id>/
  data/theme.<id>/state.json    当前项目在此主题里的布局等数据
  dependencies/                项目为各扩展准备的依赖
  tmp/                         该项目的受管临时资产
```

扩展数据使用 `plugin.<id>` 或 `app.<id>`，例如 `.pi/data/app.pinory-browser`。未声明 `dataScopes` 默认项目层；项目包不能取得全局数据层，全局包可声明项目/全局，系统包还可声明只读系统层。安装层与数据层是不同概念。自有合法数据层在目录限制及隔离下仍按统一规则挂载，失败拒绝运行。详细规则见 [扩展数据作用域](plugin-data-scopes.zh-CN.md)。

项目 `.pi` 是受管命名空间。不要在其中发明顶层目录、向 `pinory/` 写普通业务文件，或自行创建 `data/` 下的包目录。扩展在宿主分配的私有目录内可以自行命名业务文件。通过 Pinory 文件接口创建、上传或移入未定义位置会被拒绝；直接有磁盘写权的程序（包括有相应写权限的 Shell）不经过这个接口。已有的这类内容会在「设置 → 项目存储」单列，不会被宿主擅自删除。容量与清理范围见[项目存储](docker.zh-CN.md)。

App、插件和 Skill 的代码、依赖锁及随包交付的归档属于安装包。安装后的依赖位于各项目的 `.pi/dependencies/<扩展标识>/<平台>/` 或同一扩展目录下的 `linux.squashfs`，与 `.pi/data` 分开。扩展标识由类型和 ID 生成。详见[依赖位置、权限和回收](runtime-environments.zh-CN.md#私有依赖)。

普通业务文档与生成结果放在用户项目目录。聊天上传默认放 `<project>/Attachments`。会话引用已有项目图片，不另存缩放后的图片；没有文件来源的临时图只留在会话内存。大 MCP 文本结果等临时文件保存在 `.pi/tmp`。项目规则写在 `.pi/AGENTS.md`，Pinory 忽略项目根目录同名文件。

隔离任务使用自己的 `/tmp`，任务退出即释放。需要跨调用暂存的工具结果使用项目的 `.pi/tmp`，它不是供扩展或 Agent 随意写文件的目录：

- `mcp-results/` 保存超出上下文预算的完整 MCP 结果。文件保留 7 天；需要长期保存的结果，应在到期前另存到项目的普通目录。
- `tool-results/` 保存压缩上下文时从会话摘出的工具文本，保留 7 天。清除这份副本不修改会话；原文仍在会话中时，后续可以重建。

宿主启动后在后台检查已登记项目，此后每天检查一次；关机期间到期的文件在下次检查时处理。只回收这两个子目录中符合宿主命名规则的普通文件；中断写入留下的临时片段保留 1 天。不扫描整个项目，不清空 `.pi/tmp`，也不按工具结果的期限删除附件或会话。扩展自己的运行数据放在数据目录，受管程序依赖放在 `.pi/dependencies` 中。扩展代码应保存项目相对路径或稳定文件引用，规则见[跨语言 Host API](extension-backends.zh-CN.md#文件路径与稳定引用)。

文件 App 默认不把 `.pi`、`.git`、宿主状态及其他扩展私有数据作为普通业务位置展示。为文件 App 开启“修改项目配置”权限后，可以查看当前项目的 `.pi`，修改符合目录规则的内容，包括 `.pi/pinory` 下的项目运行状态；这项权限不能用来新建未定义的数据位置。项目执行模式、来源权限、长期授权和共享关系保存在项目目录外的宿主控制数据库，该库不进入普通任务的文件视图，也不能通过项目文件路径访问。修改项目本地运行状态可能影响当前项目自身，不会直接改变宿主授权或其他项目。`.git` 的原有过滤规则不变。逐层目录读取、分页与显式搜索不自动加入模型上下文。宿主分配给文件 App 自己的数据仍按身份可用；这不授予整个 `.pi`。业务共享与范围见[权限](security.zh-CN.md)及[共享与协作](collaboration.zh-CN.md)。

## 内置资源与运行组件

```text
resources/prompts             内置默认提示词
resources/skills              内置独立 Skill
resources/extensions          内置系统插件
resources/apps                内置系统 App
resources/extension-runtime   App/插件共用的可构建 SDK 与运行组件
resources/.pi/data            随包分发的扩展只读系统数据（本机不限范围 Agent 可按审批设置修改）
resources/themes/<id>/        内置主题包，每个主题一个目录
runtime/tools/<工具>/<版本>/<系统>-<架构>  版本化随包工具（fd、rg）
```

资源层只代表可用，启用状态由配置决定。`app/core/pi-extensions` 是宿主向 Pi 注入的内部桥接，不是用户安装目录。App 与插件安装包不能通过相对导入寻找宿主源码，发布包在系统、全局、项目三层使用同样的代码。

便携解释器、Bash、搜索工具和浏览器统一放在安装级 `runtime`（可用 `PINORY_RUNTIME_DIR` 覆盖）。支持直接布局与语言版本子目录。Node/Python 优先显式指定的兼容解释器，其次 runtime 中兼容版本，最后校验固定版本后下载，不自动回退系统解释器。Git 使用系统 PATH 中的版本，不放进 `runtime`。完整流程与私有依赖见[运行环境](runtime-environments.zh-CN.md)。`.pi/runtime` 不承载解释器，`.pi/bin` 不作为上游自动下载目录。

`.pi/npm` 和 `.pi/git` 若由 Pi 的资源包管理产生，属于资源来源缓存，不能与解释器混淆。Node 依赖由安装包携带，或准备到项目 `.pi/dependencies`，不在多个扩展间共享一个环境。

浏览器界面、操作工具、Workflow、账号/Profile 和内置 Skill 属于 `resources/apps/pinory-browser` App，项目 Worker 与授权宿主桥属于 `app/builtin-apps/browser`。浏览器可执行组件位于 `runtime/browsers`，App 私有数据保存在对应项目/全局的 `app.pinory-browser` 目录。扩展执行时只读挂载共享运行组件、可写挂载自有数据；负责下载浏览器的宿主受管进程需要可写 runtime 挂载，不复制浏览器到项目数据。当前严格隔离统一经项目 Docker/Podman 和 Supervisor，跨边界路径由 Runner 映射；本机模式保留宿主原生路径。见 [浏览器规则](browser.zh-CN.md)。

Docker 将程序放 `/app`，用户数据放 `/data`，`/app/runtime` 持久挂载到宿主机运行环境目录。Pinory 主服务镜像用自带 Node 启动 Core；Runner 与扩展需要的 Linux 环境单独按版本、系统和架构保存在共享 `runtime`，不会把镜像里的解释器注册进去。详见[Docker 部署](docker.zh-CN.md)和[运行环境](runtime-environments.zh-CN.md)。

## 保留与清理

清理前确认目录存放的是运行缓存还是用户数据。会话、项目、凭据、扩展数据和备份会在应用中继续使用。移动用户数据根目录时，使用项目管理更新已经登记的工作路径，保留原项目标识和会话引用。

# 目录规范

Pinory 将安装文件、便携运行环境和用户状态分开。这里的“安装目录”是整个 Pinory 程序目录；用户正在处理的项目是独立的工作目录，不能混为一谈。

## 安装目录

```text
<installation>/
  app/                         Core、HTTP 服务、UI 源码
  resources/                   内置扩展、提示词、主题与共享运行组件
  docs/                        正式产品与扩展开发文档
  scripts/                     启动、构建、打包、维护入口
  tests/                       验证、基准与测试夹具
  node_modules/                宿主依赖，由 pnpm-lock.yaml 管理
  patches/                     依赖补丁源码，由 package.json 与锁文件引用，安装时应用
  runtime/                     整个安装共享的便携可执行环境
  build/                       后端构建产物
  dist/                        前端构建产物
  release/                     发布暂存，仅维护时生成
  reports/                     人工要求保留的设计与审查报告
  userdata/                    默认用户数据根目录，可改到其他位置
  start.cmd
```

正常运行不向安装目录写入状态、日志、临时脚本、截图或扩展依赖。`runtime` 是唯一受管运行组件的可变例外；源码修改、宿主依赖安装、构建和发布是明确的开发/维护动作。诊断与验证报告、截图默认写入 `PINORY_HOME/runtime-home/Temp/pinory-verification-<随机值>`，验证进程结束时删除，包括检查失败的情况。需要保留时由维护人员通过脚本的输出路径参数明确指定位置；不是正式用户数据，也不由程序启动创建 `PINORY_HOME/reports`。其他临时工作目录同样放在 `PINORY_HOME/runtime-home/Temp`。不使用根目录 `.tmp-*`、`.codex-*` 或独立 `experiments` 堆放运行产物。

Core 单元测试可与源码同目录，其余测试按 `tests/apps`、`tests/browser`、`tests/extensions` 等模块组织。发布包只携带运行所需文件，不携带测试、基准、报告和原生源码。Windows 发布保留启动器实际使用的 `start-pinory.ps1`、`launch-pinory.mjs`、`ensure-free-pinory-ports.mjs`、`stop-pinory.ps1`，就绪检查使用 `build/server/readiness-check.js`；完整清单见 [发布规则](research/release-packaging.md)。

Windows 进程隔离组件源码属于 `app/core/security/windows-job`，构建产物属于 `build/security/windows-job`。不另设根目录 `native`。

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
    pinory/                    仅宿主机器级状态：Runner 配置、MCP 子进程归属和协议诊断
  default/                     默认用户工作项目
  projects.json               注册项目列表及宿主管理的执行模式
  logs/                       启动与服务日志
  runtime-home/               第三方进程主目录、配置和临时目录
```

`.pi` 本身就是全局配置目录，不再套 `.pi/agent`。`.pi/extensions` 与 `.pi/apps` 是有效安装位置；`.pi/cache` 是可重建缓存。全局 `.pi/pinory` 只保存必须归属 Pinory 宿主机器的状态，不存放项目授权、共享关系、会话或后台业务记录。会话保存在所属项目的 `.pi/sessions` 和 `.pi/sessions-trash`。

项目 `.pi/sessions-trash` 在删除会话时创建，保存的是移走的原始会话文件，不是另一份聊天副本。移入暂存时将文件修改时间更新为当前时间；每次成功删除会话后，按文件修改时间顺便清理存放超过 7 天的会话文件，不另建删除时间记录，不设后台定时任务。移动不会重置原文件的创建时间，因此不能直接以创建时间判断暂存时长。没有新的删除操作时，过期记录留到下次删除时清理。清理只检查普通 `.jsonl` 文件，不递归进入子目录或跟随链接；清理失败记录日志，不把已经完成的会话删除报告为失败。目前没有回收站列表、恢复按钮或恢复 API；需要恢复时应停服后按原会话文件名移回同一项目的 `.pi/sessions`。删除时已调整的分支父子关系不会因此自动还原，不能将它描述为完整的会话回收站功能。

`backups` 不是当前程序自动创建或写入的标准目录，也没有定时全量用户数据备份功能。手动备份可自行选择位置。

全局 `.pi/pinory` 保存机器级 Runner 设置、宿主启动的 MCP 子进程归属和不绑定项目会话的协议诊断。它不是缓存，删除可能丢失 Runner 设置或妨碍异常子进程识别。安装目录根部的 `reports` 只保留明确要求交付的设计与审查报告，不用于堆放自动验证产物，也不随正式程序发布。

| 路径 | 内容与保留要求 |
| --- | --- |
| `.pi/settings.json`、`models.json`、`auth.json` | 持久用户级资产，应备份 |
| `.pi/data` | 扩展数据库、账号/Profile、附件及扩展依赖；按扩展卸载选项清理。Windows/WSL 等权限语义不可靠时，隔离容器可用项目私有卷承载某个扩展的 `dependencies` 子目录，扩展看到的路径仍属于自己的数据目录 |
| `.pi/cache/mcp-tools` | MCP 工具 schema 缓存 |
| `.pi/cache/model-catalog-cache.json` | 供应商目录缓存，不是模型配置 |
| `.pi/cache/{npm-cache,pnpm-store,pip-cache,corepack,xdg}` | 下载与第三方缓存 |
| `.pi/pinory/security` | 项目授权、待处理审批、权限用量、来源权限和执行审计 |
| `.pi/pinory/workspace-access.json` | 本项目来源的文件范围、跨项目共享及合作交付 |
| `.pi/pinory/mcp-plans`、`background.sqlite`、`background-repairs` | 项目运行计划和后台任务恢复信息；活跃记录不能清理 |
| `.pi/pinory/collaboration` | 本项目发起的合作任务、票据及分工产物 |
| `.pi/pinory/media-tasks.json` 与 `.bak` | 本项目媒体任务账本及有效快照，是持久状态，不是缓存 |
| `.pi/pinory/platform-activity.json`、`platform-reminders.json`、`app-launches.json` | 本项目 App 活动、提醒选项和快捷入口 |
| 全局 `.pi/pinory` | Runner 配置、宿主 MCP 子进程归属、宿主协议诊断；不能随单个项目迁移 |
| `runtime-home` | HOME、USERPROFILE、AppData、XDG 配置/数据、证书、已安装 npm 工具及 Temp |

媒体账本保存任务 ID、请求哈希、状态、模型、时间、会话 anchor 和结果位置，用于服务重启后的恢复与防止重复收费；不保存提示词、API Key 或图像内容。已结束记录按 14 天和 200 条双重上限清理，主文件损坏时可从快照恢复。来源 URL 可能含签名，按用户数据保护。

`runtime-home` 不能整体视为缓存。证书、第三方配置与 `npm-global` 中的已安装工具需要保留。下载缓存通过统一环境变量指向 `.pi/cache`；不遵守环境变量的第三方工具需按自身接口处理。`PINORY_CACHE_DIR`、`PINORY_RUNTIME_HOME` 可显式覆盖对应位置。启动不自动扫描旧安装，不保留旧布局回退；历史数据调整属于停服后的明确维护操作。

## 用户工作项目

项目由用户选择的 cwd 决定，可以在用户数据根目录内，也可以在其他获准路径。`projects.json` 中注册的工作项目不是旧安装，不可按目录名称删除。

```text
<project>/.pi/
  sessions/, sessions-trash/   当前项目会话与防误删暂存
  session-index/               当前项目会话列表的可重建元数据索引
  app-agent-sessions/          当前项目 App 专属 Agent 会话绑定
  pinory/                      当前项目授权、共享、MCP、后台、协作、媒体和 App 运行数据
  settings.json
  AGENTS.md, SYSTEM.md, APPEND_SYSTEM.md
  skills/, prompts/
  extensions/, apps/
  data/<kind>.<id>/
  tmp/                         该项目的受管临时资产
```

扩展数据使用 `plugin.<id>` 或 `app.<id>`，例如 `.pi/data/app.pinory-browser`。未声明 `dataScopes` 默认项目层；项目包不能取得全局数据层，全局包可声明项目/全局，系统包还可声明只读系统层。安装层与数据层是不同概念。自有合法数据层在目录限制及隔离下仍按统一规则挂载，失败拒绝运行。详细规则见 [扩展数据作用域](plugin-data-scopes.md)。

普通业务文档与生成结果放在用户项目目录。聊天上传默认放 `<project>/Attachments`；压缩引用图及大 MCP 结果属于项目 `.pi/tmp`，由各自保留规则清理。项目规则写在 `.pi/AGENTS.md`，Pinory 忽略项目根目录同名文件。

隔离执行的 `/tmp` 是 Runner 为当前任务提供的临时 tmpfs；任务结束后丢弃，不会在项目里创建 `tmp` 目录，也不用于跨调用传递文件。项目 `.pi/tmp` 只放宿主明确管理、需要在后续调用中继续处理的临时产物，并按各自保留规则清理；扩展自己的运行数据和依赖放在该扩展的数据目录。扩展代码应保存项目相对路径或稳定文件引用，不能保存本机或容器的执行路径；规则见[跨语言 Host API](extension-backends.md#文件路径与稳定引用)。

文件 App 默认不把 `.pi`、`.git`、宿主状态及其他扩展私有数据作为普通业务位置展示。为文件 App 开启通用“修改项目配置”权限后，可以展示和修改项目 `.pi`；其中 `.pi/pinory` 的授权及宿主控制记录仍不可访问，`.git` 的原有过滤规则不变。逐层目录读取、分页与显式搜索不自动加入模型上下文。宿主分配给文件 App 自己的数据仍按身份可用；这不授予整个 `.pi`。业务共享与范围见[权限](security.md)及[共享与协作](collaboration.md)。

## 内置资源与运行组件

```text
resources/prompts             内置默认提示词
resources/skills              内置独立 Skill
resources/extensions          内置系统插件
resources/apps                内置系统 App
resources/extension-runtime   App/插件共用的可构建 SDK 与运行组件
resources/.pi/data            随包分发的扩展只读系统数据（本机不限范围 Agent 可按审批设置修改）
resources/themes              内置主题
runtime/tools/<工具>/<版本>/<系统>-<架构>  版本化随包工具（fd、rg）
```

资源层只代表可用，启用状态由配置决定。`app/core/pi-extensions` 是宿主向 Pi 注入的内部桥接，不是用户安装目录。App 与插件安装包不能通过相对导入寻找宿主源码，发布包在系统、全局、项目三层使用同样的代码。

便携解释器、Bash、搜索工具和浏览器统一放在安装级 `runtime`（可用 `PINORY_RUNTIME_DIR` 覆盖）。支持直接布局与语言版本子目录。Node/Python 优先显式指定的兼容解释器，其次 runtime 中兼容版本，最后校验固定版本后下载，不自动回退系统解释器。Git 使用系统 PATH 中的版本，不放进 `runtime`。完整流程与私有依赖见[运行环境](runtime-environments.md)。`.pi/runtime` 不承载解释器，`.pi/bin` 不作为上游自动下载目录。

`.pi/npm` 和 `.pi/git` 若由 Pi 的资源包管理产生，属于资源来源缓存，不能与解释器混淆。Node 依赖通过包自身发行或扩展私有数据目录准备，不在多个扩展间共享一个环境。

浏览器界面、操作工具、Workflow、账号/Profile 和内置 Skill 属于 `resources/apps/pinory-browser` App，项目 Worker 与授权宿主桥属于 `app/builtin-apps/browser`。浏览器可执行组件位于 `runtime/browsers`，App 私有数据保存在对应项目/全局的 `app.pinory-browser` 目录。扩展执行时只读挂载共享运行组件、可写挂载自有数据；负责下载浏览器的宿主受管进程需要可写 runtime 挂载，不复制浏览器到项目数据。容器/bubblewrap 中路径由 Runner 映射，macOS sandbox 保持宿主路径。见 [浏览器规则](browser.md)。

Docker 将程序放 `/app`，用户数据放 `/data`，`/app/runtime` 持久挂载到宿主机运行环境目录。Pinory 主服务镜像用自带 Node 启动 Core；Runner 与扩展需要的 Linux 环境单独按版本、系统和架构保存在共享 `runtime`，不会把镜像里的解释器注册进去。详见[Docker 部署](docker.md)和[运行环境](runtime-environments.md)。

## 保留与清理

源码、资源、正式文档、脚本、测试与锁文件纳入 Git；用户数据、runtime、node_modules、构建/发布产物与自动报告不提交。明确要求交付的设计报告可单独提交。

先识别写入者和数据职责，再清理。活跃会话、项目、凭据、扩展数据、备份与运行 ownership 不得因“旧”或“临时”字样直接删除。删除已确认废弃的测试产物、缓存或空目录要核对绝对路径；用户资产迁移需校验冲突和内容，不添加永久兼容目录。移动用户数据根目录时须一起处理 `projects.json` 的真实工作路径，不擅自更改项目标识或会话引用。

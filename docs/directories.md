# 目录规范

Pinory 的目录原则是：程序、内置资源、用户数据、绿色运行时分离。升级程序时不覆盖用户数据。

## 总体结构

```text
F:\PiAgentUI
  app\                         Pinory 程序代码
    core\                      后台运行核心
      pi-extensions\           注入 PiAgent 会话的内部扩展
    ui\                        前端界面
    server\                    HTTP API 适配层
  resources\                   Pinory 内置默认资源
    prompts\
    skills\
    extensions\
    apps\
    themes\
    presets\
  docs\                        Pinory 文档
  scripts\                     启动、停止、诊断脚本
  node_modules\                程序主体依赖（pnpm hoisted 布局）
  runtime\                     绿色运行环境
  userdata\                    用户数据总入口
  start.cmd
```

Docker / Linux 生产部署中的对应结构：

```text
/app                          Pinory 程序、resources、dist、node_modules
/data                         用户数据总入口，对应 PINORY_HOME
```

Windows 便携包可以带 `runtime`；Linux/Docker 默认使用系统或镜像中的 Node/Git/Python。

## userdata

`userdata` 是用户资产根目录，备份和迁移时优先保留。

```text
userdata\
  .pi\                        用户全局配置、模型、会话
    cache\                    应用统一缓存（MCP 清单、模型目录、npm/pnpm/pip/Corepack、XDG）
    pinory\                   运行计划、worker 归属记录和迁移冲突归档
  default\                    默认项目工作目录
  projects.json               Pinory 项目助手列表
  logs\                       日志
  backups\                    应用生成的项目/会话备份
  runtime-home\               子进程主目录、工具配置、已安装工具和临时文件
```

`userdata\.pi` 是用户全局配置/数据目录，不是某个名叫 `agent` 的项目助手目录。

Pinory 将 Pi 和宿主作为同一个应用管理：全局配置与持久资产放在 `.pi`，应用可控的缓存统一放在 `.pi/cache`，内部运行记录放在 `.pi/pinory`。不再使用同级 `.pinory` / `.piagentui` 目录，也不在 `runtime-home/tool-cache` 维护第二份缓存。Pi 原生的会话、Skills 和插件目录契约保留。主要职责是：

| 目录/文件 | 内容与保留要求 |
| --- | --- |
| `.pi/settings.json` | Pi 全局配置与 `pinory` 命名空间下的宿主配置；Web 入口规则只有这一处来源。 |
| `.pi/models.json`、`.pi/auth.json`、`.pi/sessions` | 模型、凭据、会话等持久资产，应备份。 |
| `.pi/skills`、`.pi/prompts`、`.pi/extensions`、`.pi/data` | 用户全局资源与插件数据，应备份。 |
| `.pi/cache/mcp-tools` | MCP 工具 schema 缓存，用于不连接 server 的工具目录加载。 |
| `.pi/cache/model-catalog-cache.json` | 供应商模型目录缓存，按接口、地址和账号隔离；不是用户的模型配置。 |
| `.pi/cache/xdg` | 遵循 XDG 的工具/模型缓存，与 MCP 缓存共用一个根目录。 |
| `.pi/cache/{corepack,npm-cache,pnpm-store,pip-cache}` | 包管理器下载缓存，所有组件与子进程使用同一环境变量来源。 |
| `.pi/pinory/mcp-plans` | 按项目生成的 MCP 运行计划。 |
| `.pi/pinory` 下的 worker 归属记录 | 异常退出后识别应用启动的孤立 worker，进程存活期间不得直接清空。 |
| `logs` | 启动器和服务的诊断输出，独立于会话和用户项目。 |
| `backups` | 应用保留的项目/会话备份；不能仅因名称像旧数据就删除。 |
| `runtime-home` | 子进程 HOME、工具配置和临时文件；`npm-global` 是已安装工具，不属于下载缓存。 |

本机 `pi-20260714`、`pi-20260717`、`pi-cwd-20260613` 是 `projects.json` 中登记的活动项目工作目录，含附件、知识和生成结果，不能把它们当作旧版 Pi 安装目录清理。项目可以位于任意用户选择的路径；默认项目仍位于 `default`。

旧 `.pinory` / `.piagentui`、`.pi/model-catalog-cache.json`、`runtime-home/.cache` 和 `runtime-home/tool-cache` 会在所有旧服务停止后的首次启动迁移。正常启动只检查固定路径是否存在，不扫描整个 userdata，也不联网刷新 MCP。同名同内容的文件去重；同名不同内容保留新位置的数据，旧内容归档在 `.pi/pinory/migration-conflicts`，不会覆盖或悄悄丢弃。符号链接、目录重叠和文件占用等异常明确报错；不要在旧服务仍运行时执行迁移。

`PINORY_CACHE_DIR` 可覆盖统一缓存根目录，旧 `PIAGENTUI_CACHE_DIR` 兼容；默认值为 `PINORY_HOME/.pi/cache`。工具环境变量和 MCP 缓存读取使用同一个值。第三方工具不遵守缓存环境变量而自行写入 HOME 的文件，需要按该工具的接口处理，不能把整个 HOME 当缓存搬走。

当前仍有其它历史布局：媒体任务账本在 `.pi/runtime`，项目列表在 userdata 根目录，`logs` 中留有早期截图和历史命名，另有需要单独审查来源的 `.pi/agent`。新的诊断截图和验证报告应写入 `reports`，不要继续混入 `logs`。本轮不移动项目或修改项目标识、会话索引和绝对路径引用。

`userdata\.pi\settings.json` 的 `pinory.web` 统一管理开发入口与生产后端允许/拒绝的主机名，具体字段见 `startup-runtime.md`。入口配置属于用户数据，升级程序不覆盖；不用编辑 `vite.config.ts`。

`userdata\.pi\runtime\media-tasks.json` 是图片和视频后台任务的小型状态账本，`media-tasks.json.bak` 是上一版有效快照。账本保存任务 ID、请求哈希、状态、时间、模型标识、会话分支 anchor 和结果路径；生成结果还可包含来源 URL、已知到期时间和内容哈希，用于后续引用相同图片。这些来源元数据不写入聊天消息，不保存提示词、API Key、参考图内容或 Base64；来源 URL 可能带上游签名参数，应与其它 userdata 一样仅留在本地。已结束记录按 14 天和 200 条双重上限清理。主账本不完整时从快照恢复；两者都不可写时拒绝启动新的收费媒体任务。它是持久状态而非缓存，必须在服务重启后用于报告“上游状态未知”和阻止误判，不能随着缓存清理删除。

`userdata\runtime-home` 承载子进程的 `HOME`、`USERPROFILE`、`AppData`、XDG 配置/数据、已安装全局 npm 工具和临时目录。XDG 缓存与 npm/pnpm/pip/Corepack 下载缓存已通过环境变量指向 `.pi/cache`。本机这里还存在代理工具证书等配置，不能声称整个 `runtime-home` 都可随意删除。清理空间时先停服务，按目录职责清理缓存或 `Temp`，保留工具配置、证书和已安装工具。

## 项目目录

项目边界由 cwd 决定。项目级配置放在当前项目的 `.pi` 目录：

```text
<cwd>\.pi
  settings.json
  AGENTS.md
  SYSTEM.md
  APPEND_SYSTEM.md
  skills\
  prompts\
  extensions\
  data\
```

普通项目资源放在项目根目录下，不写入 `.pi`。聊天输入框上传的附件默认保存到：

```text
<cwd>\Attachments
```

项目内已有大图被引用且需要压缩时，Web 会把压缩副本放到 `<cwd>\.pi\tmp`。这是系统临时目录，服务端会自动清理 7 天前的旧文件；普通文档、图片、生成结果仍不应主动写入 `.pi`。

项目根目录 `AGENTS.md` 在 Pinory 中忽略。项目规则写入 `<cwd>\.pi\AGENTS.md`。
文件上传的文件保存到用户当前打开的普通项目目录；整个 `<cwd>\.pi` 在文件管理界面中只读，不允许通过新建、上传、编辑、移动或删除入口修改。上传或文件操作完成后，Web 只刷新已经显示的目录，不建立 watcher 或扫描整棵项目树。

左侧工作目录和完整文件都使用逐层目录 API。深层目录在用户展开或进入时读取，大目录按页加载；文件名称搜索也是显式触发的有界扫描。这些界面数据不会自动加入聊天历史或模型上下文。

## resources

`resources` 只放 Pinory 内置资源，不放用户数据。

```text
resources\prompts             内置默认提示词
resources\skills              内置默认 skills
resources\extensions          内置系统插件
resources\themes              内置主题
resources\presets             内置预设
```

下载后由整个安装共享、且可重新生成的组件不属于 `resources`，统一放在 `runtime`。例如内置浏览器服务使用：

```text
runtime\browsers\fingerprint-chromium
```

浏览器账号、Cookie 和 Profile 是用户数据，不是程序资源。默认保存在 `<cwd>\.pi\data\pi-browser-automation`；
只有显式选择全局作用域的数据才保存在 `userdata\.pi\data\pi-browser-automation`。

内置系统插件放在 `resources\extensions` 只代表“可用”，不代表自动加载。`app\core\pi-extensions` 是 Pinory core 自己注入 PiAgent 会话的内部桥接扩展，不给用户安装插件使用。

## runtime

`runtime` 是绿色运行工具层。

```text
runtime\node
runtime\git
runtime\python
```

这里的 `git` 是 Git Bash / Git 工具层；`node` 是 Node.js runtime。它们不是 package 存储目录。
`python` 必须是带 `Lib\site-packages` 和 `pip` 的完整运行时，不使用只含 `_pth` 的 embeddable 裁剪版；便携启动时 `python` 与 `pip` 都应解析到 `runtime\python`。

## package 与 runtime 的区别

package 存储：

```text
userdata\.pi\npm
userdata\.pi\git
<cwd>\.pi\npm
<cwd>\.pi\git
```

runtime：

```text
runtime\node
runtime\git
runtime\python
```

一句话：`.pi\npm` / `.pi\git` 是可加载资源包来源缓存，`runtime` 是运行工具。

core 会把实际存在的便携 Node/Git/Python 目录放到继承的 PATH 前面，使后端、Agent、channel 和插件子进程使用同一套运行环境；目录不存在时继续使用部署环境提供的工具。

## Git 边界

纳入 Git：

```text
app\
resources\
scripts\
docs\
package.json
pnpm-lock.yaml
.npmrc
vite.config.ts
tsconfig.json
README.md
start.cmd
```

不纳入 Git：

```text
node_modules\
runtime\
userdata\
dist\
.vite\
*.log
```

Docker 部署时 `/data` 是容器数据卷，也属于用户数据，不纳入程序 Git。

## 删除规范

删除用户数据前先改名，不直接删除：

```text
xxx -> xxx.old-YYYYMMDD
```

尤其不要直接删除：

```text
userdata\.pi\sessions
userdata\.pi\models.json
userdata\.pi\settings.json
userdata\.pi\data
<cwd>\.pi\settings.json
<cwd>\.pi\data
```

功能模型旧配置首次加载时，直接迁移内部能力与协议声明、移除旧的默认生成规格，不创建自动备份文件。可选参数偏好可在功能模型设置页编辑和清空，保存在 `models.json` 的功能模型 `defaults` 中；设置页保存其它字段时会保留它们。页面控件位于 `app/ui/components/CapabilityParameterSettings.vue`，共用读取、校验和合并规则位于 `app/shared/capability-request-defaults.ts`。配置和迁移规则见 [models.md](models.md#参数设置与配置迁移)。

内置浏览器实现位于 `resources/browser`；Hermes launcher/许可位于 `resources/browser-display`。旧 `resources/extensions/pi-browser-automation` 仅保留兼容路径。`workflow-runs`、账号/Profile 和 workflow-inputs 保持旧格式和路径。严格容器/bubblewrap 将项目映射到 `/workspace`，源码以只读 `/pinory/resources` 挂载，可变浏览器 runtime 写入 `/workspace/.pi/data/pi-browser-automation/browser-runtime`；macOS sandbox 保留宿主路径，不能误用容器挂载路径。参见 [browser.md](browser.md)。

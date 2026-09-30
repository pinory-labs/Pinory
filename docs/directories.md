# 目录规范

PiAgentUI 的目录原则是：程序、内置资源、用户数据、绿色运行时分离。升级程序时不覆盖用户数据。

## 总体结构

```text
F:\PiAgentUI
  app\                         PiAgentUI 程序代码
    core\                      后台运行核心
      pi-extensions\           注入 PiAgent 会话的内部扩展
    ui\                        前端界面
    server\                    HTTP API 适配层
  resources\                   PiAgentUI 内置默认资源
    prompts\
    skills\
    extensions\
    apps\
    themes\
    presets\
  docs\                        PiAgentUI 文档
  scripts\                     启动、停止、诊断脚本
  node_modules\                程序主体依赖（pnpm hoisted 布局）
  runtime\                     绿色运行环境
  userdata\                    用户数据总入口
  start.cmd
```

Docker / Linux 生产部署中的对应结构：

```text
/app                          PiAgentUI 程序、resources、dist、node_modules
/data                         用户数据总入口，对应 PIAGENTUI_HOME
```

Windows 便携包可以带 `runtime`；Linux/Docker 默认使用系统或镜像中的 Node/Git/Python。

## userdata

`userdata` 是用户资产根目录，备份和迁移时优先保留。

```text
userdata\
  .pi\                        用户全局配置、模型、会话
  default\                    默认项目工作目录
  projects.json               PiAgentUI 项目助手列表
  logs\                       日志
  runtime-home\               便携子进程主目录、临时文件和工具缓存
```

`userdata\.pi` 是用户全局配置/数据目录，不是某个名叫 `agent` 的项目助手目录。

`userdata\.pi\runtime\media-tasks.json` 是图片和视频后台任务的小型状态账本，`media-tasks.json.bak` 是上一版有效快照。账本保存任务 ID、请求哈希、状态、时间、模型标识、会话分支 anchor 和结果路径；生成结果还可包含来源 URL、已知到期时间和内容哈希，用于后续引用相同图片。这些来源元数据不写入聊天消息，不保存提示词、API Key、参考图内容或 Base64；来源 URL 可能带上游签名参数，应与其它 userdata 一样仅留在本地。已结束记录按 14 天和 200 条双重上限清理。主账本不完整时从快照恢复；两者都不可写时拒绝启动新的收费媒体任务。不要把它们移动到 `runtime-home`，因为后者允许作为可重建缓存整体删除，而媒体任务状态需要在服务重启后用于报告“上游状态未知”和阻止误判。

`userdata\runtime-home` 只承载 Agent、插件和命令行工具按系统环境变量生成的运行文件。`HOME`、`USERPROFILE`、`AppData`、XDG、临时目录以及 npm/pnpm/pip/Corepack 缓存都收口在这里，不再直接散落到 `userdata` 根目录。该目录不包含会话、项目、模型配置、插件数据或生成结果；空间不足时可以在 PiAgentUI 停止后整体删除，后续按需重建。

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

项目根目录 `AGENTS.md` 在 PiAgentUI 中忽略。项目规则写入 `<cwd>\.pi\AGENTS.md`。
文件工作台上传的文件保存到用户当前打开的普通项目目录；整个 `<cwd>\.pi` 在文件管理界面中只读，不允许通过新建、上传、编辑、移动或删除入口修改。上传或文件操作完成后，Web 只刷新已经显示的目录，不建立 watcher 或扫描整棵项目树。

左侧工作目录和完整文件工作台都使用逐层目录 API。深层目录在用户展开或进入时读取，大目录按页加载；文件名称搜索也是显式触发的有界扫描。这些界面数据不会自动加入聊天历史或模型上下文。

## resources

`resources` 只放 PiAgentUI 内置资源，不放用户数据。

```text
resources\prompts             内置默认提示词
resources\skills              内置默认 skills
resources\extensions          内置系统插件
resources\themes              内置主题
resources\presets             内置预设
```

下载后由整个安装共享、且可重新生成的组件不属于 `resources`，统一放在 `runtime`。例如浏览器插件使用：

```text
runtime\browsers\fingerprint-chromium
```

浏览器账号、Cookie 和 Profile 是用户数据，不是程序资源。默认保存在 `<cwd>\.pi\data\pi-browser-automation`；
只有显式选择全局作用域的数据才保存在 `userdata\.pi\data\pi-browser-automation`。

内置系统插件放在 `resources\extensions` 只代表“可用”，不代表自动加载。`app\core\pi-extensions` 是 PiAgentUI core 自己注入 PiAgent 会话的内部桥接扩展，不给用户安装插件使用。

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

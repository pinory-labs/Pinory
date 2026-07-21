# 插件管理

本文档是 PiAgentUI 插件规则的主入口。插件目录、启用、配置、后台生命周期、OpenClaw 迁移和系统插件边界都以这里为准。

## 核心原则

插件管理遵循三条规则：

```text
目录存在不等于加载
启用清单存在才进入运行范围
禁用后必须不 import、不监听、不连接、不注册工具、不占后台资源
```

插件的安装级别、配置作用域和运行生命周期是三件事：

```text
安装级别：系统 / 全局 / 项目，决定插件文件放在哪里。
配置作用域：系统默认 / 全局覆盖 / 项目覆盖，决定配置如何合并和保存。
运行生命周期：按能力决定，普通插件默认按需执行，少数内置插件才有项目级后台服务。
```

不要把“系统插件”“全局启用”“项目启用”理解成不同生命周期。它们只是文件和配置边界。

## 插件级别

```text
系统插件：resources\extensions
全局插件：userdata\.pi\extensions
项目插件：<cwd>\.pi\extensions
```

系统插件跟随 PiAgentUI 发布，不能删除或卸载，只能启用或停用。全局插件由用户安装，可以卸载，卸载会影响所有项目。项目插件只属于当前项目，只能在当前项目启用或停用，删除项目时可以随项目数据一起删除。

插件管理器位于：

```text
resources\extensions\pi-plugin-manager
```

它是系统插件，只提供界面、商店和导入入口，不能另起一套插件加载、后台服务或安装规则。

## 启用和加载

系统插件和全局插件可以有两个开关：

```text
全局启用：默认所有项目可加载
项目启用：当前项目明确启用
```

项目插件没有全局开关，只能在当前项目启用或停用。后端必须拒绝把项目插件写入全局 settings。

后台任务或外部 channel 属于哪个项目，就按哪个项目的插件启用状态加载，不能依赖 Web 当前选中的项目。

## 配置合并

插件配置按三层计算：

```text
系统默认：plugin.json 的 configSchema.default
全局覆盖：userdata\.pi\settings.json
项目覆盖：<cwd>\.pi\settings.json
```

最终生效值：

```text
系统默认 + 全局覆盖 + 项目覆盖
```

保存时只写差异：

```text
全局配置只保存相对系统默认的差异
项目配置只保存相对“系统默认 + 全局覆盖”的差异
```

配置项恢复到父层相同值时，应从当前作用域的 `config` 中移除，避免把系统默认无意义固定住。

## 运行能力

普通插件启用后，可以通过 manifest 或入口代码提供能力：

```text
配置界面：plugin.json configSchema / uiHints / configPanel
Skill：plugin.json skills
MCP：plugin.json mcp.servers
Server API：plugin.json serverApis
命令和会话事件：插件入口代码注册
```

`plugin.json` 是 PiAgentUI 主格式；没有时可以读取 `openclaw.plugin.json` 并在导入时迁移成 `plugin.json`。运行时不保留两套 manifest 规则。

`configPanel` iframe 的 URL 固定带 `theme=light|dark`。配置面板应在首屏读取该参数并设置自己的 `color-scheme` 和配色；用户切换主题时 iframe 会按新参数重新加载，主 UI 不为具体插件维护主题特例。

插件如果需要给 Web、Agent 或配置面板提供管理接口，必须在 `serverApis` 声明：

```json
{
  "serverApis": {
    "api-id": {
      "entry": "./lib/server-api.ts",
      "handler": "handleServerApi"
    }
  }
}
```

调用统一使用 `POST /api/plugin-api`，请求体带 `projectId` 或 `cwd`、`pluginId`、`apiId` 和插件自己的参数。`app\server` 不新增插件专属路由，`app\core` 不 import 具体插件实现。只有插件自己目录里的代码可以包含插件业务逻辑。

Plugin code must not import PiAgentUI private app modules such as `app/core`, `app/server`, or the removed `app/plugin-api`. Runtime capabilities are provided by the host-injected API exposed through `resources/plugin-runtime/piagentui-host.ts`. `/api/plugin-api` is only the HTTP management endpoint; it is not a source module for plugins to import.

## 后台生命周期

普通第三方插件默认没有后台生命周期：启用后只在项目会话需要时加载，禁用后不加载、不监听、不预热。

只有确实需要后台资源的项目级服务才进入后台服务宿主，例如长期监听、长连接、项目预热或缓存 worker。服务必须具备明确的 `start/stop` 边界，并且由插件代码在确认需要时注册；不能只靠 manifest 字段让系统自动常驻。

后台服务注册必须包含：

```text
cwd：项目目录
pluginId：插件 ID
serviceId：插件内唯一服务 ID
signature：影响服务行为的配置签名
start：启动函数
stop：停止函数
```

宿主按 `cwd + pluginId + serviceId` 保持单例。相同签名重复启动会复用已有实例；签名变化会先停止旧服务再启动新服务。`idleTimeoutMs` 是可选项：不传表示项目活跃期间保持常驻；传入后才按空闲时间释放，适合缓存或低频预热 worker，不适合 channel 监听。

用户不需要理解 `serviceId`、签名或后台生命周期。界面也不提供通用后台进程管理器。插件需要监听时，应在自己的配置面板里用业务语言表达，例如“微信自动监听”“飞书自动监听”。

当前内置项目服务：

```text
pi-channels：微信 / 飞书监听，插件启用并完成绑定或配置后按项目启动。
mempalace：自动搜索开启且已有可搜索索引时，项目进入后异步预热 MCP worker。
pi-knowledge：项目进入后异步触发自动索引，检索仍按需执行。
```

`pi-tasks` 是项目级后台服务：调度器由 `projectServices.scheduler` 启动，命令和工具仍由普通插件入口在会话内注册。自动任务不依赖 Web 当前项目；只有 `current-session` 投递需要活动交互会话，后台项目会延后这类任务。

第三方或 OpenClaw 插件没有 PiAgentUI 可识别的项目服务入口时，默认策略是按需加载、按需调用，不自动常驻、不自动预热、不自动监听。

## Channel 边界

channel 是插件能力，不是 Web 前端的一部分。微信、飞书、HTTP webhook 等平台连接由系统插件实现；当前内置插件是：

```text
resources\extensions\pi-channels
```

`pi-channels` 负责扫码绑定、平台 API、轮询或 WebSocket、群聊策略、媒体落盘、消息去重和外部平台投递。插件禁用时不动态加载、不监听、不连接外部平台、不启动回复 worker。

PiAgentUI 当前保留 `app\core\channel` 作为内部共享桥，负责 channel 会话 ID、任务通知目标快照、回复 worker 和项目会话运行路径。它不是微信或飞书平台逻辑，也不是给某个插件写的特殊平台实现。现在把这层强行搬进插件会增加额外桥接层，并影响任务提醒和 channel 会话复用，收益不高。

channel 附件只在 core 暴露通用契约：`ChannelAttachment = { path, name?, mimeType? }`。core 可以从本轮工具结果和最终回复中提取当前会话目录策略允许访问的真实文件路径，也可以让任务通知显式传入附件；但上传、加密、媒体 key、消息类型和平台限制必须由 channel 插件处理。新增平台时扩展插件，不改 core 平台分支。

因此当前边界是：

```text
平台逻辑在 pi-channels 插件内。
附件平台发送在 pi-channels 插件内。
项目会话回复桥和任务通知快照在 PiAgentUI 内部共享。
外部消息最终走对应项目 cwd 的同一套会话运行路径。
```

channel 回复不读取 Web 当前模型下拉框；没有显式 channel 模型配置时，使用全局默认模型。配置了 channel 主力模型和备用模型时，worker 会在项目会话里切换到指定模型并按备用顺序重试。

同一项目可以绑定多个 channel。每个 channel 共享同一个项目运行环境，但使用独立会话空间和数据子目录：

```text
<cwd>\.pi\data\pi-channels\wechat
<cwd>\.pi\data\pi-channels\feishu
```

## Skill 边界

普通 Skill 和插件附带 Skill 是两条通道：

```text
普通 Skill：resources\skills、userdata\.pi\skills、<cwd>\.pi\skills
插件附带 Skill：插件 manifest 的 skills 字段
```

OpenClaw 的 `workspace\skills` 不作为 PiAgentUI 运行时扫描目录。需要兼容时，只能作为导入来源，导入后迁移到 `<cwd>\.pi\skills`。

## MCP 边界

MCP 是插件能力，不是独立常驻系统。插件未启用时，不启动 MCP 进程、不连接 HTTP/SSE、不注册工具。插件启用并重载后，只根据缓存注册工具；真正调用 MCP 工具时才连接 MCP server。

MCP 工具名格式：

```text
mcp__<plugin-id>__<server-name>__<tool-name>
```

更细规则见 `mcp.md`。

## OpenClaw 兼容

PiAgentUI 对 OpenClaw 的目标是迁移兼容，不是完整复刻 OpenClaw runtime。兼容应发生在安装或导入阶段，导入后必须落到 PiAgentUI 自己的目录规则。

OpenClaw compatibility must not make installation require manual source edits. The plugin manager should translate supported OpenClaw metadata and layouts into PiAgentUI `plugin.json`, skills, MCP declarations, config schema, and project service entries where possible. Unsupported runtime APIs should be reported as compatibility warnings instead of forcing third-party plugins to import PiAgentUI internals.

当前支持：

```text
plugin.json
openclaw.plugin.json -> plugin.json
configSchema
uiHints
manifest skills
mcp.servers
SKILL.md 或完整 Skill 目录
```

不直接支持：

```text
OpenClaw runtime hook 自动接管
OpenClaw provider 自动注册
OpenClaw channel runtime 自动接管
OpenClaw 安装管理、账号体系和权限策略
workspace\skills 运行时扫描
```

OpenClaw 插件如果依赖 channel、hook、provider 或自定义后台生命周期，需要迁移成 PiAgentUI 插件，或只保留其中能按 PiAgentUI 规则表达的 manifest、MCP、Skill 和配置部分。

## 导入和商店

插件管理器提供本地导入和 OpenClaw 商店入口，执行逻辑由 PiAgentUI 核心 API 完成：

```text
导入插件：复制到 userdata\.pi\extensions 或 <cwd>\.pi\extensions
导入 Skill：复制到 userdata\.pi\skills 或 <cwd>\.pi\skills
```

在线安装 OpenClaw Skill 或插件时，走：

```text
POST /api/plugin-api
pluginId: pi-plugin-manager
apiId: manager
action: openclaw-store-search | openclaw-store-inspect | openclaw-store-install
```

商店源、搜索、安装前检查和安全扫描见 `plugin-stores.md`。现有 `/api/skills/search` 和 `/api/skills/install` 属于 piagent Skill 安装线，不归 OpenClaw 商店安装器接管。

### 事务安装和覆盖

本地导入与 OpenClaw 商店共用同一个受限 Host API 和事务替换器。插件代码不能直接删除目标插件目录，也不能 import `app/core` 实现。每个目标路径的操作在进程内串行执行，流程固定为：

```text
preflight
stage（目标同盘的临时路径）
validate manifest / SKILL.md
stop_resources（定向停止 MCP worker、项目服务和会话资源）
backup（rename 旧版本）
activate（rename staged payload）
refresh（恢复启用状态、强制 tools/list、重建服务）
cleanup
```

`refresh` 失败时删除未激活完整的新版本并把 backup rename 回原路径，然后重新注册旧版本资源。回滚本身失败时保留 backup，不删除最后一份完整旧版本。API 返回 `transaction.phases`，界面或 Agent 可以准确显示失败阶段。

`cleanup` 只发生在新版本已经激活且资源刷新成功之后。如果删除旧 backup 失败，事务保留当前已验证的新版本，并在 `transaction.phases` 中返回 `cleanup: failed`；不能为了清理失败再删除已经工作的版本，也不能用可能已被部分删除的 backup 覆盖它。

覆盖、配置变更和停用前，只停止 PiAgentUI 注册表中与目标 plugin ID/path 对应的 MCP transport，以及监督器跟踪的项目服务。stdio transport 先正常关闭并等待 SDK 的有限退出流程，必要时只终止它自己持有的 PID，并再次有限等待确认该 PID 已退出；不扫描或终止其他 Node 进程。

项目服务更新采用严格停止：仍在执行的 `start` 最多等待 3 秒，`stop` 最多等待 5 秒。启动尚未结束、缺少 stop 导出、stop 报错或 stop 超时时，本次覆盖、配置变更、停用或卸载直接失败，旧插件目录保持不动，服务仍保留在监督器注册表中，不能把“停止状态未知”当作已经释放文件句柄。

非系统插件通过 `POST /api/resources/uninstall` 卸载。卸载同样先把目录 rename 为 backup，确认缓存、会话和服务刷新完成后才删除 backup；刷新失败则恢复原目录。系统插件不提供卸载入口。

插件启用状态存放在 settings 中，不随目录替换而清空。覆盖成功后按原启用状态注册；停用后对应 MCP 缓存和会话工具立即失效。同一会话运行实例内，同一 plugin/server 只有一个启动 promise 和一个 active worker。

## 插件依赖

PiAgentUI 根目录 `node_modules` 只属于程序主体。用户插件不要把依赖安装到根目录。

依赖解析优先级：

```text
插件自己的 node_modules
> 项目 .pi\node_modules
> 用户全局 userdata\.pi\node_modules
> PiAgentUI 根目录 node_modules
```

安装原则：

```text
1. 插件必须声明依赖和版本。
2. 先检查上级是否已有兼容依赖。
3. 兼容就复用，不兼容就装到插件自己的 node_modules。
4. 原生二进制、强版本、容易冲突的依赖优先插件自带。
5. 禁止为了用户插件修改 PiAgentUI 根目录 node_modules。
```

插件需要自带可执行依赖或离线程序时，放在插件自己的目录下：

```text
resources\extensions\<plugin-id>\vendor
```

插件运行数据仍然放项目或用户数据目录，不放 `resources`。

## Plugin Lifecycle

## Plugin Manifest Capabilities

`plugin.json` is the only runtime manifest format. `openclaw.plugin.json` is accepted only as an import source and is migrated to `plugin.json`.

Common fields:

```json
{
  "skills": ["skills/example/SKILL.md"],
  "mcp": { "servers": {} },
  "serverApis": {},
  "projectServices": {},
  "channels": {
    "channel-id": {
      "label": "Display name",
      "description": "Optional description"
    }
  },
  "capabilities": {
    "contracts": {
      "embeddingProviders": ["provider-id"],
      "imageGenerationProviders": ["provider-id"],
      "videoGenerationProviders": ["provider-id"],
      "textToSpeechProviders": ["provider-id"],
      "speechToTextProviders": ["provider-id"]
    }
  },
  "configSchema": {},
  "uiHints": {}
}
```

`channels` is a declaration that the plugin provides channel targets such as WeChat, Feishu, or future webhook platforms. The main Web UI must read channel labels from this manifest field or `uiHints`; it must not hardcode concrete channel names outside approved task UI behavior. Declaring a channel does not start a listener. Loading and listening still follow the plugin enable state and lifecycle rules.

Task reminders and other cross-plugin notifications must resolve channel providers from enabled plugin manifests. They must not hardcode a concrete channel plugin ID such as the built-in channel plugin.

`capabilities.contracts` is a static declaration of plugin-provided capability providers. It mirrors the useful part of OpenClaw manifest contracts, for example `embeddingProviders`, `imageGenerationProviders`, `videoGenerationProviders`, `textToSpeechProviders`, and `speechToTextProviders`. Declaring a capability does not start runtime code by itself. Actual loading still follows the same plugin enabled state and lifecycle rules.

`uiHints` may mark model fields with a purpose so the generic plugin config UI can show the right model list:

```json
{
  "uiHints": {
    "embedding.model.primary": {
      "label": "Embedding model",
      "modelKind": "embedding"
    }
  }
}
```

Allowed `modelKind` values are `chat`, `embedding`, `imageGeneration`, `videoGeneration`, `textToSpeech`, and `speechToText`. Missing `modelKind` means `chat`.

PiAgentUI currently ships built-in execution tools for `imageGeneration`, `videoGeneration`, `textToSpeech`, and `speechToText`. They are disabled by default and are only mounted for a session when the current project enables that tool category and at least one model is configured in the matching capability group. Model definitions stay global in `models.json`; project-level switches only control built-in tool categories and are stored as `piagentui.disabledCapabilityTools` in the project `.pi/settings.json`. Plugin configuration dropdowns still show all configured capability models, even when a project disables a built-in tool category, because model definitions are static configuration.

PiAgentUI uses one runtime rule for all plugins: resolve the final enabled state for each registered project, then run the plugin by its declared lifecycle. The current Web project is not special for background services.

Final enabled state:

```text
project explicit setting > global setting > disabled
```

This means a globally enabled plugin runs for every registered project unless that project explicitly disables it. A project-level explicit setting only affects that project. System, global, and project plugin levels describe file location and management permission only; they do not create separate runtime rules.

`plugin.json` may declare:

```json
{
  "lifecycle": "static | lazy | project",
  "projectServices": {
    "service-id": {
      "entry": "./index.ts",
      "start": "startProjectService",
      "stop": "stopProjectService"
    }
  }
}
```

Lifecycle meanings:

```text
static   Only static resources: Skill, prompt, config schema, docs. No background service.
lazy     Default. Load only when a session/tool actually needs the plugin.
project  Start declared projectServices for every registered project that finally enables the plugin.
```

Project service instances are keyed by:

```text
projectPath + pluginId + serviceId
```

The module may be imported once by Node, but service state must be per project. Project service import/start is queued in the background so multiple enabled plugins do not all compete during startup. A service should not spawn external processes unless the specific project service actually needs them. If `lifecycle` is missing, PiAgentUI treats the plugin as `lazy`. If `lifecycle` is `project` but `projectServices` is missing or invalid, no project background service is started.

Project service start rule:

```text
start must register or schedule work quickly, then return.
Long polling, WebSocket/SSE, MCP worker warmup, indexing, file scanning, and network login checks run in the plugin's own background work.
stop/reload must cancel delayed background work and close active handles.
```

Plugin-owned file watchers, streams, child processes, and other directory handles must be closed by the declared `stop` handler. PiAgentUI does not close arbitrary process-wide watchers because their ownership and watched paths cannot be determined safely.

After `stop_resources`, the transaction yields once so completed close callbacks can release their Windows handles. Backup, activation, and rollback renames retry only transient `EBUSY`, `EPERM`, and `EACCES` failures with bounded backoff (about four seconds total). Other filesystem errors fail immediately, and a handle that remains locked is reported as a `backup` phase failure without changing the old plugin directory.

The supervisor uses one generic bounded-concurrency queue for all project services. It does not know plugin IDs and must not contain plugin-specific branches. A slow third-party start cannot block the whole startup queue indefinitely; the service's real promise is still tracked for later stop/reload, but the queue slot is released after a short wait.

The short wait is not a plugin startup timeout. If a large plugin takes longer than the slot wait, its start task keeps running and can still finish successfully; only the shared queue slot is released so other plugins can proceed.

Fault tolerance must stay cheap:

```text
Normal path: no polling, no health-check loop, no plugin-specific branch.
Slow start: release the generic queue after a short bounded wait.
Stop/reload: wait only briefly for an in-flight import/start, then continue.
Failure scope: one bad plugin must not block Web startup, project switching, other plugins, or normal chat.
```

Plugin authors should make `start` return quickly after registering background work. Long-running listeners, workers, scans, and network checks must be cancelable from `stop`.

Built-in project services:

```text
pi-channels: listener, starts channel listeners and channel notification handler per enabled project.
pi-tasks: scheduler, starts one scheduler per enabled project.
mempalace: memory, warms memory worker per enabled project when useful.
pi-knowledge: indexer, runs project knowledge indexing per enabled project.
```

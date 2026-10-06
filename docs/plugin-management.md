# 插件管理

本文档是 Pinory 插件规则的主入口。插件目录、启用、配置、后台生命周期、OpenClaw 迁移和系统插件边界都以这里为准。

插件数据不得从安装级别或启用范围推导。全局/项目数据的分类、默认读写、合并、删除和审计规则统一见
[`plugin-data-scopes.md`](plugin-data-scopes.md)。插件开发和评审必须先为每类持久化数据选择该契约中的数据类型。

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

系统插件跟随 Pinory 发布，不能删除或卸载，只能启用或停用。全局插件由用户安装，可以卸载，卸载会影响所有项目。项目插件只属于当前项目，只能在当前项目启用或停用，删除项目时可以随项目数据一起删除。

插件管理器位于：

```text
resources\extensions\pi-plugin-manager
```

它是系统插件，只提供界面、商店和导入入口，不能另起一套插件加载、后台服务或安装规则。

浏览器自动化位于：

```text
resources\extensions\pi-browser-automation
```

它是默认不启用的系统插件。启用只让 manifest、Skill、右侧 Browser Panel 和 MCP 声明进入项目运行范围；`lifecycle=lazy` 保证未打开面板、未调用工具时不启动 MCP worker 或浏览器。进入运行范围不等于把 deferred MCP 的全部 schema 立即加入模型请求；准确工具名通过稳定桥接直接调用，未知能力才按需搜索并激活工具，用户无需每轮重复选择浏览器 Skill。Skill 模型可见性、本轮显式选择和工具激活的区别见 [`capability-loading.md`](capability-loading.md)。Windows x64 是当前正式支持平台，普通 Chrome 的 macOS/Linux 路径仍属于实验能力，浏览器二进制不随 Pinory 打包。

## 启用和加载

系统插件和全局插件可以有两个开关：

```text
全局启用：默认所有项目可加载
项目启用：当前项目明确启用
```

项目插件没有全局开关，只能在当前项目启用或停用。后端必须拒绝把项目插件写入全局 settings。

后台任务或外部 channel 属于哪个项目，就按哪个项目的插件启用状态加载，不能依赖 Web 当前选中的项目。

`pi-browser-automation` 的平台选择由运行时完成：Windows x64 和 Linux x64 可使用固定 fingerprint-chromium 构建；Linux/Docker 没有显示环境时默认无头，只有显式要求有头且存在 `DISPLAY` 或 `WAYLAND_DISPLAY` 才启动可见浏览器。插件不会在启用或状态查询时下载浏览器，下载只发生在用户确认的首次 fingerprint 启动。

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
SecretRef 权限：plugin.json secrets.permissions
Secret Provider（仅受信任系统插件）：plugin.json secretProvider
Server API：plugin.json serverApis
命令和会话事件：插件入口代码注册
```

插件自带 Skill 应采用渐进加载。入口 `SKILL.md` 只保留触发、最短流程和硬边界，详细平台说明、API 参数和长操作手册放到 `references/` 并从入口按任务链接。系统 Skill 的长度门禁只覆盖 manifest 声明的 Skill，不扫描依赖 vendor 目录。

可安装插件的 `secrets.permissions` 通常通过 `secretRefConfig` 声明保存 SecretRef 的配置路径和允许动作；固定部署才直接声明完整 `secretRef`。需要在动作执行时由用户选择凭据的插件，可以使用 `secretRefProvider` 声明 Provider 范围，但仍必须限制具体动作，不能借此列出或读取凭据。核心只把有效配置引用或声明的 Provider 范围解析进 MCP runtime plan，缺失或无效引用不会获得 Broker 身份。Provider 管理界面必须使用认证的 Secret Provider 管理接口，不能把秘密值写入 `configSchema`、通用插件配置或 config panel RPC。

`plugin.json` 是 Pinory 主格式；没有时可以读取 `openclaw.plugin.json` 并在导入时迁移成 `plugin.json`。运行时不保留两套 manifest 规则。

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

Plugin code must not import Pinory private app modules such as `app/core`, `app/server`, or the removed `app/plugin-api`. Runtime capabilities are provided by the host-injected API exposed through `resources/plugin-runtime/pinory-host.ts` (`getPinoryHostApi`). The old `piagentui-host.ts` entry and export names remain compatible. `/api/plugin-api` is only the HTTP management endpoint; it is not a source module for plugins to import.

### App 扩展

App 与插件分别安装：内置 App 位于 `resources/apps`，全局 App 位于 `userdata/.pi/apps`，项目 App 位于 `<project>/.pi/apps`，使用独立的 `app.json`。两者共用 `configSchema`、`uiHints`、`configPanel`、作用域合并和保存规则，但 App 在应用分类中独立配置，写入 `apps.entries`，插件写入 `plugins.entries`。App 的连接、状态提交、SSE 通知和布局见 [`apps.md`](apps.md)。文件是内置 App，没有表格演示应用。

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

第三方或 OpenClaw 插件没有 Pinory 可识别的项目服务入口时，默认策略是按需加载、按需调用，不自动常驻、不自动预热、不自动监听。

## Channel 边界

channel 是插件能力，不是 Web 前端的一部分。微信、飞书、HTTP webhook 等平台连接由系统插件实现；当前内置插件是：

```text
resources\extensions\pi-channels
```

`pi-channels` 负责扫码绑定、平台 API、轮询或 WebSocket、群聊策略、媒体落盘、消息去重和外部平台投递。插件禁用时不动态加载、不监听、不连接外部平台、不启动回复 worker。

Pinory 当前保留 `app\core\channel` 作为内部共享桥，负责 channel 会话 ID、任务通知目标快照、回复 worker 和项目会话运行路径。它不是微信或飞书平台逻辑，也不是给某个插件写的特殊平台实现。现在把这层强行搬进插件会增加额外桥接层，并影响任务提醒和 channel 会话复用，收益不高。

channel 附件只在 core 暴露通用契约：`ChannelAttachment = { path, name?, mimeType? }`。core 可以从本轮工具结果和最终回复中提取当前会话目录策略允许访问的真实文件路径，也可以让任务通知显式传入附件；但上传、加密、媒体 key、消息类型和平台限制必须由 channel 插件处理。新增平台时扩展插件，不改 core 平台分支。

因此当前边界是：

```text
平台逻辑在 pi-channels 插件内。
附件平台发送在 pi-channels 插件内。
项目会话回复桥和任务通知快照在 Pinory 内部共享。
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

OpenClaw 的 `workspace\skills` 不作为 Pinory 运行时扫描目录。需要兼容时，只能作为导入来源，导入后迁移到 `<cwd>\.pi\skills`。

## MCP 边界

MCP 是插件能力，不是独立常驻系统。插件未启用时，不启动 MCP 进程、不连接 HTTP/SSE、不注册工具。插件启用并重载后，只根据缓存注册工具；真正调用 MCP 工具时才连接 MCP server。

MCP 工具名格式：

```text
mcp__<plugin-id>__<server-name>__<tool-name>
```

更细规则见 `mcp.md`。

## OpenClaw 兼容

Pinory 对 OpenClaw 的目标是迁移兼容，不是完整复刻 OpenClaw runtime。兼容应发生在安装或导入阶段，导入后必须落到 Pinory 自己的目录规则。

OpenClaw compatibility must not make installation require manual source edits. The plugin manager should translate supported OpenClaw metadata and layouts into Pinory `plugin.json`, skills, MCP declarations, config schema, and project service entries where possible. Unsupported runtime APIs should be reported as compatibility warnings instead of forcing third-party plugins to import Pinory internals.

当前支持：

```text
plugin.json
openclaw.plugin.json -> plugin.json
configSchema
uiHints
manifest skills
mcp.servers
uiPanels
package.json.openclaw.extensions -> runtimeEntries（仅 UI 按需注册）
SKILL.md 或完整 Skill 目录
```

不直接支持：

```text
OpenClaw 非 UI runtime hook 自动接管
OpenClaw provider 自动注册
OpenClaw channel runtime 自动接管
OpenClaw 安装管理、账号体系和权限策略
workspace\skills 运行时扫描
```

OpenClaw 插件如果依赖 channel、hook、provider 或自定义后台生命周期，需要迁移成 Pinory 插件，或只保留其中能按 Pinory 规则表达的 manifest、MCP、Skill 和配置部分。

## 导入和商店

插件管理器提供本地导入和 OpenClaw 商店入口，执行逻辑由 Pinory 核心 API 完成：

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

覆盖、配置变更和停用前，只停止 Pinory 注册表中与目标 plugin ID/path 对应的 MCP transport，以及监督器跟踪的项目服务。stdio transport 先正常关闭并等待 SDK 的有限退出流程，必要时只终止它自己持有的 PID，并再次有限等待确认该 PID 已退出；不扫描或终止其他 Node 进程。

项目服务更新采用严格停止：仍在执行的 `start` 最多等待 3 秒，`stop` 最多等待 5 秒。启动尚未结束、缺少 stop 导出、stop 报错或 stop 超时时，本次覆盖、配置变更、停用或卸载直接失败，旧插件目录保持不动，服务仍保留在监督器注册表中，不能把“停止状态未知”当作已经释放文件句柄。

非系统插件和全局/项目 Skill 通过 `POST /api/resources/uninstall` 卸载。卸载同样先把目录 rename 为 backup，确认缓存、会话和服务刷新完成后才删除 backup；刷新失败则恢复原目录。系统插件和内置 Skill 不提供卸载入口。

插件启用状态存放在 settings 中，不随目录替换而清空。覆盖成功后按原启用状态注册；停用后对应 MCP 缓存和会话工具立即失效。同一会话运行实例内，同一 plugin/server 只有一个启动 promise 和一个 active worker。

## 插件依赖

Pinory 根目录 `node_modules` 只属于程序主体。用户插件不要把依赖安装到根目录。

依赖解析优先级：

```text
插件自己的 node_modules
> 项目 .pi\node_modules
> 用户全局 userdata\.pi\node_modules
> Pinory 根目录 node_modules
```

安装原则：

```text
1. 插件必须声明依赖和版本。
2. 先检查上级是否已有兼容依赖。
3. 兼容就复用，不兼容就装到插件自己的 node_modules。
4. 原生二进制、强版本、容易冲突的依赖优先插件自带。
5. 禁止为了用户插件修改 Pinory 根目录 node_modules。
```

插件需要自带可执行依赖或离线程序时，放在插件自己的目录下：

```text
resources\extensions\<plugin-id>\vendor
```

插件运行数据仍然放项目或用户数据目录，不放 `resources`。

## Plugin Lifecycle

## Plugin Manifest Capabilities

### 右侧插件面板

插件通过静态 manifest 声明右侧面板。宿主不得在 `App.vue` 中按插件 ID 增加分支：

```json
{
  "uiPanels": [
    {
      "placement": "right",
      "id": "browser",
      "label": "浏览器",
      "entry": "./ui/browser-panel.html",
      "icon": "browser",
      "order": 100
    }
  ]
}
```

静态 `uiPanels` 是首选路径。读取 manifest 不执行插件代码，不启动 MCP、project service 或 Agent，也不产生模型 Token。只有用户选中对应 Tab 时才创建 iframe；切换到资源预览、禁用插件或卸载插件后，该面板立即不可加载。

Pinory 同时支持按需捕获 OpenClaw 风格 UI runtime 注册。`plugin.json.runtimeEntries` 或导入时从 `package.json.openclaw.extensions` 迁移出的入口，不参与右栏 Tab 发现；只有该插件 iframe 首次请求 runtime metadata、session action、命名空间 HTTP 或 hosted media URL 时才加载。同一插件的多个入口按 manifest 顺序合并到一个共享注册实例，插件覆盖、禁用和卸载时整体失效。UI runtime 接管以下注册：

```text
registerControlUiDescriptor
registerHttpRoute
registerHostedMediaResolver
registerSessionAction
```

`api.session.controls.registerControlUiDescriptor(...)` 和 `api.session.controls.registerSessionAction(...)` 与旧的平铺注册形式都可捕获。OpenClaw 原生 descriptor 只描述 `id/surface/label/schema/requiredScopes`，不包含 HTML 入口，因此它不会被错误解释成右栏 Tab；iframe 可通过 runtime metadata 接口读取 descriptor 和 action schema，再按自己的界面呈现。session action 的 payload 会在 handler 执行前按声明的 JSON Schema 校验。其他 OpenClaw runtime 注册在 UI-only 加载中为空操作，不能因为右栏交互而启动 provider、tool、channel、service、模型调用或后台监听。

Pinory 兼容的是上述宿主注册契约，不内置完整 OpenClaw SDK 依赖树。runtime 文件若在运行时 import `openclaw/plugin-sdk/*`，插件包必须自行携带或打包对应运行时代码；只有 TypeScript `import type` 的依赖不会进入运行时。这样不会为了未使用的插件把 OpenClaw 整套运行时塞进 Pinory 进程。

OpenClaw Canvas/A2UI 是消息或工具结果的预览协议，不是 `registerControlUiDescriptor` 的 iframe 入口。右侧插件面板可在自己的 HTML 内使用任意前端框架，但本通道不启动 OpenClaw Canvas gateway，也不实现 noVNC、视频流、CDP screencast 或 DOM 镜像。

面板 iframe 通过同源认证 Cookie 加载，并使用 sandbox。宿主注入只读的 `window.__PINORY_PANEL_CONTEXT__`，包含 project/session/plugin/panel 标识以及 action、media、runtime metadata、runtime HTTP 地址。刷新面板只允许读取这些状态，不能创建 Agent session、发送模型请求、写聊天历史或改 Token 上下文。插件代码本身已拥有 Node 级信任，因此 iframe sandbox 主要用于限制意外导航和浏览器能力，不作为恶意插件的安全边界。

面板静态入口和相对 CSS/JS/图片资产必须位于插件真实目录内。宿主同时检查规范化路径和 realpath，拒绝 `..`、绝对路径及符号链接/junction 越界。动态 runtime HTTP 路由统一挂到已认证的 `/api/extensions/ui-runtime/<pluginId>/...` 命名空间，不允许覆盖 Pinory 核心路由。

截图等二进制媒体不得通过 `/api/plugin-api` 或消息 JSON 传 Base64。插件将文件写到：

```text
<cwd>/.pi/data/<pluginId>/ui-panels/<panelId>/<sessionId>/<relativePath>
```

读取使用 `GET /api/extensions/ui-panel/media`。可传相对 `path`，也可传由 `registerHostedMediaResolver` 解析的 `url`；两种方式的最终 realpath 都必须仍在当前 project/plugin/panel/session 媒体目录内。服务端验证登录状态、插件启用状态、project/session 归属、panel 声明、realpath 边界和媒体 MIME 白名单，并返回 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。媒体使用文件流响应，不进入聊天消息和模型上下文。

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

Pinory currently ships built-in execution tools for `imageGeneration`, `videoGeneration`, `textToSpeech`, and `speechToText`. They are disabled by default and are only mounted for a session when the current project enables that tool category and at least one model is configured in the matching capability group. Model definitions stay global in `models.json`; project-level switches only control built-in tool categories and are stored as `pinory.disabledCapabilityTools` in the project `.pi/settings.json`. Plugin configuration dropdowns still show all configured capability models, even when a project disables a built-in tool category, because model definitions are static configuration.

Pinory uses one runtime rule for all plugins: resolve the final enabled state for each registered project, then run the plugin by its declared lifecycle. The current Web project is not special for background services.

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

The module may be imported once by Node, but service state must be per project. Project service import/start is queued in the background so multiple enabled plugins do not all compete during startup. A service should not spawn external processes unless the specific project service actually needs them. If `lifecycle` is missing, Pinory treats the plugin as `lazy`. If `lifecycle` is `project` but `projectServices` is missing or invalid, no project background service is started.

Project service start rule:

```text
start must register or schedule work quickly, then return.
Long polling, WebSocket/SSE, MCP worker warmup, indexing, file scanning, and network login checks run in the plugin's own background work.
stop/reload must cancel delayed background work and close active handles.
```

Plugin-owned file watchers, streams, child processes, and other directory handles must be closed by the declared `stop` handler. Pinory does not close arbitrary process-wide watchers because their ownership and watched paths cannot be determined safely.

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

## 浏览器已升为基础服务

`pi-browser-automation` 是历史兼容入口；它的 lib 文件转发到 `resources/browser/lib`，manifest 不再加载浏览器 Worker、Skill 或 UI。停用/卸载这个兼容插件不会删除核心账号/Profile，已有旧工具限定名继续由核心提供。浏览器 Skill 由 `resources/skills/browser-automation` 独立加载。

插件调用 `pinory.browser.call(toolName, args, options)`，宿主固定实际插件身份与版本指纹，执行时另查 `browser.control`，不能用插件加载授权代替。停用/卸载调用插件会取消其未完成调用和审批，并撤销以该插件为来源的授权。当前 SDK 提供工具调用；尚未提供云浏览器 Provider 注册协议，不能将规划中的扩展点当作已完成 API。配置和维护规则见 [browser.md](browser.md)。

# 扩展架构：插件、App、权限与目录

本文是 Pinory 扩展开发的总入口。App 是插件能力的超集：两者共用发现、配置、Pi 工具注册、Skill、MCP、后台服务、业务 API、授权和生命周期；App 额外提供主工作区 UI 和标准 MCP Apps 交互。App 和插件仍是不同资源，拥有独立安装目录、身份和配置命名空间。App 只接受 MCP 核心协议 `2026-07-28`；插件保留已有版本支持。MCP Apps UI 协议由官方 SDK 独立协商。

## Core 与扩展的边界

公共运行库的源码放在 `resources/extension-runtime/`，只包含可随扩展运行的共享实现；Core 可复用它，但运行库不能反向加载 `app/` 源码。这是源码位置，不是安装后扩展的固定导入地址。项目/全局包直接使用官方 SDK，或将所需共享 helper 纳入自己的发布成品；不得导入宿主源码的相对路径或开发机器绝对路径。宿主能力由运行上下文注入，包资产用 `packageDir` 定位。授权、隔离、会话与模型编排属于 Core，文件预览、下载和任务调度属于各自 App。发布包不包含 `app/` 源码，因此构建检查传递运行依赖，并在没有源码的环境里验证 App 的 MCP 初始化与业务调用。

| 归属 | 职责 |
| --- | --- |
| Core | 项目与会话、模型运行、扩展发现与加载、工具分发、认证与授权、隔离执行、通用传输、生命周期 |
| 插件 | 自己实现工具、命令、Skill、MCP、服务、业务 API，可声明设置面板与辅助面板 |
| App | 插件的全部能力，加主工作区视图和 MCP Apps UI 交互；MCP 接入必须使用新版 |

文件管理、文件预览和任务调度是扩展业务，代码在各自 App 包内。宿主执行扩展注册的工具，不能依赖某个 App 的业务模块或固定包 ID。聊天附件属于会话的输入输出能力，Core 自己维护它，不依赖文件 App。

App 可以按需使用宿主提供的文件选择、项目文件读写和 App 间分享接口；项目文件操作仍受当前目录访问范围约束，单文件上限可从能力信息读取。插件后台不使用这些浏览器界面接口，应使用自己的业务实现和宿主注入能力。文件管理、预览、格式处理和下载仍由 App 实现；宿主不提供可任意读写磁盘的通用文件接口。直接在宿主 Node 进程运行的扩展属于受信任代码；清单和审批不能自动拦截任意 `fs`、网络、子进程调用。强制隔离需要受管执行环境，无法满足隔离的入口应拒绝执行。

扩展合同先定义发现、注册、执行、生命周期和业务归属，权限作为这些执行入口的策略接入。扩展可以使用普通 Node 能力实现业务，不要求每次内部文件或网络操作都先调用宿主授权 API。使用 Pinory 托管的命令、MCP、浏览器等能力时，由对应宿主入口检查该能力；注册给 Agent 的工具可以通过 Pi 的 `tool_call` hooks 接入调用策略。API 传输与操作审批是两个职责。

受控能力共用 [统一权限系统](security.md#来源目标能力与边界)：记住权限按真实来源、能力类别和授权范围匹配，不绑定业务文本、目标扩展、网站或工具参数。宿主启动扩展服务与扩展自身业务分别归属各自来源。完全信任模式省去操作审批，目录、隔离、启用状态、运行身份与保险库锁定仍然有效；扩展 manifest 不需要声明自己可以使用哪些凭据或其它扩展。不得在包内增加另一套审批或来源豁免。

## 安装、配置与身份

| 安装层 | App | 插件 |
| --- | --- | --- |
| 系统 | `resources/apps/<id>/app.json` | `resources/extensions/<id>/plugin.json` |
| 全局 | `userdata/.pi/apps/<id>/app.json` | `userdata/.pi/extensions/<id>/plugin.json` |
| 项目 | `<project>/.pi/apps/<id>/app.json` | `<project>/.pi/extensions/<id>/plugin.json` |

`resources` 是 Pinory 安装资源目录。运行时数据目录可由部署环境指定，上表 `userdata` 表示默认位置。

同一个扩展发布包可以分别安装到任一符合其清单声明的合法层，安装层不改变代码、包内导入路径或构建产物；宿主按实际安装位置注入包目录、项目目录和可用数据目录。系统安装可供该 Pinory 安装下的各项目发现，全局安装可供当前用户的各项目发现，项目安装仅当前项目可见，不会向上注册为全局或系统扩展。数据层声明仍需符合安装层上限，不能通过移动安装包获取超出上限的数据层。

选择键是 `(kind, id)`，同类资源按 **项目 > 全局 > 系统** 选择一个安装。高层包停用或无效时仍遮蔽低层包，不能悄悄加载另一版本。插件支持 Pi 原生独立 `.ts/.js` 入口；App 需要声明 HTML 视图清单。同名 App 与插件可以同时存在，不共享配置、私有数据或后台服务实例。

App 配置在 `apps.entries.<id>`，插件在 `plugins.entries.<id>`。两者共用 `configSchema`、`uiHints`、`configPanel` 和配置合并代码。所有安装层按清单默认值 → 全局设置 → 项目设置合并；项目安装读取上层默认值不扩大其写入范围。App 不放进插件设置。

`enabled` 与 `backgroundEnabled` 分别控制使用和自动后台工作。定时工作使用持久登记和并行队列；持续消息连接单独声明接收器，不能借用 MCP 或前台页面保活。执行身份、账号绑定、取消和资源回收见 [后台工作](extension-background.md)。

宿主扩展配置与扩展内部设置分别管理。接入和运行默认参数使用共享 `configSchema`、`uiHints`、`configPanel` 合同；扩展自己维护的业务设置和数据存放在声明的私有数据层，由包自己的工具、API 或 UI 校验和读写。业务保存不得顺带改写宿主配置，私有数据也不自动套用配置的全局、项目合并规则。这条边界对 App 和插件相同，具体规则见 [配置接入](apps.md#配置接入)。

## 四种目录概念

| 概念 | 决定什么 | 不能决定什么 |
| --- | --- | --- |
| 代码安装层 | 从哪里发现代码、选哪份安装、可声明的数据层上限 | 不代表可以访问整个磁盘 |
| `dataScopes` | 私有数据在哪些层存放 | 不限制全部业务文件只能放在数据目录 |
| 项目权限与隔离 | 收窄扩展受控操作的工作目录，挂载自有数据，决定是否需审批 | 批准不能扩大业务目录硬边界；扩展清单不自设目录权限 |

私有数据直接放在 `.pi/data/` 下：

```text
<project>/.pi/data/app.<id>/       <project>/.pi/data/plugin.<id>/
userdata/.pi/data/app.<id>/        userdata/.pi/data/plugin.<id>/
resources/.pi/data/app.<id>/       resources/.pi/data/plugin.<id>/
```

项目安装最多声明 `project`；全局安装可声明 `project/global`；系统安装可声明 `project/global/system`。系统数据只读。默认声明为 `["project"]`。全局记忆插件可同时存放项目记忆和全局记忆；项目记忆插件没有全局私有数据层。

宿主统一分配数据路径：原生扩展读取 `pinory.data`，受管 MCP 读取注入的目录变量，服务和设置面板读取相同的序列化上下文。包不必自己拼接规则路径。默认写入优先项目、其次全局；系统层不成为写入默认值。合法声明的自有数据在项目限制和隔离下仍可用，隔离执行时显式挂载；准备或挂载失败就报错，不跨层改写，详见 [数据作用域](plugin-data-scopes.md)。

App、插件和 Skill 的一般工作目录由宿主权限设置决定。受控的一般工作目录最终边界是：

```text
项目访问范围
  ∩ 父调用的约束
  ∩ 实际隔离环境的目录根
```

扩展的自有配置和数据仍由宿主按身份和 `dataScopes` 自动分配。自有配置和数据的文件读写无需逐次审批，命令、网络和秘密使用仍独立授权。自动分配只覆盖本扩展目录；访问项目 `.pi` 或其他扩展目录按普通目录权限处理，不能冒充自有数据自动放行。

聊天输入框的文件引用与文件 App 当前浏览目录只是操作目标，不增加权限。用户设置项目访问范围和操作确认。细节见 [数据作用域](plugin-data-scopes.md) 和 [安全与隔离](security.md)。

## 一条加载与执行流程

```mermaid
flowchart TD
  A[扫描系统、全局、项目安装] --> B[按 kind 和 ID 选择一份安装]
  B --> C[验证清单、入口路径、数据层上限]
  C --> D[读取启用状态与有效配置]
  D --> E[通过 Pi 加载工具、命令、hooks 和 Skill]
  D --> F[注册 MCP、项目服务与声明的业务 API]
  D --> G[App 打开视图并建立绑定项目的连接]
  E --> H[Pi 事件与工具调度策略]
  F --> I[验证启用状态并绑定真实身份、项目和父调用]
  G --> I
  H --> J[匹配运行环境并执行扩展自己的业务实现]
  I --> J
  J --> M[调用受控宿主能力时授权实际操作]
  D --> K[停用、更新或卸载]
  K --> L[关闭连接、停止服务、撤销运行资源并刷新注册]
```

运行入口沿用 Pi 的 `DefaultResourceLoader` 和 `additionalExtensionPaths`，导出原生 Pi `ExtensionAPI` 工厂，通过 `pi.registerTool`、`pi.registerCommand`、`pi.on` 注册能力。不会把同一个 factory 再当作另一套 UI `register/activate` 协议执行。工具由扩展注册并实现、宿主管理执行；Pinory 实际运行协议仍是 Pi。

两种资源都使用顶层 `runtimeEntries`、`projectServices`、`serverApis`；App 额外声明 `apps`。不支持另一套嵌套 `runtime` 字段。工具随已启用扩展自动进入可用能力，不另设工具预设。

`lifecycle: "project"` 配合 `projectServices` 声明由宿主管理的后台工作。宿主为已登记项目中有效启用且允许后台运行的扩展安排登记或监听，与界面打开、会话加载和 MCP 连接独立。全局设置提供默认值，项目可以覆盖；定时执行器可复用兼容的实际包，每次执行仍使用各自项目身份，不自动共享业务数据。完整声明和清理规则见[后台工作](extension-background.md)。

`serverApis` 的 Node 模块入口与通用进程入口是同一架构的执行适配器，共用身份、权限、宿主能力和生命周期调度。新增通用能力不得按语言另建实现；两种接入方式的更新与测试要求见[一套能力，两种执行方式](extension-backends.md#一套能力两种执行方式)。HTTP v1 的已发布方法范围以该页为准，不假定覆盖所有 Node 本地辅助接口。

插件的 `configPanel`、静态辅助 `uiPanels` 和通道声明也适用于 App，按资源类型与包 ID 隔开。MCP 的启动与后续工具调用都保留扩展身份、父调用链和连接授权约束，停用后不能继续通过旧 Host API 发起调用。

业务 API 可用 JSON 或 HTTP。App 的标准 MCP 工具、资源及 HTTP URL 都绑定连接的包和项目，界面不能通过参数切到另一 App 或项目。每次请求检查连接、启用状态、声明的入口并传播调用上下文，不再次申请 `app.load/plugin.load`。HTTP 是通用传输，下载、媒体与预览逻辑由扩展实现。包内 MCP handler 使用标准 Web Request/Response，不增加文件或任务专用 API。

App 自身数据读写使用业务 HTTP API，MCP 用于 Agent 协作。静态视图打开、页面就绪和 HTTP 操作不建立后台 MCP 连接；实际协作或显式 MCP 调用时才连接，并复用同包多视图正在建立或已建立的连接。视图使用的 MCP 连接连续空闲 5 分钟回收，实际调用时恢复；连接失败不使 UI 失效，不在后台重试。动态资源入口因需要 MCP 返回 HTML，仍需连接才能加载页面。业务、后台服务和 Agent 工具写入后可调用绑定自身身份的 `pinory.extensions.notifyDataChanged()`，由页面事件连接通知同项目、同 App 的视图，不依赖 MCP 订阅或保活。具体接口及执行中的调用保护见 [App 开发与接入](apps.md#界面自身的数据操作)。

可信本机配置（`trusted-local`）下，JSON、HTTP、包内 MCP handler 与项目服务共用可销毁的本地 Worker 模块图；这个 Worker 只负责模块生命周期，不是安全沙箱。`isolated-strict` 下，JSON、HTTP 和包内 MCP handler 都先完成运行授权，再由受管 Runner 启动 Worker；宿主在 Runner 成功建立并完成数据挂载前不会导入包代码。Runner 不可用、挂载失败或进程退出时直接失败，不回退到宿主进程。外部 stdio MCP 和项目服务沿用同一个受管执行流程。设置面板 RPC 也使用受管进程，启动检查 `process.exec`，不把设置请求当作重新加载扩展。安装包内随 Pinory 发布的系统入口是宿主信任代码；项目层和全局层入口在严格模式下不会进入 Core 的原生加载器。

Worker 只加载当前执行入口需要的能力，并在其生命周期内复用模块。纯项目服务不要求 HTTP 端口；首次 HTTP、JSON 或包内 MCP 请求才建立内部监听。模块共享仅限同项目、同安装包和相同执行约束，不跨权限边界合并。扩展顶层应保持轻量，可选重依赖在业务函数内加载；启动、取消、停止和重载仍使用原合同，无需新增清单字段。插件的 `runtimeEntries` 由 Pi 加载，外部 stdio MCP 使用独立命令，不因托管 Worker 优化而改变。详见 [开发、重载与诊断](apps.md#开发重载与诊断)。

共享 Host SDK 的 `ai.generate` 提供独立模型推理，`agent.start/read/cancel` 提供完整项目 Agent 工作。异步业务用 `agent.capture/release` 保存和释放原会话的回报地址，`agent.start({originId, text})` 提交固定来源的结果。两者都提供给 App 和插件；复用实际扩展身份、模型配置和已有执行策略。UI 通过标准 MCP Apps 消息提交工作、更新上下文或调用工具；[会话归属与回报合同](apps.md#pinory-宿主补充约定) 说明立即发送和异步回报的区别。Core 只处理通用路由与运行，业务流程由包实现。

`host.extensions.discoverResources({ cwd, agentDir, kind?, includeDisabled? })` 可通过 `kind: "app"` 或 `"plugin"` 只查询需要的资源类型；省略时查询两者。查询每次读取当前安装、清单和启用设置；这个筛选不授予权限，也不改变配置和数据边界。

## 等待用户与私密输入

App 和插件共用 `host.interaction.request()`。它只负责收集输入和等待响应，不定义保险库、登录或其他业务。原生工具、包内 handler 和受管 Worker 均通过已注入的 Host API 调用；独立安装包不得为此导入宿主源码。

```ts
const values = await host.interaction.request({
  title: "输入本次操作的密码",
  message: "仅用于本次操作，不保存。",
  fields: [{ id: "password", label: "密码", type: "password", required: true }],
  timeoutMs: null,
  signal
});
try {
  await performLocalAction(values.password);
} finally {
  values.password = "";
}
```

`fields` 支持 1–16 个字段，`type` 为 `text` 或 `password`，默认 `text`；`required` 默认 `true`，`maxLength` 默认 4096，最大 131072。字段 ID 在同一请求内唯一。输入通过已认证、禁止缓存的提交接口只交给发起请求的扩展；待处理列表只包含表单说明，不含答案。扩展负责使用和清除结果，不得把秘密写进工具结果、日志、聊天、模型提示或持久数据。

调用必须 `await`：响应前当前工具保持 pending，不向 Agent 提交虚假的完成结果，也不自动运行依赖它的后续操作。`timeoutMs` 省略为 **30 秒**，正整数为指定毫秒数，`null` 为等待到响应或取消。这个参数控制人工响应期限；人工等待不消耗宿主管理的工具、MCP 和 Codemode 执行预算。扩展自己设置的内部计时器需遵循相同原则，不能让外层仍在等人、内部已经超时。等待只影响对应调用和会话，其他会话继续工作。

请求继承当前项目、扩展、会话和取消信号；显式 `sessionId` 不能切换到另一会话。停止会话、取消调用、停用或卸载扩展会取消请求；拒绝、取消或到期以错误结束当前调用。不限时不代表忽略这些取消事件，也不跨宿主重启恢复。权限审批和 Provider 解锁复用同一等待机制；解锁的具体实现仍属于 Provider，见 [凭据协议](secrets.md)。

## 停用与重载

关闭标签结束该 UI 连接；最后一个页面关闭后，没有活动请求、未读完的响应或后台工作时，会回收对应的业务进程和 Worker。项目后台服务随启用与配置生命周期运行，不随页面关闭而误停。停用或卸载回收连接、服务、模块缓存和工具注册。卸载代码默认保留业务数据；删除业务数据是另一项明确操作。无页面持有的空闲模块也有时间和数量上限，详见 [生命周期与资源所有权](extension-backends.md#生命周期与资源所有权)。

手动刷新界面只替换视图连接；整包重载则停止旧服务与连接，销毁包括静态、动态依赖在内的模块图，再刷新工具与服务。有未保存草稿、活动请求或 Agent 工作时拒绝整包重载，不自动重放业务写入。详细操作与诊断规则见 [开发、重载与诊断](apps.md#开发重载与诊断)。

服务的 stop 回调完成表示该服务拥有的活动工作已结束：先停止接收新工作，取消并等待任务、子进程和连接，再返回。宿主协调生命周期，不替扩展处理业务。缓存清理只针对扩展拥有的数据，不能删除共享临时目录或其他所有者的文件。数据规则见 [数据作用域](plugin-data-scopes.md)；源码到独立安装成品的构建流程见 [App 开发与接入](apps.md#服务与发布)。

## 开发入口

- [跨语言后端与 Host API v1](extension-backends.md)：开放语言的业务进程、标准 HTTP、通用 MCP 适配器与版本化宿主接口。
- [运行环境与工具链](runtime-environments.md)：共享解释器/编译器、私有依赖与其它语言的环境分发。
- [App 开发与接入](apps.md)：清单、MCP Apps、配置面板与业务 API 示例。
- [插件管理](plugin-management.md)：安装、配置与生命周期。
- [Pi 运行时](pi-runtime.md)：原生工具和事件接入。
- `resources/extension-runtime/pinory-host.ts`：共用 Node SDK。
- `resources/extension-runtime/app-client.ts`：官方 MCP Apps 浏览器 SDK 的薄封装。
- `resources/extension-runtime/app-server.ts`：官方 MCP Server 的可选包内 helper。
- [可安装笔记示例](examples/notes-app/README.md)：独立 App 的完整源码。

新增扩展先遵循这些规则。规则不足时修改通用契约和验证，不在 Core 添加包 ID、业务类型或内置 App 专属分支。

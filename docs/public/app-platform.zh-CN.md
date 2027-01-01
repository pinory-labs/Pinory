# App 与插件通用接口

[English](app-platform.md) · **简体中文**

本文供 AI 编程助手实现 App 或插件功能时查找 Pinory 接口。

其它语言后台使用[跨语言后端与 Host API v1](extension-backends.zh-CN.md)，无需把业务改写成 Node。HTTP 合同的机器描述见 [OpenAPI](schemas/host-api-v1.openapi.json)。前端 MCP Apps 协议保持相同；界面自己的数据读写走业务 HTTP，不先连接 MCP。

先按功能选择入口：页面需要和 Pinory 界面配合时用 App 页面接口；Node 后台需要报告进度或请求 Agent 时用后台接口。找到候选接口后，再核对它是否满足需求，并用 `capabilities()` 检查当前运行位置是否可用及其限制；合适且可用时优先调用。没有合适接口的部分由 App 自行实现，不必为了接入接口而改变 App 的整体设计。页面和后台提供的接口不同，不要假定一边有的能力另一边也有。

开发时按顺序查：先看本页的对应功能，再看 [App 清单与页面通信约定](apps.zh-CN.md)，最后查看接口定义和用法示例：页面接口定义在 `resources/extension-runtime/app-client.ts`，公共参数类型在 `resources/extension-runtime/platform-contract.ts` 和 `agent-contract.ts`；布局测量规则在 `app/shared/app-layout.ts`；后台接口定义在 `app/core/extension-host-api.ts`。使用 SDK 前确认这些实现已包含在 App 包中；不要直接引用宿主源码路径。

## 从哪里调用

要在辅助栏或独立工作区预览文件，无需启动主 App。见[文档预览入口](document-previews.zh-CN.md)，包含清单、页面代码、静态站点目录和视图生命周期。

- **App 页面**：在浏览器界面中使用 `createAppClient()`。它负责与 Pinory 通信，并提供布局、导航、文件、提醒和 Agent 等可选能力。
- **App 或插件的 Node 后台**：使用运行时注入的 `context.pinory`。它提供能力查询、工作记录、Agent 请求和独立模型调用等后台能力。

两种入口按工作位置提供不同能力，并非每个接口在两边都有对应版本。先查看能力是否受支持、当前是否可用和具体限制：App 页面调用 `client.capabilities()`，Node 后台调用 `context.pinory.capabilities()`。`supported` 表示宿主认识这项能力，`available` 表示当前运行位置可以使用；不可用时可查看 `reason`，有数量或大小限制时查看 `limits`。

App 页面另可调用 `client.runtimeCapabilities()` 查询 Web 运行能力。这和平台服务的 `capabilities()` 是两份不同合同：前者检查浏览器、iframe 沙箱、设备及页面策略，后者检查 Pinory 提供的服务。使用前在 `app.json` 的 `runtime.contractVersion: "1.1"` 中把能力放进 `requiredCapabilities` 或 `optionalCapabilities`；宿主只探测声明过的项目，并把同一份快照放进初始化上下文的 `pinory.runtime.snapshot`。`runtimeCapabilities()` 只读取该快照，不会启动后台或重复探测。必需能力在 App 页面脚本运行前检查，缺少时整组报告并阻止打开；可选能力缺少时 App 根据 `available` 选择降级实现。

目前可声明 `viewport`、`pauseResume`、`wasm`、`dedicatedWorker`、`webgl2`、`webgpu`、`persistentBrowserStorage` 和 `crossOriginIsolated`。运行快照每项含 `supported`、`available`，以及可选的 `reason`、`reasonCode` 和 `limits`。WebGPU 会创建并释放测试设备，IndexedDB 会写入并读回随机测试值后删除临时数据库。iframe 使用不透明来源，浏览器原生持久存储和跨源隔离可能不可用；应按快照处理，不能把浏览器 API 名称存在当成可用证明。

## 浏览器计算

要在专用 Worker 中运行单线程 WebAssembly，在视图的 `runtime` 同时声明 `wasm` 与 `dedicatedWorker`。宿主 CSP 分别放行 WebAssembly 编译和 Blob Worker；不会放行 JavaScript `eval`、URL Worker 或访问宿主同源页面。

用 `await client.runtimeCapabilities()` 查询 `capabilities.dedicatedWorker.limits.wasmBlobClassic`。同时声明两项时，宿主会在同一沙箱里验证 Worker 能启动，以及能否在其中实际执行 WASM 函数。`blobClassic` 和 `blobModule` 仅表示启动；`wasmBlobClassic` 和 `wasmBlobModule` 表示执行结果，失败时可查对应的 `wasmBlobClassicFailure` 或 `wasmBlobModuleFailure`。必需能力仍分别检查，启动引擎前应查看组合结果，无法运行时提供降级或清楚的报错。

发行时把 Worker 构建成自包含的经典脚本，从 App 的资源地址加载包内脚本和 `.wasm`，单独报告 HTTP 加载错误，再把二进制交给 Worker。不再使用时终止 Worker、释放 Blob URL。需要 WASI 的 App 自带匹配的 shim；它的虚拟文件不能直接访问项目原件。不能假定模块 Worker、共享内存、浏览器持久存储，或视图关闭后的后台运行可用。可参考 [WASI Worker 示例](examples/wasi-worker-app/README.zh-CN.md)。

加载较大的包内文件时，可将 `resources/extension-runtime/app-assets.ts` 中的 `loadAppAsset()` 一起打包。它读取包内相对地址并返回 `ArrayBuffer`。通过 `onProgress({ received, total })` 显示进度：知道总量时显示百分比，否则显示已下载的字节数。传入视图的 `AbortSignal`，关闭时即可停止读取。下载完成后单独显示初始化阶段；加载失败时提供重试。App 也可以保留自己的加载器，宿主不会自动为 App 的每次下载添加进度条。

加载器通过工作台复用浏览器 HTTP 缓存，但不会让 App 沙箱获得工作台接口的访问权限。Pinory 重启后，同一项目、同一 App 视图和同一登录会话重新打开未更新的包，会继续用原来的缓存地址。更新后换地址；缓存空间和清理由浏览器负责。App 如果在沙箱内直接下载，不能保证不同窗口之间复用缓存。这不缓存项目业务文件，也不代表可以离线打开工作台。

用户授权由宿主管理：权限页按类别列出 App / 插件，扩展详情和权限页修改同一份开关。宿主按真实能力请求记录权限，无需在包清单中另填权限列表。普通来源权限选「允许」或「不允许」会在当前项目记住；「本次忽略」结束本次请求，下次仍可询问。后台缺权暂停，用户可点开待审批入口处理。App 不应自行维护第二套系统授权弹窗。文件范围关闭时可访问项目业务文件及自己的已分配数据；其余 `.pi` 内容需要单独的“修改项目配置”授权，其他扩展的私有数据不随项目文件权限开放。文件范围开启时可跟随当前 Agent 的项目外范围，但不能超过 Agent 上限，也不能借此绕过上述私有目录限制。账号登录、保险库管理等业务设置仍由对应插件负责。详见[安全](security.zh-CN.md#按来源设置操作权限)。

## App 页面能力

### 草稿生命周期

有编辑能力的 App 可在构建时一起打包 `resources/extension-runtime/app-client.ts` 的 `bindAppDraft`。在等待握手之前用 `client.app`（或 App 自己的 MCP `App`）绑定草稿；握手后以及每次状态变化时调用 `draft.publish()`。`read()` 返回 `{ revision, dirty }`：每次编辑、替换文档都递增整数版本，保存同一版时不递增。

App 能保存到现有目标时才提供 `save({ revision, signal })`；复用保存按钮的业务逻辑和版本校验。写入确认且这版草稿已干净才可以关闭。回调根据结果返回 `saved`、`conflict`、`needs_save_as`、`cancelled`、`busy` 或 `save_failed`。遵守取消信号，不弹路径选择器、不覆盖冲突的文件，也不自动重试结果不明的写入。`freeze(true)` 必须同步阻止手动编辑、UI 工具及程序触发的修改；关闭未完成时 SDK 调用 `freeze(false)`。视图销毁时调用 `draft.dispose()`。这个协议只报告草稿版本和状态，不传草稿内容，也不是模型可以调用的 UI 工具。

旧 App 可以继续用 `structuredContent.dirty` 支持普通关闭。参见[笔记示例](examples/notes-app/README.zh-CN.md)和 [Agent 关闭方式](apps.zh-CN.md#agent-打开-app)。

### 布局与手机安全区

`createAppClient()` 的页面上下文提供 `viewport`：包括 iframe 内部尺寸、安全区、宿主操作胶囊的位置、键盘遮挡区域和当前布局模式。所有坐标均相对于 iframe。SDK 默认在初始化和上下文更新时调用 `applyAppLayout(viewport)`，将尺寸、安全区和可用区域写成 `--pinory-safe-top/right/bottom/left`、`--pinory-usable-x/y/width/height/right/bottom` 等 CSS 变量；设置 `layoutCss: false` 可关闭自动写入。CSS 变量已包含宿主测量的安全区，使用这些变量时不要再叠加浏览器的 `env(safe-area-inset-*)`。

清单中的 `presentation.layout` 决定内容是否延伸到安全区和胶囊背后：

| 值 | 宿主行为 | 页面职责 |
| --- | --- | --- |
| `immersive`（默认） | iframe 铺满宿主区域，胶囊悬浮在页面上方 | 背景铺满；内容根据 `safeArea`、`capsule`、`usableRect` 避让 |
| `safe`（显式选择） | 将 iframe 缩入安全区和胶囊下方 | 在 iframe 内正常排版，不再手动预留一排胶囊高度 |

例如，游戏在清单中声明 `"presentation": { "mobile": "mobile-immersive", "layout": "immersive" }`。下面的页面背景会铺满，内容整体放入测量得到的可用区域；若希望标题和胶囊同行，可按 `viewport.capsule` 单独为标题右侧留出空间。`capsule` 已包含触摸避让范围，不要再写死胶囊高度。

```css
html, body, #app { width: 100%; height: 100%; margin: 0; }
.app-surface { position: relative; width: 100%; height: 100%; background: #0b1321; }
.app-content {
  position: absolute;
  left: var(--pinory-usable-x, 0px);
  top: var(--pinory-usable-y, 0px);
  width: var(--pinory-usable-width, 100%);
  height: var(--pinory-usable-height, 100%);
  overflow: auto;
}
```

页面尺寸会随窗口、手机方向和键盘变化，始终使用最新布局。使用原始 MCP Apps SDK 的页面可以从 `app.getHostContext().pinory.viewport` 获取相同数据，但需要自行应用布局更新。

安全布局中的尺寸和安全区均以缩小后的 iframe 为准，已经由宿主避开的部分不会再次计入安全区。胶囊不在 iframe 内时，`capsule` 为 `null`。默认铺满布局不为胶囊创建额外一行；`usableRect` 是整块内容避让胶囊的保守区域，标题与胶囊同行时应单独使用 `capsule` 的位置避让。

`viewport.keyboard.visible` 表示宿主检测到的系统键盘状态，与 iframe 是否已经缩高无关；`keyboard.height` 只表示键盘继续遮挡当前 iframe 的高度。因此键盘打开但 iframe 已避开键盘时，会返回 `{ visible: true, height: 0 }`。`visibleRect` 是 iframe 内实际可见区域，`usableRect` 已计入安全区、胶囊和可见区域限制，页面不能再从中扣除键盘高度。宿主自动收集输入焦点和顶层视口变化；支持原生键盘几何事件的浏览器优先使用该事件，其他移动浏览器根据视口收缩判断，输入聚焦本身不会被当作键盘打开。

清单中的 `presentation.mobile` 为 `workspace` 时保留工作区。声明 `mobile-immersive` 后，无论从手机浏览器还是已安装的 Pinory Web App 打开，应用都会隐藏工作区导航并显示宿主胶囊。将 `presentation.layout` 设为 `immersive` 可让背景铺满屏幕，控件按视口测量值避开刘海和胶囊。点击胶囊菜单中的「返回工作区」可以恢复导航，不会重启应用。专用应用模式仍使用独立视图。生命周期事件可用于在页面被遮挡或切到后台时暂停动画和计时器，恢复时重新读取最新布局。

### 滚动与触摸

宿主在加载所有 App 页面时统一注入滚动边界样式，默认对文档及内部滚动容器设置 `overscroll-behavior: none`，禁止边界橡皮回弹和滚动接力（内部列表滚到底后继续带动外层页面）。这项默认规则不区分铺满与安全布局，不依赖 App SDK，也覆盖后续动态添加的容器；已有 App 无需重新打包。

这项边界行为依赖浏览器支持 `overscroll-behavior`；不支持时，浏览器会忽略该属性，仍使用原生边界行为。

页面、列表、横向区域和输入框仍可正常滚动。宿主不统一设置 `overflow: hidden`、`touch-action: none` 或拦截所有触摸移动事件。游戏画布等需要独占手势的区域由 App 自行处理，例如仅对画布设置 `touch-action: none`。确需改变内部容器的滚动接力方式时，App 可用自己的 CSS 显式覆盖该容器的 `overscroll-behavior` 默认值。

### 打开、分享和安装

- `client.openApp({ packageId, viewId, data? })` 打开另一个 App。
- `client.openAgent(sessionId?)` 打开基座 Agent，可指定会话。
- `client.openLink(url)` 通过宿主打开 `http:`、`https:`、`mailto:` 或 `tel:` 外部链接；浏览器拦截自动打开时，宿主提供用户可点击的链接。项目文件路径不能传给这个接口。
- `client.setBackHandler(...)` 告诉宿主当前页面是否能处理返回操作。
- `client.shareApp()` 提供当前项目、App 和会话的直达链接；`client.installApp()` 提供添加到主屏幕的入口；`client.launch()` 读取当前 App 的启动地址。无当前会话时，入口使用此项目中 App 的 `default` 会话，首次真正发送消息才创建 Agent 运行时。多个会话的入口互不覆盖。

安装和分享由浏览器及设备支持情况决定。iPhone 和 iPad 通常需要在 Safari 中通过“添加到主屏幕”安装；宿主不会绕过系统流程自动安装。

安装面板可选择“独占模式”和“提供右栏 Agent 对话”。独占入口为 `/launch/<id>/?exclusive=1`；增加 `agent=1` 允许打开宿主对话栏。去掉这两个参数仍按普通工作区打开。主屏幕 manifest 的启动地址保留这些选项，项目、App、会话绑定保存在宿主；登录前后、刷新和再次启动均使用同一入口。入口不包含密码、Token 或登录凭据，正常认证和权限检查仍然有效。

独占模式在桌面隐藏左栏、应用标签栏及顶栏；手机让任何 App 铺满页面，不要求 App 声明游戏全屏。只保留“…”菜单：可选的对话、清空会话、刷新界面、重载应用、应用信息、添加到主屏幕。菜单不提供返回工作区或关闭应用。清空会话会永久删除绑定会话的全部消息、摘要和历史分支，保留同一会话编号、名称、模型与思考等级，不删除业务数据，也不调用模型。执行中的会话不能清空。隐藏右栏不影响 App 内的 Agent 通话，清空会话仍适用于这些通话。

刷新界面只重新创建当前页面；重载应用还会重启共享业务后台。App 安装内容未变化时，重载必须保留其它设备的页面连接、资源地址与页面内容，后台请求在重启完成后再派发，不重放已发送的写操作。安装内容变化、停用或卸载仍会使旧页面失效，不能把旧页面静默连接到不兼容的新版本。未保存修改和执行中的操作仍须通过重载检查。

页面关闭会取消其仍在排队的业务请求，即使该请求另有 HTTP 取消信号。项目删除的执行门闩覆盖服务退出、容器清理和项目登记删除，不能在停止服务后提前接纳新任务。

App 通过 `client.getContext()?.exclusive`（或初始化/布局回调中的同名字段）识别独占入口；`agentPanel: false` 表示宿主对话栏不提供，App 应自行实现 Agent 输入和结果展示。前台 `client.agent.start/capture` 的目标固定到入口会话，包括默认 `app` 目标；已有捕获来源沿用原来的会话身份。使用 `httpBaseUrl` 的业务请求不需要 MCP，独占模式不改变这一点。独占入口不允许用 `openApp` 跳到其它项目或 App，请向用户提供普通工作区入口处理这类导航。

工作台、程序坞和设备主屏幕显示应用自带的[应用图标](apps.zh-CN.md#应用图标)。宿主为主屏幕统一输出 PNG，包含 Safari 的 `apple-touch-icon` 和 manifest 图标；专用 HTML/manifest 在登录前即可读取，业务内容仍需登录。开发服务器和生产服务器使用相同的入口页面信息。

### 文件

- `client.openDocument(path, { fragment?, line?, chooseApp? })` 按当前项目的默认打开方式打开服务器原文件；`chooseApp: true` 强制显示选择器。首次可选择“仅这次”或勾选以后默认使用；无支持的 App 时仍可下载。文件 App 与其他 App 使用相同规则，没有预置优先级。在「设置 → 打开方式」可更改或取消当前项目的关联；文件访问授权在「权限」中管理。
- 新 App 使用 `client.files` 选择、读取、保存和另存原件，不需要根据文件大小选择接口；具体操作见下方[大文件接口](#大文件)。从设备导入使用浏览器文件选择框；得到的 `File` 没有可写回的 Pinory 文件引用。
- `client.fileLocations()` 读取当前来源可用的项目、自有数据和已接受共享位置，包含共享来源身份。位置选择不授权。共享业务表单由文件 App 或其他 App 自己实现；其后端申请 `file-sharing` 权限后调用通用 `context.pinory.files.sources()`，不调用宿主私有管理页面。SDK 可选 `fileSourcesChanged` 回调只通知登记变化。普通文件仍通过 `files.request()` 使用统一范围、版本读写和短锁；具体操作见[共享文件与 Agent 合作](collaboration.zh-CN.md)。
- `client.scheduleDelivery({ action: "list" })` 读取当前项目和登录账号可用的 Bot 任务及目标。`conversations` 按 Bot 查询可用会话，`save` 创建或修改计划，`change` 启停或删除计划。宿主按 App 身份检查权限，账号系统按当前账号验证 Bot 和收件会话。
- 文件接口的 `path` 是文件引用：项目内使用相对路径，项目根输出 `.`；`data/result.csv` 和 `./data/result.csv` 输入等价，宿主统一输出前者。扩展数据和已授权共享位置使用 `pinory-data://`、`pinory-share://` 引用。页面和跨 App 交接保留引用，不保存容器路径。App、插件、Skill 和 Agent 对项目文件采用同一基准：默认工作目录是项目根，无需按运行模式改写代码或拼接 `PINORY_PROJECT_DIR`。以 `/` 开头的路径仍是当前执行系统的绝对路径。Host 文件接口接收引用并按实际扩展身份授权。浏览器页面不接收宿主或容器的原生路径；已授权的本机后端和绑定来源视图的 Docker Worker 可用 `pinory.files.path({ direction, paths })` 转换共享引用，结果只在当前执行内有效。转换不增加权限；跨 Core 的 `files.request()` 传稳定引用。适用条件见[文件来源](file-sources.zh-CN.md)。
- `client.shareFile(file)` 是明确的“发送副本”，不是打开原件。接收方声明 `acceptsFiles: true` 并通过 `onFile` 接收，导入数据库和修改副本由目标 App 自己决定。

聊天、文件列表、Markdown 文档链接统一调用原文件打开流程。原件查看器声明 `fileOpenMode: "reference"` 和支持的 `fileTypes`，通过 `onOpenDocument` 打开文件并返回完成回执；完整合同见 [原文件与默认打开方式](apps.zh-CN.md#原文件与默认打开方式)。`onFile` 接收副本与这个接口相互独立。

按路径打开原件只传引用；文件 App 文本预览限 256 KB，截断文件不能直接编辑。使用浏览器选取设备本地文件时，App 可以导入内容、下载或明确另存到服务器，不能写回设备源文件。

### 大文件

- `client.files.select()` 打开宿主选择器，返回 `{ cancelled: true }` 或 `{ cancelled: false, file: { path, name } }`，不传文件内容。也可以直接使用「用 App 打开」交付的引用。
- `client.files.stat(path, { signal })` 返回 `{ path, name, size, version, readable, limits }`，仅读取元数据。项目配置了单文件保存上限时，`limits.saveMaxBytes` 才会出现；这不保证写权限，也不估算项目剩余配额。
- `client.files.read(path, {}, { signal, onprogress })` 返回 `{ version, size, body }`。完整读取会由 SDK 顺序请求，每段最多 4 MiB，且同一时间只进行一段；不会整文件缓冲或缓存。进度按累计字节报告。用完后读完或取消 `ReadableStream`。显式分段读取用 `{ range: { start, end }, version }`，起止均从零起算且包含该字节，并保持为单次范围请求。后续读取使用第一次读取的版本，不拼接不同版本。`size` 始终是原件的大小。失败时错误对象尽可能包含 `status`、`fileCode`、`transferId`、`bytesTransferred` 和 `failedOffset`。
- `client.files.save({ path, content: blob, version }, { signal, onprogress })` 直接保存原件，不弹位置选择器。使用同一文件接口返回的版本。
- `client.files.saveAs({ name, content: blob }, { signal, onprogress })` 打开宿主位置选择器。新建要求目标不存在；替换旧目标要确认且版本未变化。选择器只查目标元数据，不读取内容。「下载到设备」返回 `download-started`，不改变编辑绑定。

进度按字节报告，传完不等于已保存。仅收到 `status: "saved"` 后使用返回的路径和版本重新绑定。取消、下载不改变绑定或草稿；版本冲突或写入结果不明时保留草稿，不自动重试，也不切换传输方式重新写入。

受管传输用于标准 App 视图。Linux 在受支持的本地文件系统上可以读取已授权的项目文件、共享原件和 App 自有数据。Linux 仅覆盖由 Core 账号拥有且可写、没有组或其他用户权限或特殊模式位的文件。装有原生适配器的 Windows 可读取本地 NTFS 项目文件和 App 自有数据，并新建或覆盖普通项目原件。覆盖保留原件所有者、组和访问规则；遇到备用数据流等不支持的元数据时，可另存到新文件。Windows 不支持此接口访问已登记的本地共享根。写入限于与宿主私有暂存区位于同一可写卷的项目目标。版本检查能发现提交前的变化，但不能保证与外部编辑器进行原子版本比较。外部协议源和仅交付视图不属于此编辑接口；macOS 发行包未包含原生适配器。下载到设备是独立操作。`capabilities.files.limits.managedBinary` 是宿主能力提示，不代表具体文件已获授权或可覆盖。

这个浏览器接口与[已授权后端的原生访问](file-sources.zh-CN.md)和 [Bot 文件及交付件](bots.zh-CN.md)分开。项目配额和文件系统限制照常生效，App 自己决定能渲染或编辑哪些文件。App 间 `shareFile()` 发送副本限 15 MiB，不用于读写原件。

### 工作进度与完成提醒

长任务用 `client.updateActivity()` 更新同一条记录：开始时传 `status: "running"`，过程中更新 `progress`（0 到 1），结束时改为 `completed`、`failed` 或 `cancelled`。请为同一任务重复使用相同 `id`，并提供用户看得懂的 `title` 和 `detail`。结束时默认加入未读提醒；用户看过后会保持已读。也可用 `listActivity()`、`markActivityRead(key)` 和 `cancelActivity(key)` 管理记录。

普通工作记录可提供 `target`，用于重新打开相关 App 页面或会话。Agent 请求关联的记录会跟随 Agent 工作状态更新。App 间取消按钮主要用于宿主能直接取消的 Agent 工作；插件后台可在 `activity.update(item, { onCancel })` 注册自己的停止操作。

提醒会显示在 Pinory 的“工作与提醒”中，并汇总未读数。浏览器支持时，宿主默认同步已安装 Web App 的桌面图标角标，不要求先开启通知权限。当前提醒在 Pinory 运行时更新，不是系统推送；关闭或挂起页面后，角标不会在后台继续同步。

### Agent 控制可见界面

Agent 使用通用 `app_ui` 的 `catalog`、`open`、`close` 按需发现、打开和关闭当前项目允许使用的 App。宿主复用手动点击的导航、布局和关闭确认，仅向发起对话的窗口发送临时请求，收到真实界面回执后才报告结果；不因普通后台工具调用自动打开界面。已有视图复用，关闭不会启动 App 或停止后台任务；有未保存修改时返回 `confirmation_required` 并由用户确认，未确认保持打开，不挂起工具等待。后台和通道任务没有前台来源时不抢占界面。无需新增 manifest 字段，也不强制 App 使用 UI 工具。具体合同见 [Agent 打开 App](apps.zh-CN.md#agent-打开-app)。

App 页面向 Agent 提供操作时，通过 MCP Apps UI 工具声明能力、提供列表和执行处理器；业务 HTTP 和后台 MCP 工具不能代替这一声明。连接、发现、关闭重开和排查规则见 [连接、就绪与工具发现](apps.zh-CN.md#连接就绪与工具发现)及 [Agent 操作界面](apps.zh-CN.md#agent-操作界面)。完整笔记示例提供读取上下文及“设置草稿但不保存”的操作。

### Agent 合作

`client.startCollaboration({messageId,instruction,agents:[{agentId}]})` 直接建立同项目工作任务，再用 `dispatchCollaboration()` 按 `agentId` 异步分工；登记后立即返回，扩展可继续独立工作，需要结果时用 `waitCollaboration()` 等待。没有手动成员勾选或只读／处理选择；来源权限上限继续保留。`resources` 是可选文件引用，不发送副本。后台和其他语言共用成员合同，无内建跨项目 Agent 调度。详见[合作与文件共享](collaboration.zh-CN.md)。

### App 内 Agent 对话

`client.startAgent(text, options)` 可让 App 内部使用 Agent，不必打开右侧 Agent 面板。会话、显示内容和工具权限分别设置：

| 设置 | 选项 | 含义 |
| --- | --- | --- |
| `session` | `{ mode: "app", key, title? }` | 按 App 和业务键复用独立会话 |
|  | `{ mode: "existing", id }` | 使用当前项目里已有的会话 |
|  | `{ mode: "current" }` | 使用触发这次调用的当前会话；没有当前会话时会报错 |
|  | `{ mode: "temporary" }` | 临时执行，不保存为普通聊天记录；结果保留 15 分钟 |
| `output` | `"full"` | 接收文本和工具调用过程，适合要展示完整过程的界面 |
|  | `"text"` | 只接收文本，适合自己的聊天界面或游戏对话 |
|  | `"final"` | 只取最终回答，不展示中间过程 |
| `tools` | 省略 | 沿用项目 Agent 在设置中启用的工具；指定已有会话时，沿用该会话当前启用的工具 |
|  | `false` | 明确关闭工具 |
|  | 工具名称列表 | 只使用列表中的工具；空列表表示不使用工具，列表不能启用项目或会话未开启的工具 |

通常不要传 `tools`，这样 App 对话会跟随项目 Agent 的工具设置。无论使用哪种写法，Pinory 的权限检查仍然有效。

`options.agentId` 可指定本项目已登记 Agent，工具范围先受该 Agent 的整包扩展选择限制，再由 `tools` 收窄。未指定时新业务会话使用项目默认 Agent，不跟随浏览器当前聊天。`app/key` 绑定首次处理者及扩展安装，改默认项不改绑。`current` 和捕获来源继承确切 Agent 与会话，不能改派；不存在或已归档时失败。`AgentWork.agentId` 从排队至结束保持不变。后台可用 `pinory.agent.list()` 列出本项目成员。见[多 Agent](agents.zh-CN.md)。

未指定 `session` 时使用 App 自己的默认会话。App 业务键适合保存游戏存档、项目记录等不同对话入口；不要用临时生成的随机键代替稳定业务键。

需要在后台任务完成后再把结果交给 Agent 时，先调用 `client.captureAgent(contextSnapshot?)` 记住所选会话，完成后调用返回对象的 `reply(text)`。期间切换工作区会话不会改投。若要使用 App 自己的会话，把 `session` 放在第二个参数中。如果任务取消或不再需要回报，调用 `release()`。捕获只记录回报位置，不会启动 Agent。普通的单次独立推理可在 Node 后台调用 `context.pinory.ai.generate()`；它不会创建聊天记录或执行工具循环。

`await client.listProjectModels()` 仅返回当前项目生效的聊天和生图模型的标识、名称与默认项。将所选条目的 `model: { provider, modelId }` 和可选的 `imageModel: "provider/id"` 传给 `startAgent` 可为应用自己的 `app` 会话或 `temporary` 会话指定模型，不改变项目默认值或辅助栏的当前会话。模型不可用时请求失败，不自动换模型。普通会话、专属会话和交付访问不能覆盖模型。

## App 与插件后台能力

Node 后台通过同一套注入 Host API 使用通用能力：

```ts
const pinory = context.pinory;
const capabilities = await pinory.capabilities();

await pinory.activity.update({
  id: "daily-sync",
  title: "同步资料",
  status: "running",
  progress: 0.4,
}, { onCancel: () => controller.abort() });
```

App 和插件后台都可用 `activity.update/list/markRead/cancel`、`agent.list/capture/release/start/read/cancel` 和 `ai.generate`。调用按当前扩展身份和项目范围执行。不要为一个 App 或插件绕过共享接口、另建宿主专用分支。

App 页面接口依赖已打开的 App 和浏览器，因此插件后台不能调用页面布局、页面跳转、文件选择或 PWA 安装接口。插件如果需要这些界面，应由它自己的界面负责；需要项目文件、命令、网络或其它受控操作时，由宿主按实际扩展身份及当前项目权限策略授权。

## 详细约定

App 清单、MCP Apps 接入和完整代码示例见 [App 开发与接入](apps.zh-CN.md)。共享运行时和扩展边界见 [扩展架构](extension-contract.zh-CN.md)。


## 独立运行样例

可参考[独立 Web App](examples/standalone-web-app/README.zh-CN.md)、[Wasm 与 Worker](examples/wasm-worker-app/README.zh-CN.md)、[Python HTTP 后端](examples/http-process-app/README.zh-CN.md)和[多语言业务后端](examples/polyglot-app/README.zh-CN.md)。各示例说明所需能力、构建方式与运行限制。

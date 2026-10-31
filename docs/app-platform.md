# App 与插件通用接口

本文供 AI 编程助手实现 App 或插件功能时查找 Pinory 接口。

其它语言后台使用[跨语言后端与 Host API v1](extension-backends.md)，无需把业务改写成 Node。HTTP 合同的机器描述见 [OpenAPI](schemas/host-api-v1.openapi.json)。前端 MCP Apps 协议保持相同；界面自己的数据读写走业务 HTTP，不先连接 MCP。

先按功能选择入口：页面需要和 Pinory 界面配合时用 App 页面接口；Node 后台需要报告进度或请求 Agent 时用后台接口。找到候选接口后，再核对它是否满足需求，并用 `capabilities()` 检查当前运行位置是否可用及其限制；合适且可用时优先调用。没有合适接口的部分由 App 自行实现，不必为了接入接口而改变 App 的整体设计。页面和后台提供的接口不同，不要假定一边有的能力另一边也有。

开发时按顺序查：先看本页的对应功能，再看 [App 清单与页面通信约定](apps.md)，最后查看接口定义和用法示例：页面接口定义在 `resources/extension-runtime/app-client.ts`，公共参数类型在 `resources/extension-runtime/platform-contract.ts` 和 `agent-contract.ts`；布局测量规则在 `app/shared/app-layout.ts`；后台接口定义在 `app/core/extension-host-api.ts`。使用 SDK 前确认这些实现已包含在 App 包中；不要直接引用宿主源码路径。

## 从哪里调用

- **App 页面**：在浏览器界面中使用 `createAppClient()`。它负责与 Pinory 通信，并提供布局、导航、文件、提醒和 Agent 等可选能力。
- **App 或插件的 Node 后台**：使用运行时注入的 `context.pinory`。它提供能力查询、工作记录、Agent 请求和独立模型调用等后台能力。

两种入口按工作位置提供不同能力，并非每个接口在两边都有对应版本。先查看能力是否受支持、当前是否可用和具体限制：App 页面调用 `client.capabilities()`，Node 后台调用 `context.pinory.capabilities()`。`supported` 表示宿主认识这项能力，`available` 表示当前运行位置可以使用；不可用时可查看 `reason`，有数量或大小限制时查看 `limits`。

用户授权由宿主管理：权限页按类别列出使用它的 App / 插件，扩展详情列出该来源的权限，两边修改同一份开关并即时生效。宿主按真实能力请求记录权限，无需在包清单中另填权限列表。需要确认时前台询问“允许 / 不允许”并在当前项目记住；后台缺权暂停并等待前台处理。App 不应自行维护第二套系统授权弹窗。文件范围关闭时访问完整项目（包括 `.pi` 和其他扩展的项目数据）及自己的已分配数据，开启时跟随当前 Agent 的项目外范围，不能超过 Agent 上限。账号登录、保险库管理等业务设置仍由对应插件负责。详见[安全](security.md#按来源设置操作权限)。

## App 页面能力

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

App 是否进入手机沉浸视图由清单的 `presentation.mobile` 决定：`workspace` 保留工作区，`mobile-immersive` 隐藏工作区导航并显示宿主胶囊。它不决定 iframe 是否铺满；铺满与安全布局仍由 `presentation.layout` 单独控制。生命周期事件可用于在页面被遮挡或切到后台时暂停动画和计时器，恢复时重新读取最新布局。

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

App 通过 `client.getContext()?.exclusive`（或初始化/布局回调中的同名字段）识别独占入口；`agentPanel: false` 表示宿主对话栏不提供，App 应自行实现 Agent 输入和结果展示。前台 `client.agent.start/capture` 的目标固定到入口会话，包括默认 `app` 目标；已有捕获来源沿用原来的会话身份。使用 `httpBaseUrl` 的业务请求不需要 MCP，独占模式不改变这一点。独占入口不允许用 `openApp` 跳到其它项目或 App，请向用户提供普通工作区入口处理这类导航。

主屏幕图标优先使用 `iconAsset`，没有时使用声明的 `icon` 图案。宿主统一输出 PNG，包含 Safari 的 `apple-touch-icon` 和 manifest 图标；专用 HTML/manifest 在登录前即可读取，业务内容仍需登录。PNG/WebP/SVG 自定义图标应为不超过 2 MB 的独立资源，SVG 不得引用外部文件或网址。开发服务器和生产服务器使用相同的入口页面信息。

### 文件

- `client.openDocument(path, { fragment?, line?, chooseApp? })` 按宿主的默认打开方式打开服务器原文件；`chooseApp: true` 强制显示选择器。首次可选择“仅这次”或勾选以后默认使用；无支持的 App 时仍可下载。文件 App 与其他 App 使用相同规则，没有预置优先级。设置的“通用”标签可更改或取消关联，使用页面底部统一保存按钮；文件访问授权在独立的“权限”标签管理。
- `client.openFile(accept?)` 选择服务器原文件或从设备导入内容；服务器选择结果包含 `path` 和 `version`，设备导入结果没有原路径。
- `client.fileLocations()` 读取当前来源可用的项目、自有数据和共享位置；`client.manageSharedFiles(path?)` 打开宿主共享管理界面。普通位置选择不授权，只有宿主共享管理会建立或更改参与关系。后台通过 `context.pinory.files.request()` 使用同一套有效范围、版本读写和短锁；具体操作见[共享文件与Agent 合作](collaboration.md)。
- 文件接口的 `path` 是文件引用：项目内使用相对路径（项目根为 `""`），项目外使用宿主路径。页面和跨 App 交接保留引用，不保存容器路径。后台直接调用文件系统前用 `pinory.files.nativePath(reference)` 转为当前进程路径；返回文件元数据前用 `pinory.files.referencePath(nativePath)` 转回引用。这两个同步函数只按宿主提供的实际挂载转换，不增加权限；读写仍须经过文件接口或执行授权。`files.request()` 也接受当前 Worker 的原生路径，`inspect` 的返回键保持请求原值；`absolutePath` 专指当前进程可用的原生路径。转换仅作用于明确的文件字段，不替换业务正文、命令输出或网页 URL。
- `client.readFile(path)` 读取原文件及版本；`client.saveFile(file)` 在存在 `path` 和 `version` 时直接保存原件，不再弹保存框。保存成功后用返回的 `version` 更新编辑状态。
- `client.saveFileAs(file)` 明确选择新位置、确认替换已有文件；取消或保存失败保留 App 草稿。服务器文件可传项目相对路径或服务器绝对路径，读写由宿主以实际 App 身份授权。允许项目外访问时，App 可打开服务器其他获准访问的文件；默认关联不增加权限，也不恢复 App 自己的目录权限。
- `client.shareFile(file)` 是明确的“发送副本”，不是打开原件。接收方声明 `acceptsFiles: true` 并通过 `onFile` 接收，导入数据库和修改副本由目标 App 自己决定。

聊天、文件列表、Markdown 文档链接统一调用原文件打开流程。原件查看器声明 `fileOpenMode: "reference"` 和支持的 `fileTypes`，通过 `onOpenDocument` 打开文件并返回完成回执；完整合同见 [原文件与默认打开方式](apps.md#原文件与默认打开方式)。`onFile` 接收副本与这个接口相互独立。

选择、整文件读写和发送副本的单文件上限为 15 MB；按路径打开原件只传引用，不把整个文件装进消息，具体预览限制由 App 决定。文件 App 文本预览限 256 KB，截断文件不能直接编辑。用 `client.capabilities()` 检查能力与限制。服务器原件可直接保存；Web 上传的手机本地文件只能导入内容、下载或明确另存到服务器，不能假装写回手机源文件。

### 工作进度与完成提醒

长任务用 `client.updateActivity()` 更新同一条记录：开始时传 `status: "running"`，过程中更新 `progress`（0 到 1），结束时改为 `completed`、`failed` 或 `cancelled`。请为同一任务重复使用相同 `id`，并提供用户看得懂的 `title` 和 `detail`。结束时默认加入未读提醒；用户看过后会保持已读。也可用 `listActivity()`、`markActivityRead(key)` 和 `cancelActivity(key)` 管理记录。

普通工作记录可提供 `target`，用于重新打开相关 App 页面或会话。Agent 请求关联的记录会跟随 Agent 工作状态更新。App 间取消按钮主要用于宿主能直接取消的 Agent 工作；插件后台可在 `activity.update(item, { onCancel })` 注册自己的停止操作。

提醒会显示在 Pinory 的“工作与提醒”中，并汇总未读数。浏览器支持时，宿主默认同步已安装 Web App 的桌面图标角标，不要求先开启通知权限。当前提醒在 Pinory 运行时更新，不是系统推送；关闭或挂起页面后，角标不会在后台继续同步。

### Agent 控制可见界面

App 页面向 Agent 提供操作时，通过 MCP Apps UI 工具声明能力、提供列表和执行处理器；业务 HTTP 和后台 MCP 工具不能代替这一声明。连接、发现、关闭重开和排查规则见 [连接、就绪与工具发现](apps.md#连接就绪与工具发现)及 [Agent 操作界面](apps.md#agent-操作界面)。完整笔记示例提供读取上下文及“设置草稿但不保存”的操作。

### Agent 合作

`client.selectCollaboration()` 打开宿主选择器，只准备一次授权，不调用模型。业务提交时将返回的 `grantId` 交给 `client.startCollaboration()`，再使用 `dispatchCollaboration()` 安排分工；`readCollaboration()`、`cancelCollaboration()` 查询和停止原任务。后台及其他语言使用相同的 Host API 协作合同，不自行切换全局工作目录或使用目标项目凭据。只读与允许处理的实际工具边界、幂等消息、续接会话及预算见[共享文件与Agent 合作](collaboration.md)。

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

未指定 `session` 时使用 App 自己的默认会话。App 业务键适合保存游戏存档、项目记录等不同对话入口；不要用临时生成的随机键代替稳定业务键。

需要在后台任务完成后再把结果交给 Agent 时，先调用 `client.captureAgent(contextSnapshot?)`，完成后调用返回对象的 `reply(text)`；如果任务取消或不再需要回报，调用 `release()`。捕获只记录回报位置，不会启动 Agent。普通的单次独立推理可在 Node 后台调用 `context.pinory.ai.generate()`；它不会创建聊天记录或执行工具循环。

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

App 和插件后台都可用 `activity.update/list/markRead/cancel`、`agent.capture/release/start/read/cancel` 和 `ai.generate`。调用按当前扩展身份和项目范围执行。不要为一个 App 或插件绕过共享接口、另建宿主专用分支。

App 页面接口依赖已打开的 App 和浏览器，因此插件后台不能调用页面布局、页面跳转、文件选择或 PWA 安装接口。插件如果需要这些界面，应由它自己的界面负责；需要项目文件、命令、网络或其它受控操作时，由宿主按实际扩展身份及当前项目权限策略授权。

## 详细约定

App 清单、MCP Apps 接入和完整代码示例见 [App 开发与接入](apps.md)。共享运行时和扩展边界见 [扩展架构](extension-contract.md)。

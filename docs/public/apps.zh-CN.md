# App 开发与接入

[English](apps.md) · **简体中文**

在 App 自己的构建清单和锁文件中声明界面框架。共享组件与使用它的页面必须使用同一套渲染器，不要依赖宿主安装的 React。首次启动缺少运行依赖时，App 窗口会在页面就绪之前显示权限检查、从包中准备或联网准备的状态。

**给 AI 编程助手：实现或修改 App 前，先查阅本页和 [App 与插件通用接口](app-platform.zh-CN.md)。按功能查找接口：页面布局、跳转、分享、文件、提醒和 Agent 对话见通用接口；安装清单、UI 通信和后台开发见本页。找到候选接口后，先确认它覆盖当前需求并检查 `capabilities()` 的可用状态和限制，再优先使用。没有合适接口的部分由 App 自行实现，不必让整套 App 强行接入。**

App 包含插件的扩展能力，增加主工作区界面和界面交互。App 与插件共用发现、配置、Skill、原生 Pi hooks、项目服务、目录和执行策略；身份、安装目录和设置命名空间独立。总边界见 [扩展合同](extension-contract.zh-CN.md)。

同项目多 Agent 共用 App 安装、配置和业务数据；Agent 的扩展名单按整包收窄工具和附属 Skill，不复制安装或创建每 Agent 后端。AppHost 的 `pinory.agentId` 表示当前界面选择，变化通过上下文通知传入并保留 iframe。已接受工作、捕获来源和业务会话绑定不会跟随界面切换。独占快捷入口固定项目、Agent 与会话。见 [多 Agent 合同](agents.zh-CN.md)。

[完整笔记示例](examples/notes-app/README.zh-CN.md) 可独立构建和安装，展示官方 SDK 接入、配置、资源订阅、UI 工具、Agent 请求和版本冲突；不会自动加载为内置 App。

## 先做一个纯页面 App

只需要一个页面时，在新目录建 `app.json`、`index.html` 和正方形 `icon.svg`。`index.html` 可以是普通网页，使用自己的本地脚本和样式。`connection: "page"` 不需要后台 MCP、`server` 或 `resourceUri`。只有需要宿主上下文、业务 HTTP 或要让 Agent 操作已打开的页面时，才接入 UI 桥。

```json
{
  "id": "my-checklist",
  "name": "Checklist",
  "version": "1.0.0",
  "apps": [{
    "id": "main",
    "entry": "./index.html",
    "iconAsset": "icon.svg",
    "instanceScope": "project",
    "connection": "page",
    "presentation": {"layout": "safe", "mobile": "workspace"}
  }]
}
```

`index.html`：

```html
<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<title>待办清单</title>
<h1>待办清单</h1>
<label><input type="checkbox"> 核对第一项</label>
</html>
```

`icon.svg`：

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="80" fill="#176b57"/>
  <path d="m122 259 86 86 182-182" fill="none" stroke="#fff" stroke-width="48"
        stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

无需构建。[预览并安装这个目录](extension-contract.zh-CN.md#构建安装与验收)，打开 Checklist，试着勾选待办。这个示例关闭后不保存勾选状态。

安装或卸载成功后，已打开的工作区会自动更新应用列表。新安装且已启用、兼容当前环境的 App 会出现在「全部」中，不会自动固定到常用应用。

包的 `id` 是安装标识，`apps[].id` 是包内的界面标识；希望界面沿用包名时不要填 `label`。项目持久化走业务 HTTP；界面关闭后也要供 Agent 调用的操作走后台工具。除非视图自身需要后台 MCP 连接，否则增加这些能力不要求改掉 `connection: "page"`。

## 独立包与依赖

### 业务数据加载状态

宿主连接就绪和业务数据就绪是两件事。首次读取业务数据有明显等待时，建议显示加载状态，避免把空列表或默认值误当成真实状态。App 可以自己呈现，也可以用 `createAppClient` 的 `withLoading` 请求宿主遮罩。两种方式都不需要为了提示加载而提前建立 MCP 连接。

```ts
const client = createAppClient({ name: "my-app" });
await client.ready;
try {
  await client.withLoading(async () => {
    const state = await client.request("business", { action: "read" });
    renderState(state);
  });
} catch (error) {
  showLoadError(error); // 提供明确错误与用户主动重试入口
}
```

`withLoading` 在 iframe 与 AppHost 之间通过现有前端消息通道发送 `pinory/notifications/loading`，参数只有 `{ loading: boolean }`，不经后端或容器，不轮询。重叠或嵌套调用合并为一次开始、一次结束。失败也会结束遮罩；App 负责呈现业务错误，不能伪装成空数据。后台静默刷新通常不加遮罩。独立 SDK 可发送相同通知，自行维护并发计数；方法和通知均与 UI 框架无关。

### 可选宿主主题

App 只需在对应的 `app.json` App 声明中加入 `"hostCapabilities": { "optional": ["theme"] }`。使用 Pinory `createAppClient` 时，SDK 会在 App 自己的 iframe 内应用宿主主题。直接使用官方 MCP Apps SDK 时，App 在连接及收到宿主上下文变化后，通过 `applyDocumentTheme` 和 `applyHostStyleVariables` 应用标准主题值。宿主以当前[工作区主题](workspace-themes.zh-CN.md)和所选配色为准。切换主题、修改配色或恢复默认时，已打开的 App 会收到更新。未声明的 App 可以使用自己的配色；声明了的 App 也只收到当前明暗模式和下列语义颜色，不接收主题文件或工作区布局。App 内部的布局和业务状态由 App 自己管理。

主题合同刻意保持精简，只提供明暗模式和以下 15 个 MCP 标准语义颜色变量：`--color-background-primary`、`--color-background-secondary`、`--color-background-tertiary`、`--color-background-ghost`、`--color-text-primary`、`--color-text-secondary`、`--color-border-primary`、`--color-background-info`、`--color-text-info`、`--color-border-info`、`--color-ring-info`、`--color-background-danger`、`--color-text-danger`、`--color-border-danger`、`--color-ring-danger`。它们覆盖基础表面、文字、边框、强调状态和危险状态；字体、字号、间距、圆角、阴影、组件结构和业务颜色仍由 App 自己决定。App 应保留本地 CSS fallback，例如：

```css
.app-shell {
  color: var(--color-text-primary, #1f2937);
  background: var(--color-background-primary, #ffffff);
  border-color: var(--color-border-primary, #dfe5ee);
}
```

Host 从 Pinory 明确的 `--ui-*` 主题变量生成这组颜色，不读取任意宿主样式，也不传入 React 实例、整张 CSS 表或内部组件。MCP `AppBridge` 只在 HostContext 字段变化时发送差量；SDK 只在主题或颜色值变化时更新 iframe 样式，项目路径、活动状态、视口和工具活动等更新不会重复发送不变的颜色。SDK、主题合同和 manifest 不依赖 React，Vue、React、原生 DOM App 都可采用。App 若要使用组件库，仍随自己的构建产物打包；主题复用只发生在前端，不增加容器、后台进程或项目文件访问。

**包内代码和导入路径不依赖安装层；同一份构建产物可以分别安装到清单声明允许的层级，无需为路径差异维护三份代码。** 每份安装的可见范围、配置和可声明的数据层上限由实际安装目录决定；项目安装只属于当前项目，不能向上变成全局或系统应用。宿主注入实际的包目录、项目目录和数据目录。

新建 App 从上面的独立示例开始。相对导入用于包内模块，例如 `./store.js`；第三方库使用包名导入，例如 `@modelcontextprotocol/server`，并按[商城发布与离线打包](marketplace-offline-dependencies.zh-CN.md)提供运行依赖锁。不能用 `../../../../resources/...`、开发机器的绝对路径或 `app/core/...` 导入宿主源码。`resources` 属于 Pinory 安装目录，不属于用户项目；跨出安装包寻找宿主文件会破坏可移植性，调整 `../` 的数量无法解决。

选择项目模型时用 `listProjectModels()`，应用内的选择不改项目默认模型和已有辅助栏会话。操作未保存内容时通过 `app_ui` 定位当前实例并处理版本冲突。后台任务使用不依赖打开视图的后端工具。参见[宿主能力](app-platform.zh-CN.md)和[笔记示例](examples/notes-app/README.zh-CN.md)。

App 自己声明并携带代码、构建后的 UI、资产和运行依赖。推荐直接使用官方 SDK：

```json
{
  "name": "my-notes",
  "version": "1.0.0",
  "type": "module",
  "dependencies": {
    "@modelcontextprotocol/server": "2.3.1",
    "@modelcontextprotocol/ext-apps": "2.0.3",
    "zod": "4.3.6"
  }
}
```

安装到哪个作用域不改变依赖规则。后端运行依赖必须随包携带，或声明锁文件由统一环境机制准备到项目 `.pi/dependencies` 中这个扩展的依赖目录；不能依赖 Node 恰好从 Pinory 父目录找到 `node_modules`。前端 SDK、框架和样式构建为包内浏览器资产。运行时使用注入的 `context.packageDir` 定位包资产，使用 `context.pinory.data` 读取分配的数据目录，不从入口文件层数推导宿主或项目目录。

后端语言不限定 JavaScript，也不限于某几种语言。跨语言常驻后端可声明通用 HTTP 业务进程：UI 直接访问业务 HTTP，Agent 通过宿主提供的官方 MCP 适配器调用同一接口，业务端通过 Host API 请求宿主能力。Node 既可保留模块 Worker，也可与其它语言一样运行独立进程；两者是同一架构的执行适配器，新增通用能力须同步维护，不能分成两套模型、权限或配置系统。已有 Node App 无需为此重写。完整合同与当前 HTTP 能力范围见[跨语言后端与 Host API](extension-backends.zh-CN.md)，环境/编译器、自动下载与私有依赖见[运行环境](runtime-environments.zh-CN.md)，可安装源码见[HTTP 进程示例](examples/http-process-app/README.zh-CN.md)。自行实现最新协议的 stdio/HTTP MCP 服务仍受支持。

`resources/extension-runtime/` 是 Pinory 源码树中的共享 SDK 实现位置，不是已发布的 npm 包，也不是 App 安装后的导入路径。使用这些可选 helper 时，发布构建须将所需实现打入安装包。内置 App 的源码构建可引用仓库共享实现，但成品与其它 App 遵守同一规则：不能保留指向宿主源码树的导入。宿主能力优先使用注入的 `context.pinory`，无需导入宿主源码。宿主不改写错误导入、不另设 App 专用运行库、不为某个包补路径别名。

## 安装和清单

| 安装层 | 包目录 | 可见范围 | 设置 |
| --- | --- | --- | --- |
| 系统 | `resources/apps/<id>` | 该 Pinory 安装下的各项目 | 全局和项目覆盖 |
| 全局 | `userdata/.pi/apps/<id>` | 当前用户的各项目 | 全局和项目覆盖 |
| 项目 | `<project>/.pi/apps/<id>` | 仅当前项目 | 仅当前项目 |

数据层上限同样由安装目录决定：系统安装可声明 `system/global/project`，全局安装可声明 `global/project`，项目安装只能声明 `project`。实际分配仍取决于 `dataScopes`，默认只有项目数据；系统数据只读。例如声明全局数据或全局业务实例的包不能原样安装到项目层，宿主会报告声明越界。

项目包覆盖同 ID 的全局包，全局包覆盖系统包。高层包损坏时报告错误，不回退到低层包。私有数据根、安装层级和一般工作目录是独立维度，见 [数据作用域](plugin-data-scopes.zh-CN.md) 与 [权限和执行隔离](security.zh-CN.md)。

全局与项目应用在扩展详情中按包卸载，与插件和独立 Skill 共用卸载入口、停止资源和回滚规则。默认保留数据，也可在确认时逐项选择删除该包的全局/项目数据。系统应用只支持停用，详见 [卸载](plugin-management.zh-CN.md#卸载)。

```json
{
  "id": "my-notes",
  "name": "Notes",
  "version": "1.0.0",
  "dataScopes": ["project"],
  "runtimeEntries": [],
  "mcp": {"servers": {"main": {
    "transport": "streamable-http",
    "protocolVersion": "2026-07-28",
    "entry": "./runtime/mcp.ts",
    "handler": "handleMcp"
  }}},
  "apps": [{
    "id": "notes", "iconAsset": "icon.svg",
    "entry": "./ui/dist/index.html", "instanceScope": "project",
    "server": "main", "resourceUri": "ui://my-notes/main.html",
    "hostCapabilities": {"optional": ["theme"]},
    "runtime": {
      "contractVersion": "1.1", "preferred": ["web"], "minimum": "web",
      "requiredCapabilities": ["viewport", "pauseResume"],
      "optionalCapabilities": ["wasm", "dedicatedWorker"]
    },
    "presentation": {
      "layout": "safe",
      "mobile": "mobile-immersive", "preferredOrientation": "any",
      "browserFullscreen": "optional"
    }
  }],
  "configSchema": {"type": "object", "properties": {
    "compact": {"type": "boolean", "default": false}
  }, "additionalProperties": false},
  "uiHints": {"compact": {}}
}
```

这个入口与包同名，省略 `label`。中文「笔记」写在 `pinory-locales/zh-CN.json` 的 `display.name`，字段文字写在各语种的 `display.settings.compact.label`。目录结构、介绍和验收步骤见[扩展语言包](interface-language.zh-CN.md#为-app-或插件制作语言包)。

`entry` 是包内 HTML 的资产定位路径；界面内容通过 `server` 对应服务的标准 `resources/read` 获取，MIME 为 `text/html;profile=mcp-app`。`resourceUri` 必须是 `ui://` URI。工具用标准 `_meta.ui.resourceUri` 关联界面，`_meta.ui.visibility` 区分 `app` 与 `model` 可见性。

若界面 HTML 完全由包内 `entry` 提供，且不依赖资源响应中的 `_meta.ui` 或动态 HTML，可在该视图声明 `"uiSource": "entry"`。宿主直接加载包内页面；打开、页面就绪和自身 HTTP 数据操作均不触发后台 MCP 连接。实际调用 MCP 时才建立连接，失败只报告给本次调用，不使页面失效，也不循环重连。连接可复用，连续空闲 5 分钟后回收（每 30 秒检查）；正常关闭最后一个视图时，宿主会把 MCP 连接和对应模块 Worker 一起保温到这个期限，避免下次打开重新加载，停用、卸载、重载、项目切换或权限变化仍立即释放。执行中的 MCP 调用不回收，空闲时间从调用结束开始计算；页面事件和普通 HTTP 业务读写不延长 MCP 空闲期限。后续实际需要 MCP 时重新连接，并在发送业务调用前检查旧连接；不定时探活，也不自动重放已发送的写入。后台仍应提供声明的 `ui://` 资源，供其它 MCP 客户端使用。省略 `uiSource` 或声明 `"resource"` 时，继续从标准资源接口加载 HTML 及安全元数据，这种动态入口需要等待 MCP 资源读取。`connection: "page"` 无 MCP 后台，只能使用 `entry`。工作台打开视图时可随视图注册一次获取宿主能力和包内 HTML，减少后续请求；未随注册提供的内容按原接口获取。视图注册和 MCP Apps 页面消息桥不等于连接后台 MCP。无论使用哪种加载方式，必需能力检查通过后才执行页面脚本，刷新时重新读取，恢复连接时保留当前页面。

### 切换、关闭和重开

| 用户操作 | 页面及其数据 | 扩展后端 |
| --- | --- | --- |
| 切换到另一个已打开的 App，再切回来 | 保留同一个页面，宿主不重复初始化。App 可按可见性暂停动画或在数据有变化时刷新。 | 切换本身不启动后端。 |
| 关闭窗口，再打开同一 App | 确认关闭后，宿主移除页面并释放该视图连接。再次打开会建立新连接，重新运行页面脚本，按 App 的逻辑读取首屏数据。 | 同项目同安装的已有业务实例可能复用；普通 App 模块空闲最多保留约五分钟，也可能被提前回收。 |

设计 App 时，不要把业务数据只留在页面或进程内存里。用 `dirty` 报告未保存的修改；用户确认放弃后，不要在下一次打开时恢复已放弃的草稿。首屏只等当前操作需要的数据，其他内容按需加载。真正要在关窗后继续的工作，按[后台工作约定](extension-background.zh-CN.md)登记，不依赖隐藏页面或空闲进程。

`instanceScope` 为 `project` 或 `global`，说明视图业务归属。全局业务实例要求包的安装层和数据声明支持全局；界面连接始终绑定打开时的项目，跨项目共享业务数据由 App 自己明确实现。视图的目录及数据声明可以收窄包声明，不能扩大。

`adapterVersion`、`storageVersion`、`stateSchema`、`initialState`、`actions` 和旧 `capabilities` 字段已移除，出现时拒绝清单。宿主不要求业务采用统一 JSON 状态快照。业务数据、草稿存储、事务和版本冲突由 App 所有。

`runtime` 是可选的 App 运行契约。新视图使用 `contractVersion: "1.1"`、`minimum: "web"` 和 `preferred: ["web"]`。`requiredCapabilities` 和 `optionalCapabilities` 可声明 `viewport`、`pauseResume`、`wasm`、`dedicatedWorker`、`webgl2`、`webgpu`、`persistentBrowserStorage`、`crossOriginIsolated`；同一能力不能重复或同时出现在两组中。打开 App 前，宿主会先在相同 `sandbox` 和 CSP 的临时 iframe 中检测所声明的能力，再加载 App 页面。必需能力缺失时页面脚本不会运行；可选能力缺失时仍会打开，App 应检查查询结果后降级。探测只对清单中声明的能力执行，Worker、图形上下文和临时 IndexedDB 会在检测后释放/删除，不启动业务后台或 MCP。旧清单未声明 `runtime` 时不执行这些探测。

旧视图可沿用 `1.0`，只允许要求 `viewport` 和 `pauseResume`，不能声明 `optionalCapabilities`，宿主上下文不提供能力快照。Pinory 不改写清单，也不接受未知协议。同一包的每个视图都须通过检查。参见[升级检查](startup-runtime.zh-CN.md)。

页面通过 `client.runtimeCapabilities()` 取得本次打开的运行快照；它只读取宿主已经生成的结果，不会重新探测。快照仅包含 `requiredCapabilities` 和 `optionalCapabilities` 中列出的能力。`supported` 表示浏览器/宿主实现认识该能力，`available` 表示当前 iframe 沙箱、设备和配置实际能使用；例如不透明来源下 `persistentBrowserStorage` 不可用，当前 CSP 未开放 Blob Worker 时 `dedicatedWorker` 不可用。各项可带 `reasonCode`、面向开发者的 `reason` 和 `limits`。`client.capabilities()` 仍只查询 Pinory 平台服务，不能代替 `runtimeCapabilities()`。

未知字段、版本、平台、能力，重复声明和 required/optional 冲突会在清单校验时报错，不会静默降级。旧清单没有 `runtime` 和 `presentation` 时继续使用工作区视图；声明 `runtime` 但省略 `presentation` 时，手机默认使用沉浸视图、桌面仍使用工作区。是否进入手机沉浸视图由 App 开发者在 `presentation.mobile` 中明确决定：文件、任务等尚未为宿主胶囊和安全区适配的普通 App 应声明 `workspace`；只有完成适配的 App 才声明 `mobile-immersive`。声明 `presentation.mobile: "workspace"` 可让 App 在手机保留工作区；`preferredOrientation` 只通知当前方向偏好，不会锁定屏幕方向。

`presentation.layout` 决定页面如何占用宿主区域，和 `presentation.mobile` 的工作区/手机沉浸切换是两个独立选项。省略时为 `immersive`：iframe 占满宿主区域，胶囊悬浮在内容上方，应用根据 `viewport.safeArea`、`viewport.capsule` 和 `viewport.usableRect` 排布内容，避免按钮被遮挡。普通表单页面可以显式声明 `"layout": "safe"`：宿主将 iframe 放在安全区及胶囊下方，页面无需重复留白。完整接入方式见[布局与手机安全区](app-platform.zh-CN.md#布局与手机安全区)；内置星环弹球采用铺满布局，笔记和多语言示例显式采用安全布局。

## 应用图标

创建应用时，优先使用作者提供的图标；没有素材时，根据应用用途设计有辨识度的独立图标，优先用自包含的 SVG。把 `icon.svg` 放在构建后的 HTML 入口旁（Vite 项目可放在 `ui/public/icon.svg`），在 `apps[]` 对应视图里写 `"iconAsset": "icon.svg"`。路径相对于入口 HTML 所在目录，不是 `app.json` 所在目录。打包时记得包含图片文件。

提交时，PNG、WebP 必须为 **512 × 512 像素**，SVG 必须使用**正方形画布**，例如 `viewBox="0 0 512 512"`。文件不超过 2 MiB，不引用外部资源。圆角、留白、配色和图案由作者决定，不作为审核条件。默认设计时建议轮廓简洁、对比清楚、适当留白，方便在小尺寸下辨认。

发布到扩展商城时，每个视图都必须声明 `iconAsset` 并随包提供图片。预设名称不能代替图片文件。本机应用没有图标或图片加载失败时，统一显示同一个通用图标，应用仍可正常打开。

商城使用最近上架版本的第一个视图图标。要换图，更新应用里的图片并发布新版本即可。待审核和被驳回的版本不会改变商品图标。撤销版本后，商城使用仍在架的最新版本图标。

## MCP 接入版本

App 的 MCP 接入必须使用宿主当前要求的最新核心协议 `2026-07-28`，传输为 stdio 或 Streamable HTTP。版本必须明确声明；旧 SSE、旧版本和协商降级均拒绝。清单与实际连接分别校验，声明新版不能让旧服务器通过。插件没有必须使用新版的要求，保留已有协议适配。MCP Apps 的 UI 协议是独立协议，由官方 SDK 协商，不按核心协议日期比较新旧。

协议日期与 SDK 包版本是两回事。当前官方 Node 客户端、服务端 SDK 均为 `2.3.1`；示例固定该版本以便复现。只升级 SDK、不正确实现上述协议，仍不能接入。这里的“最新”指宿主统一更新并验证的协议版本，不是运行时自动接受任意新日期或自动下载依赖。纯页面 App 使用 `connection: "page"`，无需为此增加 MCP 服务。

宿主依据标准能力声明调用可选接口。后端未提供 `tools` 时视为没有 Agent 工具；提供资源但未声明 `resources.subscribe` 时仍可读取，只是不自动订阅变化。App 的 UI 入口必须能通过资源接口读取，其余业务工具和资源订阅按需提供，不要求为了连接成功实现无用的占位接口。后端能力和 UI 能力分别协商，不能互相推断；已声明的接口执行失败仍报告错误。

包内服务使用上述 `entry`、`handler`；宿主把标准 Web `Request` 交给导出的 handler，并接收 Web `Response`。第二个参数包含 `projectDir`、`packageDir`、`extensionId`、`extensionKind` 和共享 `pinory` Host SDK；使用 `packageDir` 定位资产可避免打包后入口目录变化。它适用于 App 与插件，不依赖固定业务包名。外部服务使用 `url`；stdio 使用 `command`、`args`、`cwd`。包内 serving 与 URL/command 互斥。

```ts
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { readNotes, saveNotes } from "./notes.mjs"; // 本包自己的业务模块
const servers = new Map();
const appResult = value => ({
  content: [{type: "text", text: JSON.stringify(value)}],
  structuredContent: value
});
export async function handleMcp(request, context) {
  const project = context.projectDir;
  let service = servers.get(project);
  if (!service) {
    const dataDir = context.pinory.data.project;
    if (!dataDir) throw new Error("Project data directory is unavailable");
    // readNotes/saveNotes 是本包业务层，使用已分配的目录实现持久化与冲突检查。
    const resourceUri = "ui://my-notes/main.html";
    const stateUri = "notes://project/state";
    service = createMcpHandler(() => {
        const server = new McpServer({name: "my-notes", version: "1.0.0"}, {
          supportedProtocolVersions: ["2026-07-28"],
          capabilities: {resources: {subscribe: true}}
        });
        server.registerResource("view", resourceUri, {mimeType: "text/html;profile=mcp-app"}, uri => ({
          contents: [{uri: uri.href, mimeType: "text/html;profile=mcp-app",
            text: readFileSync(join(context.packageDir, "ui/dist/index.html"), "utf8")}]
        }));
        server.registerResource("state", stateUri, {mimeType: "application/json"}, async uri => ({
          contents: [{uri: uri.href, mimeType: "application/json", text: JSON.stringify(await readNotes(dataDir))}]
        }));
        server.registerTool("notes.read", {
          inputSchema: z.object({}), _meta: {ui: {resourceUri}},
          annotations: {readOnlyHint: true}
        }, async () => appResult(await readNotes(dataDir)));
        server.registerTool("notes.save", {
          inputSchema: z.object({text: z.string(), expectedRevision: z.string()}),
          _meta: {ui: {resourceUri}}
        }, async input => {
          const value = await saveNotes(dataDir, input);
          service.notify.resourceUpdated(stateUri); return appResult(value);
        });
        return server;
    }, {legacy: "reject", responseMode: "auto", keepAliveMs: 0});
    servers.set(project, service);
  }
  return service.fetch(request);
}
```

上例使用官方 `createMcpHandler`、`legacy: "reject"` 和每请求 Server 工厂。`notes.mjs` 的持久化与冲突检查由包实现，完整可运行实现见笔记示例。业务状态存放在业务层。视图初始工具输入发送一次，持续数据变化使用资源订阅。自写服务器也必须遵守这些标准边界，无需使用共享 helper。

包内 Node handler 在 `host-unrestricted` 下属于本机信任边界，可以直接使用 `fs`、网络和子进程；使用宿主托管的能力时，由对应能力入口检查策略。在 `project-isolated` 下，宿主先建立项目沙箱和数据挂载，再在沙箱内导入并执行 handler；沙箱不可用时直接拒绝，不回退到宿主进程。Agent 可访问项目 `.pi`；App 和插件默认只能访问业务文件、自己的包和分配的数据。宿主的“修改项目配置”权限开放当前项目整个 `.pi`，包含项目本地 `.pi/pinory` 状态；授权真值保存在项目目录外的宿主控制数据库，不会挂入项目容器。传输认证不等于逐次审批内部系统调用。

## MCP Apps 界面

使用官方 `@modelcontextprotocol/ext-apps` 的 `App`。Pinory 的可选薄封装源码是 `resources/extension-runtime/app-client.ts`，用于读取宿主上下文及通用宿主补充约定；独立 App 使用它时仍需纳入包内构建。它不实现第二套 UI 协议。

`createAppClient` 保留官方 MCP Apps 协议，同时提供 `getContext()`、`onLifecycle()` 和 `requestDisplayMode()`。宿主上下文含当前平台、呈现模式、活跃/遮挡状态、视口尺寸、像素比、安全区域与运行时状态。生命周期事件包括 `ready`、`pause`、`resume`、`visibilitychange`、`resize`、`orientationchange`、`fullscreenchange`、`closeRequested`、`closed` 和 `error`；`pause` 带有 `inactive`、`covered` 或 `background` 原因。桌面并排显示的面板不会被当成遮挡。生命周期回调应尽快暂停动画、计时器或重型渲染，并在 `resume` 时读取最新上下文。

```ts
import { createAppClient } from "./app-client.js";

const client = createAppClient({
  name: "my-notes",
  init(context) { render(context); },
  changed(context) { render(context); },
  lifecycle(event) {
    if (event.type === "pause") stopAnimation();
    if (event.type === "resume") startAnimation(client.getContext());
  }
});

await client.ready;
const context = client.getContext();
// 仅手机清单允许时可在用户操作后申请沉浸模式；桌面始终返回 inline。
// await client.requestDisplayMode("fullscreen");
```

也可在初始化后调用 `client.onLifecycle(listener)` 订阅并取得取消订阅函数；默认会补发已收到的 `ready` 事件。浏览器 Fullscreen API 与手机沉浸呈现是不同能力，只有用户从 Pinory 菜单主动选择且清单设为 `optional` 时才会请求浏览器全屏。`closed` 是宿主关闭流程中的尽力通知；App 不应依赖它完成必须持久化的写入。

### 连接、就绪与工具发现

App 的页面桥接、业务 HTTP 和后台 MCP 是不同通道。MCP Apps 扩展了 MCP 的界面交互；页面桥接与后台 MCP 分别握手、协商能力。不要把后台 MCP 是否在线当成页面 UI 工具是否可用的依据。计时调度等项目后台服务由宿主另外管理，生命周期见 [后端 API 与项目服务](#后端-api-与项目服务)。

| 通道 | 用途与就绪条件 | 生命周期 |
| --- | --- | --- |
| MCP Apps 页面桥接 | 官方浏览器 SDK 的 `App.connect()` 与宿主完成 UI 握手；宿主通过页面声明的能力发现 UI 工具 | iframe 消息桥接使用 `postMessage`，页面存续期间保留，不为每次工具调用重新握手；关闭或刷新页面后重新建立 |
| 业务 HTTP | UI 握手后从 `pinory.httpBaseUrl` 获取包内地址，按操作发起请求 | 不等待后台 MCP；HTTP 连接复用由浏览器与服务端管理 |
| 后台 MCP | Agent 调用后台业务工具，或 UI 显式调用 `callServerTool` | 实际调用时连接，静态入口不预连接；视图使用的连接连续空闲 5 分钟回收，后续按需重连 |

后台 MCP 的 Agent 工具连接另有空闲策略，见 [MCP 加载原则](mcp.zh-CN.md#加载原则)。UI 工具的名字和 schema 来自页面，不来自后台 MCP 的工具清单缓存。只做 UI 操作的工具不必调用后台 MCP；其内部可使用 HTTP 获取业务数据。

Pinory 通过官方宿主 SDK 发现和执行页面工具：

1. 页面在 `new App(info, {tools: {}}, options)` 中声明 UI `tools` 能力，在 `connect()` 前注册 `onlisttools` 和 `oncalltool`。
2. UI 初始化后，宿主检查页面能力。只有声明了 `tools` 才通过桥接发送标准 `tools/list`；不声明表示没有 UI 工具，不扫描 DOM 或自动把按钮变成工具。
3. 宿主将工具名称、描述、参数 schema 和上下文关联到当前项目的视图实例。Agent 通过 `app_ui({action: "list"})` 获取实例和工具，通过 `app_ui({action: "call", instanceId, tool, arguments})` 调用；宿主通过标准 `tools/call` 交给页面处理。
4. 工具列表动态变化时，页面发送 `notifications/tools/list_changed`，宿主重新发现。工具处理器应校验参数、应用真实界面操作后返回回执；失败使用 `isError` 或协议错误，不能伪造成功。

页面桥接和工具发现不会自行调用模型或执行列出的业务工具。UI 握手完成不等于工具已经发布给 Agent，刚打开时应先发现实例和工具再调用。Pinory 还维护用于 UI 调用路由、上下文和数据通知的事件通道，断线恢复时重新发布工具；它独立于后台 MCP 的空闲回收。正常打开和重开由宿主、SDK 自动接入，App 不需要自行实现心跳或连接重试循环。连接错误应显示并处理，不能承诺固定的就绪时间。

隐藏视图或切换聊天保留页面实例；关闭撤销它的 UI 工具。重新打开创建新的 `instanceId` 并重新握手、发现工具，Agent 必须重新 `list`，不能复用关闭前的实例 ID。刷新也会重建页面桥接，应重新发现可用工具。连接恢复不代表草稿恢复；关闭后的草稿持久化由 App 自己实现，不能依赖消息桥接存储。

`App`、UI 能力协商、`tools/list`、`tools/call` 和工具列表变更通知是标准协议机制；`app_ui` 是 Pinory 的 Agent 入口，`pinory.httpBaseUrl` 和事件路由是宿主补充约定。后台核心协议日期不代替 MCP Apps UI 协议版本。

### 界面自身的数据操作

界面读写自己的业务数据优先使用包声明的 HTTP `serverApis`，MCP 工具用于 Agent 调用和协作。两个入口复用 App 的业务函数与数据校验，避免实现两套存储逻辑。HTTP 仍经过宿主的权限检查和包运行环境，不会绕过权限系统。

```json
{ "serverApis": { "notes": { "entry": "./runtime/http.ts", "handler": "handleNotesHttp", "transport": "http" } } }
```

```ts
// runtime/http.ts；将共享 SDK 文件纳入包内构建。
import { serveAppApi } from "./app-http.ts";
export async function handleNotesHttp(request) {
  await serveAppApi(request, body => handleNotesBusiness(request.context, body));
}

// ui/main.ts
const data = await client.request("notes", { action: "read" });
await client.request("notes", { action: "save", text, expectedRevision });
```

`client.ready` 只等待界面与宿主初始化；`client.request` 随后直接访问 HTTP，不等待后台 MCP。可传入与 `client.call` 相同的超时、取消、状态与进度回调；有进度回调时，`serveAppApi` 使用 NDJSON 流返回进度和最终结果。取消或响应中断不会自动重放写入，App 应核对实际保存结果。文件下载、上传和媒体等接口可继续使用 `client.httpUrl()` 与原生 `fetch`。

直接使用官方浏览器 SDK 时，`App.connect()` 只是 UI 与 Pinory 宿主的桥接握手，不是连接 App 的后台 MCP 服务。等待它完成后，从 `app.getHostContext().pinory.httpBaseUrl` 取得本包 HTTP 地址即可读取业务数据。不要把 UI 握手、业务 HTTP、Agent 的 MCP 服务连接当作同一个就绪条件。

首屏先渲染界面，再读取必要业务数据。`uiSource: "entry"` 的静态 MCP App 打开后不预连接，页面加载、UI 握手、普通 HTTP 和空闲等待都不会启动后台 MCP。真正需要 Agent 协作或显式 MCP 操作时才连接；同包多视图的并发调用共享正在建立的连接，后续调用复用它。视图使用的连接连续空闲 5 分钟后回收，之后实际调用时重连；失败不自动重试，不影响页面、HTTP 或草稿。不要自行加心跳、启动时调用 MCP 探活，或等待 MCP 成功才初始化业务界面。`connection: "page"` 不启动 MCP；动态资源 UI 仍需先通过 MCP 获取 HTML，适用于确实需要后端动态生成界面的情况。普通打开、HTTP 读写和 MCP 握手本身都不会调用模型。

`resourcesChanged` 回调同时接收 MCP 数据更新、业务更新及宿主恢复连接后的补读通知；回调应刷新业务数据并保留未提交草稿。业务写入后调用注入的 `context.pinory.extensions.notifyDataChanged()`，通知同项目、同 App 的所有打开视图；后台任务和 Agent 工具也使用这个入口，无需维持 MCP 订阅。修改共享服务器文件后可传 `{ sharedFiles: true }`，通知同项目其它打开的 App；重新读取仍需授权，不能覆盖未保存草稿。通知只包含当前扩展身份及变更标志，多次连续变化合并发送，不携带业务内容或启动模型。可选的包内 `notifyAppDataChanged(appId, projectDir, sharedFiles?)` helper 提供尽力通知，通知失败不改变已保存结果。全局业务跨项目共享时，包仍需自行实现对应的数据同步。

`client.call` 仍支持调用 MCP 工具，但这种调用需要后台连接就绪，不适合作为普通界面读写的必经路径。页面事件连接用于通用 UI 交互和数据通知，独立于 MCP 的空闲回收；重连连接本身不会发起模型请求。

### 通用文件分享

任意 App 都可以调用 `client.shareFile()` 打开宿主统一的“发送副本”面板，让用户选择目标 App；文件 App 和其它 App 使用同一入口。接收端在对应的 `app.json` App 声明中设置 `"acceptsFiles": true`，不需要声明文件类型，再用 `onFile` 处理浏览器 `File`；首次打开和已经打开时均会收到：

```ts
// app.json
{ "apps": [{ "id": "notes", "acceptsFiles": true }] }

// ui/main.ts
const client = createAppClient({
  name: "my-notes",
  init: render,
  onFile: async file => {
    await importDocument(file);
  }
});
```

```ts
// File input, drop zone, or another browser File source
const result = await client.shareFile(file);
if (result.cancelled) return;
```

项目内文件可以只传相对路径；文件名会从路径中取得：

```ts
await client.shareFile({ path: selected.relativePath });
```

若需要指定文件名或 MIME 类型，也可传 `{ path, name, mimeType }`。读取项目相对路径要求宿主已允许来源 App 访问该项目目录；即使没有项目文件访问权限，App 仍可以分享用户选择或自己生成的浏览器 `File`，这不涉及宿主项目外目录访问。

`shareFile()` 在目标 `onFile` 完成后返回成功；取消选择返回 `{ cancelled: true }`，打开失败、不支持接收或导入失败会抛出错误。接收端应等待导入或保存完成后再结束 `onFile`，并在无法处理时抛出用户能看懂的错误。SDK 顺序交付文件，避免并发导入互相覆盖。调用可传 `{ signal, timeout }`；取消或超时无法撤销目标已经完成的保存。

每次分享最多 15 MiB，临时内容最长保留 5 分钟，交付结束后释放。目标只得到当前文件的内容、名称和类型，不会获得宿主路径或其它文件的访问权。内置文件 App 将收到的文件保存为项目 `Attachments` 中的副本，重名时自动更名，不覆盖原文件；存在未完成的编辑时会拒绝接收。

`shareFile()` 面板标明发送副本，并提供下载；只有副本交付给目标 App 后，调用才返回接收成功，选择下载不会向 App 交付文件。服务器文件可传项目相对路径或绝对路径，来源 App 仍需通过宿主读取授权。

### 原文件与默认打开方式

文件 App 统一在侧栏展示项目、共享及最近访问；共享按“小白的共享”等来源分组，文件夹树位于对应来源下。待接收邀请不混入可用目录。App 内部数据不作为浏览位置或移动目标列出。窄窗口和手机通过左上角“浏览位置与文件夹”打开同一侧栏。顶部面包屑展示同一层级；返回仅回上一级，到地点根目录禁用。每项目恢复上次有效位置，“路径”用于输入服务器目录。预览优先正文，打开方式、另存和共享原件在更多菜单；发送副本与共享原件分开。共享管理表单属于文件 App，后端调用所有已授权扩展均可使用的 `files.sources`，不由 Core 实现专用页面。并发保存和合作见[共享原件与 Agent 合作](collaboration.zh-CN.md)。最近位置和默认 App 不增加权限。

“打开”与“发送副本”是两个动作。聊天、文件列表和 Markdown 链接打开服务器原件，调用 `client.openDocument(path, { fragment?, line?, chooseApp? })`；有有效关联直接打开，没有关联则选择支持格式的 App，可勾选以后默认使用。`chooseApp: true` 强制重新选择。选择器也提供下载。文件 App 没有特殊优先级，不会自动导入 Attachments。

设置页可更改、取消关联，并由页面统一保存。关联存于全局 `settings.json` 的 `fileAssociations`，按扩展名、无扩展文件名或文件夹类型区分，值为稳定的 `packageId:viewId`。声明或已关联复合后缀时优先使用最长匹配，例如 `.tar.gz` 与 `.gz` 分开关联。卸载、禁用或不再支持格式时重新询问，不擅自删除原关联或选择另一个 App。

原件查看器按视图声明支持格式，并实现完成回执：

```ts
// app.json 中对应 apps 项；不接收副本时无需 acceptsFiles
{ id: "editor", fileOpenMode: "reference", fileTypes: [".md", ".txt", "image/*", "name:makefile", "inode/directory"] }

const client = createAppClient({
  name: "my-editor",
  init: render,
  onOpenDocument: async (document, signal) => {
    // { path, type: "file" | "folder", fragment?, line? }
    if (editor.dirty) throw new Error("请先保存当前草稿");
    if (document.type !== "file") throw new Error("请选择文件");
    const file = await client.files.read(document.path, {}, { signal });
    const content = await new Response(file.body).blob();
    signal.throwIfAborted();
    editor.open({ content, path: document.path, version: file.version }, document);
  }
});

const result = await client.files.save(editor.file); // Blob + path + version，保存原件
if (result.status === "saved") editor.file.version = result.version;
const other = await client.files.saveAs({ name: editor.name, content: editor.file.content });
if (other.status === "saved") editor.file = { ...editor.file, path: other.path, version: other.version };
```

`fileTypes` 只声明处理能力，不是权限。支持小写扩展名（`.md`）、MIME 类型（`application/pdf`）、MIME 大类（`image/*`）、确切文件名（`name:makefile`）、文件名前缀（`name:dockerfile*`）及 `inode/directory`；不支持无条件的 `*`。未声明支持的格式不会进入原件打开列表。仅接收副本的 App 无需 `fileTypes`；`onOpenDocument` 与 `onFile` 独立，同时支持时分别实现。文件夹处理器应浏览目录，而非调用整文件读取接口。

宿主先以来源 App 身份检查读取，再以所选目标身份检查读取，通过 MCP Apps 的本地 UI 桥 `pinory/document-open` 传引用，等待 `onOpenDocument` 成功才记录默认关联。UI 桥不要求后台 MCP Server 已连接，不调用 Agent。原件打开和副本交付顺序处理；关闭、拒绝、取消和超时会报告失败，不把“标签已出现”当作成功。取消不能撤销目标已经完成的修改。

`path` 是文件引用。打开引用本身不传输文件内容，也不授予访问权。文件 App 的“路径”入口可以浏览获准访问的服务器目录；标准浏览器 App 读写原件使用[受管二进制接口](app-platform.zh-CN.md#大文件)及该接口支持的引用，不传服务器绝对路径。App 可根据实际渲染或编辑能力另设预览限制。

保存原件必须携带读取时的 `version`；`files.save` 成功后更新版本。`files.saveAs` 显示保存框，新位置存在文件时确认替换，取消不改变当前绑定。冲突、失败时保留草稿，不自动覆盖。浏览器上传的手机本地文件只能导入内容、下载或明确另存到服务器，不能承诺写回设备源文件。

App 之间的 `shareFile()` 继续通过 `onFile` 交付内容，即使接收方声明 `reference` 也不改变分享副本的行为。这样，文件查看器既可以打开聊天中的项目原文件，也可以接收其它 App 生成的文件；需要接收分享的查看器仍应实现 `onFile`。

文件链接以服务器项目路径为准，不以手机或电脑浏览器的系统为准。聊天中要交付可打开的文件，请使用显式 Markdown 链接；正文和反引号中的文件路径只作文字显示。见[文件预览](document-previews.zh-CN.md)。内置文件 App 的 Markdown 预览将相对路径按当前文档目录解析，支持 Windows 盘符、Linux 绝对路径、`file://`、中文及 URL 编码、标题锚点和 `:行号` / `#L行号`；本地图片使用项目 HTTP 下载地址。网页链接通过 `client.openLink(url)` 请求宿主打开，浏览器拦截弹窗时提供可点击的打开入口。不能将服务器本地路径直接赋给浏览器 `location` 或 `window.open`。

共享 `resolveFileLink` 只解析、不授权。链接可指向当前服务器项目外获准访问的实际文件；另一系统的盘符或 UNC 不伪映射为 Linux 路径。服务器不存在的路径明确报错。部署后仍需有效的文档链接，优先写相对路径。Markdown 文件链接使用 `client.openDocument`，本地图片仍经过 App 已授权的 HTTP 读取。

### Agent 操作界面

界面通过 HTTP 读写业务数据；需要 Agent 操作可见界面时，页面须声明 UI `tools` 能力，并实现工具列表和调用处理器。HTTP 数据接口、后台 MCP 工具、页面 UI 工具是独立能力；提供前两者不会自动提供后者。只读上下文也是 UI 工具，但不能代替修改界面的操作工具。

以下片段展示 UI 工具声明和 HTTP 数据读取；可独立构建的[笔记示例](examples/notes-app/README.zh-CN.md)还提供 `set_draft`，通过预期草稿校验修改可见文本，返回结果而不保存文件。

MCP 工具参数、结果和 UI 上下文使用 JSON 数据。薄封装在发送时生成 JSON 快照，支持 Vue 等框架的响应式表单；函数、循环引用和其它非 JSON 值不得作为消息数据传递。

```ts
import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
const app = new App({name: "my-notes", version: "1.0.0"}, {tools: {}}, {autoResize: false});
function applyHostAppearance() {
  const host = app.getHostContext();
  if (host.theme) applyDocumentTheme(host.theme);
  if (host.styles?.variables) applyHostStyleVariables(host.styles.variables);
}
app.onlisttools = async () => ({tools: [{
  name: "read_view_context", description: "Read selection and unsaved draft",
  inputSchema: {type: "object"}
}]});
app.oncalltool = async input => {
  if (input.name !== "read_view_context") throw new Error("Unknown UI tool");
  const value = JSON.parse(JSON.stringify({selection, draft, dirty}));
  return {content: [{type: "text", text: JSON.stringify(value)}], structuredContent: value};
};
app.onhostcontextchanged = () => {
  const host = app.getHostContext();
  applyHostAppearance();
  renderProject(host.pinory.project, host.theme);
};
app.setNotificationHandler("notifications/resources/updated", () => { void refresh().catch(showError); });
async function call(name, args = {}) {
  const result = await app.callServerTool({name, arguments: JSON.parse(JSON.stringify(args))});
  if (result.isError) throw new Error(result.content.filter(item => item.type === "text").map(item => item.text).join("\n"));
  return result.structuredContent;
}
async function refresh() {
  // 普通数据读取使用 HTTP；此处只演示读取，完整示例另有草稿保护。
  const response = await fetch(new URL("notes", app.getHostContext().pinory.httpBaseUrl), {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({action: "read"})
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
  renderDataWithoutReplacingDirtyDraft(payload.result);
}
await app.connect();
applyHostAppearance();
renderProject(app.getHostContext().pinory.project, app.getHostContext().theme);
await refresh();
// 普通保存按钮调用 HTTP 业务接口，不启动模型。
// call() 留给显式后台 MCP 调用或 Pinory 宿主工具。
// app.updateModelContext({structuredContent: {selection, draft, dirty}}); // 不启动 Agent
// app.sendMessage({role: "user", content: [{type: "text", text: "分析当前选择"}]});
// call("pinory.view.compose", {text: "@notes.md"}); // 只填写会话输入框
window.addEventListener("pagehide", () => { void app.close(); });
```

UI 运行在不允许同源访问的 iframe 内。SDK 与脚本、样式随包发布，界面不能读取宿主 DOM、认证信息或存储。Pinory 的连接凭据留在宿主。

Core 在转发 HTTP 和 WebSocket 业务请求前完成身份检查。浏览器 Cookie 和保留的 `X-Pinory-*` 请求头不转交给扩展；请求中需要宿主权限的操作使用该请求的 Host API。业务 HTTP 响应不能在 Pinory 域名下设置 Cookie。

UI 工具是可选能力，与 App 后端提供的工具独立。只调用后端工具的界面可以使用 `new App(info, {})`，无需实现 UI 的 `tools/list` 或提供占位工具。需要让 Agent 操作界面时，UI 声明 `tools` 能力并实现工具列表和调用；宿主仅在 UI 声明该能力时通过标准 `tools/list` 发现、通过 `tools/call` 执行。工具应在真实界面应用操作后返回回执，目标不存在或草稿阻止操作时报告失败。

HTML 资源的 `_meta.ui.csp` 可声明 `resourceDomains`、`connectDomains`、`frameDomains`、`baseUriDomains`。宿主在 srcdoc 内应用 CSP，默认只允许当前视图资产、当前视图 `_api/` 下的 HTTP/WebSocket 业务地址和 data/blob 媒体；WebSocket 随公开地址使用 `ws` 或 `wss`，不开放宿主其它路径或内部端口。额外来源必须声明，不能通过修改 HTML base 绕过。inline 模块由宿主 nonce 允许；不默认开放 unsafe-eval。

宿主设置的 HTML `base` 用于加载包资源。页面内的普通 `href="#片段"` 链接仍在当前文档内导航，不会重新加载 iframe、清空界面状态或重建连接；App 已接管的点击保持由 App 路由处理。声明其它目标窗口、下载或带组合键的点击保持浏览器语义。依赖服务器回退的 History 路由需要单独适配，不能据此假定支持。

UI 的持久化业务操作与后台 Agent 工具应复用业务函数；草稿、选择和当前购物车等页面状态操作由 UI 自己实现，不要求为它们增加后台 MCP 工具。Core 不实现文件、任务或其它 App 的业务方法。`app_ui` 是 Pi 的通用视图发现和调用工具：`list` 返回当前项目的实例、工具 schema 和上下文，`call` 必须指定 `instanceId`、`tool`、`arguments`。该入口代理标准 UI 工具，不针对固定 App。

#### Agent 打开 App

Agent 可按需调用 `app_ui({action: "catalog"})`，获取当前项目已安装、已启用且在该 Agent 扩展名单内的视图（`packageId`、`viewId`、名称、描述）。清单不加入每轮提示词，不为发现界面启动 App 后台。

```ts
app_ui({ action: "open", packageId: "pinory-files", viewId: "main" })
// 界面实际就绪后返回：
// { status: "ready", instanceId: "…", packageId: "pinory-files", viewId: "main" }

app_ui({ action: "status", packageId: "pinory-files", viewId: "main" })
// { status: "reload_required", dirty: false, busy: false, packageId: "pinory-files", viewId: "main" }

app_ui({ action: "reload", packageId: "pinory-files", viewId: "main" })
// { status: "ready", instanceId: "…", packageId: "pinory-files", viewId: "main" }

app_ui({ action: "close", packageId: "pinory-files", viewId: "main" })
// { status: "closed", packageId: "pinory-files", viewId: "main" }
```

打开使用用户手动点击的宿主导航：桌面收起左栏、App 占据主工作区、会话进入右栏；手机沿用原有 App 导航。已有视图直接选中并保留草稿，未打开的视图按需创建；不会重载、在任务完成后自动关闭或重放业务操作。可选 `data` 是最多 8 KiB 的 JSON 对象，通过既有 App 导航上下文交付；仅打开时不改写已有导航内容。仍沿用离开未保存设置的确认行为。

`status` 只读发起窗口，不打开 App，也不影响其他窗口。状态包括 `closed`（未打开）、`starting`（启动中）、`ready`（就绪）、`refreshing`（刷新中）、`reloading`（重载中）、`reload_required`（标签还在，但连接已失效）、`failed`（启动失败）。`dirty` 反映页面已向宿主报告的未保存修改；`busy` 反映前台是否忙碌，不代表后台整个包一定空闲。要区分「未打开」和「连接失效」，用 `status`，不要只看 `list`。

用 `packageId` / `viewId` 调用 `reload` 会在原标签替换页面，不刷新整个 Pinory 工作区。用户明确要求重载，或 Agent 判断需要重载以恢复应用时，都可以直接调用。重载不保存该标签的修改；如果宿主已收到草稿状态，只显示提示，不等用户点击。手动点击「重载应用」仍会先确认是否放弃修改。其他标签已报告的草稿或正在执行的工作可以阻止整包重载。等新页面就绪才返回 `ready` 和新 `instanceId`；标签没打开则返回 `not_open`，超时或失败不会自动重做。只传 `instanceId` 的老用法仍只重载后台，不能放弃草稿。

关闭同样复用手动关闭标签的宿主操作，仅处理发起窗口中指定的 `packageId` / `viewId`，不会启动 App 或停止后台任务。只有 `closed` 和 `already_closed` 表示该窗口已没有此视图。不传 `closeMode` 时走普通关闭：有未保存修改则显示确认框并立即返回 `confirmation_required`，不占用 Agent 等待。传 `closeMode: "save"` 表示**保存并关闭**，由 App 确认保存的是同一版草稿；冲突、需要另存、取消或不支持保存时，保留视图。

要**放弃并关闭**且免去二次确认，用户在工作区 Agent 输入框单独发送 `/discard-and-close <packageId>:<viewId>`，例如 `/discard-and-close pinory-notes-example:notes`。Agent 用 `closeMode: "discard"` 请求关闭。授权仅对当前窗口的这版草稿有效，限一次、两分钟内使用；修改草稿或换窗口不会继承授权。模型输出、App 填入的文字都不能授权。未授权或旧 App 无法校验草稿版本时，有未保存修改仍走确认框。参见[草稿生命周期](app-platform.zh-CN.md#草稿生命周期)。独占入口不能关闭当前 App；正在打开的目标应等待打开完成。

Core 将状态、打开、关闭和前台重载请求投递给发起该轮对话的已认证窗口，按账号登录、项目、Agent、会话和窗口匹配；其它同时查看会话的设备不切换界面。请求不写入历史重放，刷新页面不会再次执行。后台任务、通道消息及没有前台对话来源的调用返回明确原因，不抢占当前界面。用户切换会话、窗口断开、调用取消、界面操作失败或超时会结束等待，不自动重试；未收到回执不能假定成功。取消后已打开的界面保留，由用户决定是否关闭。

服务端更新后，已打开的 Pinory 网页可能不支持新增的 App 操作。Core 会在投递前明确拒绝。请先保存修改，再刷新 Pinory 工作区网页本身，然后重试。Pinory 不会自动刷新网页或重放操作。

只有收到实际界面回执才返回 `ready`：MCP App 已完成 UI 握手；普通 `connection: "page"` 页面已触发 iframe 加载。此回执表示宿主界面就绪，不代表业务数据全部加载、登录成功或业务操作完成。打开沿用 App 操作的总超时上限，MCP UI 初始化另有 30 秒上限。Core 不新增关键字匹配、网站判断、轮询或额外常驻进程。

是否打开由 Agent 结合用户意图和实际工具结果判断：普通后台操作直接使用工具；用户明确要查看界面、需要当前草稿或选择项、需要用户登录或接管时再打开。后台工具应准确返回业务状态和所需人工动作。开发者无需为每个工具声明“必须打开 UI”，也无需为普通打开修改现有 manifest 或 SDK。App 如需让 Agent 操作页面内的控件，仍须提供上文的可选 UI 工具；打开能力不会自动提供任意 DOM 操作权限。

### 界面工具排查

`list` 返回 `[]` 表示当前项目没有可发现的打开视图，应先检查打开状态、项目和 UI 连接；它不能证明后台 MCP 被停用。有实例但 `tools: []` 时，检查页面是否声明 `{tools: {}}`、是否注册处理器、工具列表是否为空、握手及发布是否成功，以及当前页面是否仍是旧构建。刷新后台 MCP 工具清单不能替代页面 UI 工具发现。源码修改后先构建，处理草稿后刷新界面，再次 `list`；涉及后台模块修改时按整包重载规则处理。

## Pinory 宿主补充约定

标准宿主上下文的 `pinory` 命名空间包含 `project`、`packageId`、`instanceId`、有效 `config`、`active`、`navigation`、`refreshKey` 和 `httpBaseUrl`。

可选 `sessionId` 是宿主当前选中的会话，`sessionPending` 为 true 表示新建会话的占位 ID，还未启动 Agent。切换或新建聊天会更新这些字段，保留的 App 视图会看到新会话；已经提交的 Agent 工作以及已经捕获的操作来源仍属于原会话。

- `instanceId` 标识一个打开的视图，不是协议会话 ID。切换聊天和隐藏保留实例，关闭撤销该实例的 UI 工具。
- `updateModelContext` 只更新上下文。宿主保存它的副本；`structuredContent.dirty` 报告未保存状态，业务选择、草稿等由 App 自己定义。
- `sendMessage`（薄 SDK 的 `ask`）适合立即发起请求，绑定宿主接收时的会话、项目、视图和上下文快照。空白会话用原占位 ID 创建；没有选中会话时生成新的项目会话。已存在的目标丢失、属于其它项目或正在执行时，工作明确失败，不能转投当前会话或静默重建。
- 标准消息回执确认接收；回执 `_meta` 中的 `pinory/requestId` 关联工作，`pinory/sessionId` 从 queued 阶段起就标识固定会话。它不代表工作完成。
- 异步业务完成后再回报，应在业务开始前调用 `pinory.agent.capture`（参数 `context` 可选），保存返回的 `{id, sessionId}`。默认捕获此刻选中的 Agent 会话；若业务使用 App 自己的会话，可以显式传入 `session: { mode: "app", key }`。捕获只保存来源，不创建会话或启动 Agent。完成后调用 `pinory.agent.reply({originId, text})`；回报只能使用这份来源，不能替换目标或上下文。成功接收消耗来源一次，重复提交拒绝；失败和取消的业务用 `pinory.agent.release({originId})` 释放未使用来源。薄 SDK 对应 `captureAgent(contextSnapshot?, options?)`，返回 `reply(text)` 与 `release()`。
- `pinory/notifications/agent-work` 通知关联工作状态、文本增量和结果。通过宿主工具 `pinory.agent.read`、`pinory.agent.cancel`（参数 `requestId`）或 `app_ui` 的 `request`、`cancel` 可读取和取消工作；薄 SDK 提供 `readWork`、`cancelWork`。
- `pinory.view.compose` 和 `pinory.view.close` 是宿主通用工具约定，分别填写输入框和请求关闭视图。薄 SDK 提供 `compose`、`close`。

来源绑定项目、扩展身份和发起视图，不能交给另一个视图或包使用。来源保存在当前宿主进程中，重启后失效；未使用来源最多 256 个，App 应及时释放放弃的操作。来源是回报地址，不是权限凭据，执行仍使用原扩展身份及已有执行策略。

```ts
// 下面使用已纳入本包构建的可选薄 SDK client；官方 SDK 接法见完整笔记示例。
const origin = await client.captureAgent({ selectedFile, draft });
try {
  const result = await performBusinessWork(); // 用户在这里切到 B 也不改变来源 A
  const accepted = await origin.reply(`处理完成：${result}`);
  const work = await client.readWork(String(accepted._meta?.["pinory/requestId"]));
  // 通知可能早于回执到达，用 readWork 补读当前状态。
} finally {
  await origin.release().catch(() => {}); // 已接收时无需释放；视图已关闭时来源已回收
}
```

直接使用官方 SDK 时，上述宿主工具通过标准 `app.callServerTool({name, arguments})` 调用，返回值在 `structuredContent`；检查 `isError`。不向标准 `ui/message` 添加自定义协议字段。示例笔记 App 展示了这种接法。

视图关闭回收未使用来源，不自动取消已接收的 Agent 工作。已接收工作在原会话中继续，即使用户切换、新建聊天或关闭 App，也不自动选回原会话；完成时更新会话列表，仅刷新当前仍显示原会话的聊天内容。后台业务工具和项目服务独立于界面。重新打开读取最新业务数据，未保存草稿的持久化由 App 决定。重新连接时恢复通知和读取；写操作不自动重放。

## AI 与 HTTP

完整 Agent 工作使用上面的消息路径，可以使用会话上下文和工具。独立推理使用共享扩展 Host SDK 的 `api.ai.generate({prompt, systemPrompt?, provider?, modelId?, maxTokens?, signal?, onText?})`，复用配置模型、凭据和供应商适配。它同样提供给插件，不创建聊天记录或工具执行循环。App 可把它封装为自己的 MCP 工具，也可以自行连接自己的 AI 服务。

Node 扩展使用 `api.agent.start({text, sessionId?, createSession?, context?, onUpdate?})`、`api.agent.read(requestId)`、`api.agent.cancel(requestId)` 执行完整 Agent 工作。省略目标时，优先继承同项目调用上下文的会话，没有来源会话才生成新会话。显式目标默认必须存在；只有明确创建新会话或空白占位时才传 `createSession: true`。不传 `sessionId` 且明确指定 `createSession: true` 时，生成独立的新会话，不继承调用者的聊天。

Agent 发起包内 MCP 工具调用时，宿主按每次调用传递项目、会话和执行上下文。项目内多个聊天可以共享 MCP 连接，连接建立时的会话不能作为后来调用的回报地址。`api.agent.capture({createSession: false})` 捕获本次调用的会话；缺少来源时明确失败，App 不应静默改用新会话或直接改写存储绕过工具错误。

后台异步业务先 `const origin = await api.agent.capture({sessionId?, createSession?, context?})`，完成后 `api.agent.start({originId: origin.id, text, onUpdate?})`，不能同时传新目标或上下文。放弃操作调用 `api.agent.release(origin.id)`。来源捕获发起时的调用上下文；回报不重新读取后来调用的会话。读取、取消和来源操作绑定原扩展身份及项目；原生与 Worker 使用相同接口。UI 来源还绑定视图，不能作为后台来源转交给另一个调用者。

工作状态为 queued/running/cancelling/cancelled/completed/failed，接收回执不等于完成。独立推理优先使用项目和全局默认模型，显式指定模型时必须同时给 provider 与 modelId。

`text` 是投递给 Agent 的业务指令；`context` 仅用于需要 Agent 理解的业务上下文，例如选中文件或草稿内容。请求 ID、视图 ID、任务 ID 等运行追踪信息保存在工作回执和业务运行记录中，不自动拼入聊天。没有业务上下文时省略 `context`。

`agent.start`、`ai.generate` 和 `ai.fork` 统一检查“使用 Agent 与模型”（`agent.invoke`）。授权绑定真实 App / 插件来源及项目，在创建 Agent 会话或发送生成请求前执行；不因会话、任务或模型服务变化再次询问同一项已允许的权限。模型调用不再借用“调用在线服务”的授权，App 也不需要先在业务代码里调用 `security.enforceExecution`。后台缺权登记待处理，用户在前台准备；拒绝的新工作不会发送生成请求。`approvalMode` 支持 `smart`、`manual`、`off`、`trusted`；`off` 是缺少授权就停止，`trusted` 是完全信任、无需操作审批。目录、隔离、身份和扩展启用状态独立生效；不能增加 App 专用放行分支。App 自行实现的外部服务调用仍遵循扩展运行环境边界。完整规则见 [权限系统](security.zh-CN.md)。

UI 可通过标准工具 progress 接收文本候选增量，并使用 AbortSignal 取消。宿主为共享 MCP 连接分配独立进度关联，返回原视图的 token，不把其它视图的进度混进来。服务端仍必须响应取消；外部服务忽略取消时，宿主不能证明远端执行已结束。

界面内生成应显示运行、失败及取消状态，输出先作为候选。应用候选时检查源版本和本地草稿，冲突保留内容并让用户合并或重新生成。文件 App 使用这个流程。

HTTP/REST 继续适用于业务 API、上传下载、图片、视频和流式响应。声明 `serverApis` 后，UI 使用 `client.httpUrl(apiId, query)` 获取绑定本包、项目和视图的 URL。宿主只分发，业务 handler 处理请求与响应；普通业务参数不能切换包或项目。JSON 后台入口仍可使用共用 Server API 合同，详见 [扩展合同](extension-contract.zh-CN.md)。

## 配置接入

App 使用与插件相同的 `configSchema`、`uiHints`、可选 `configPanel`、`runtimeEntries`、`projectServices` 和 `serverApis`。宿主扩展配置与 App 内部设置有不同的职责和存储位置：

| 类别 | 编辑入口 | 存储与校验 |
| --- | --- | --- |
| 宿主扩展配置 | 扩展管理页的通用表单或包声明的 `configPanel` | `apps.entries.<id>.config`，由共享配置合同校验、合并 |
| App 内部设置和业务数据 | App 自己的 UI 或工具 | 包声明的私有数据层，由 App 自己定义结构、默认值、校验和读写 |

宿主配置管理安装、启停、接入和运行默认参数，例如服务地址、凭据引用、调度服务检查间隔、并发上限。启用状态为 `apps.entries.<id>.enabled`。扩展管理页只有当前项目配置：按清单默认值、全局默认值、项目覆盖读取，保存只写项目差异，不提供项目／全局编辑切换。配置面板从 Core 收到已保存的有效 `config`，不能另行合并 settings 文件；修改普通配置时用与插件共用的补丁协议交给宿主草稿，由统一保存入口持久化。`configSchema` 定义这些配置的结构、默认值和校验规则，`uiHints` 控制表单展示。设置面板合同独立于主工作区 MCP Apps UI；配置面板绑定当前项目（`scope=project`），业务数据的层级选择由面板自己表达。停用时不加载业务面板，通用配置仍可维护。

App 内部设置管理用户在业务界面维护的状态，例如具体计划的执行周期、提示词、执行条件。它们属于 App 数据，不能为了复用宿主表单校验而放进宿主配置，再隐藏重复的编辑入口。UI 通过业务 HTTP 读写，Agent 通过 MCP 调用同一业务实现；界面自身的数据操作不等待 MCP。保存内部设置不得顺带写回未编辑的宿主配置。字段、面板上下文、RPC 与保存通知见[配置表单与自定义面板](configuration-panels.zh-CN.md)。

```json
{
  "uiHints": {
    "endpoint": {},
    "timeoutMs": {"advanced": true}
  }
}
```

上例的字段标题在语言包 `display.settings.endpoint.label` 和 `display.settings.timeoutMs.label` 中提供。若 App UI 也提供接入配置入口，仍使用同一份配置；业务设置只由本包管理。

内部设置的数据层由 `dataScopes` 和包的业务设计决定，不自动继承宿主配置的全局、项目合并方式。全局安装的 App 可以声明项目和全局数据，但项目业务设置不因此变成所有项目共享。文件名和业务 schema 由 App 自行选择，宿主只提供通用数据目录、执行边界和生命周期。例如任务 App 只声明项目数据层，其内部设置存放在当前项目的 `.pi/data/app.pinory-tasks/settings.json`；这不是其它 App 必须采用的文件格式。

## 后端 API 与项目服务

本节同时适用于 App 的 `app.json` 和插件的 `plugin.json`。按工作性质选择入口：

| 清单字段 | 用途 | 何时运行 |
| --- | --- | --- |
| `runtimeEntries` | 系统可信入口可使用 Pi 原生能力；第三方当前支持可序列化工具声明与异步执行 | Pi 会话扩展加载时 |
| `serverApis` | 界面数据读写、上传下载等业务 HTTP | 收到业务请求时，不等待 MCP |
| `projectServices` 配合 `lifecycle: "project"` | 定时工作或持续监听 | 扩展有效启用且用户开启后台运行后 |
| `mcp.servers` | 向 Agent 提供工具和资源 | 按 [MCP 规则](mcp.zh-CN.md#加载原则)连接 |

定时工作显式声明 `mode: "scheduled"`，提供短暂的计划登记入口与 `run` 回调。宿主持久保存下次到期时间、派发队列并回收闲置执行环境；扩展不保留每项目轮询计时器。真正持续接收消息的连接使用 `mode: "continuous"` 和可清理的 `start/stop`；省略 mode 当前按 continuous 处理，新定时服务必须明确声明 scheduled。

Pinory 启动后为已登记项目协调后台计划，启停、配置变化、项目移除和重载也会重新协调。每次工作绑定原项目身份，使用该项目数据和 Agent；系统或全局安装不等于只运行一份跨项目业务状态。共享代码的加载与项目工作身份分别管理。

页面、MCP、后台工作各自管理生命周期。关闭页面、切换项目或 MCP 空闲断开不取消已授权计划；未启用后台的扩展不会仅因安装在全局而自动运行。后台发起 Agent 工作使用 Host API，无需先连接 MCP。普通计时和数据读写不调用模型；发起 Agent 或模型请求才产生模型用量。

完整声明、计划登记、并发与恢复、账号绑定、授权以及停止清理以[后台工作](extension-background.zh-CN.md)为准，避免在此重复另一套调度规则。任意语言的后端通过 `projectServices.api` 接收后台 HTTP 回调，与 Node 模块导出共用同一调度器；计划与锁方法见 [Host API v1](extension-backends.zh-CN.md)。

停止时取消并等待自己创建的任务、连接、句柄和进程；不能关闭其它所有者的共享服务。计划与状态应持久化，不只保存在模块变量中。业务实例回收见[生命周期与资源所有权](extension-backends.zh-CN.md#生命周期与资源所有权)。

## 服务与发布

自有数据由宿主分配到 `.pi/data/app.<id>`，未声明时默认项目层；原生入口使用 `pinory.data`，受管进程使用同一目录上下文，不需要自己拼接路径。访问自有数据不需要开启“修改项目配置”；访问其余 `.pi` 内容需要该权限。隔离模式由 Supervisor 落实目录视图；本机完整访问中的直接系统调用仍属于本机信任边界，Host API 权限检查不能代替操作系统沙箱。数据层上限、默认值、只读系统层与隔离规则见 [数据作用域](plugin-data-scopes.zh-CN.md)。App 停用或移除应停止拥有的服务、子进程、监听器及连接；完成 stop 回调代表活动工作已回收，清理逻辑不能删除其它扩展或共享目录的数据。

推荐从独立笔记示例复制源码到自己的开发目录，安装依赖并运行该包的 UI 构建。安装目录必须包含清单指向的成品 HTML、脚本、样式、Node 入口和所需运行依赖；宿主不会替项目或全局 App 编译 UI。直接复制整包时，包内相对路径不变，无需使用 Pinory 打包器。

在 Pinory 源码开发环境中，也可用通用打包器生成独立成品；以下 `source` 可以在任何位置，不要求位于 `resources/apps`：

```powershell
node scripts/package-app.mjs C:/work/my-notes C:/work/my-notes-package
```

App 和插件共用这个打包器。分发输出目录，不上传开发目录。商城不会替作者编译源码。自行构建的 UI 和插件面板需要事先构建；打包器可以构建 `ui/vite.config.ts`，只有已有成品时才传 `--skip-ui-build`。

只在前端构建时使用的库放在 `devDependencies`，Node 运行依赖声明在本包的 `dependencies`。有 npm v3 锁且本包安装与锁一致时，打包器会尝试把可独立运行的纯 ESM 库编进成品，保留许可说明。其余运行依赖保留依赖关系和锁文件，包括嵌套依赖。原生模块、动态加载、共享依赖、外部进程等可能仍需单独安装。模板、Python 程序、锁文件和原生库等用清单 `files` 声明包内路径，通过 `packageDir` 定位。

同一个 JS/TS 入口只编译一次，包括 `browserProvider.entry` 和 `secretProvider.entry`。非可选的 `peerDependencies` 必须有对应锁记录。npm v2 锁按 v3 格式输出运行依赖，不带重复的开发依赖树。服务明确引用的 `package-lock.json` 即使不含运行依赖也会保留。源码里的锁文件不变。

商城默认用轻量包。明确要求离线交付时，追加 `--with-dependencies --target=linux-x64`（省略 `--target` 则使用打包机的系统和架构）。打包器按锁文件收集剩余的 npm 归档和 Python wheel，优先复用已有文件，缺失时从 Pinory 默认源下载，校验后放进 `vendor/`，不复制 `node_modules` 或虚拟环境。原生程序由作者提供，运行环境需另行准备。按目标系统分别验证，见[离线交付](marketplace-offline-dependencies.zh-CN.md)。

## 安装成品与连接排查

通过 `manage_resource` 或扩展管理页导入成品，再启用 App 并从应用栏打开。成品应能独立运行，不能从开发源码的父目录查找依赖。修改已安装 App 时，在普通工作目录准备成品，再通过同一导入流程替换。

无工具的 App 可以返回空工具清单。`Cannot find module` 通常表示包缺少代码或依赖；`Version negotiation probe failed` 只标记连接初始化失败，应继续查看随后报告的模块、权限或网络错误。

扩展 MCP 初始化或工具清单刷新失败时，宿主报告具体服务与错误，该服务的工具暂不注册；其它扩展和普通聊天继续可用。不会伪造成功或改用低层同 ID 包。修复安装包后可刷新清单，后续会话加载也会重试未取得清单的服务。

## 开发、重载与诊断

SDK 界面加载后，需要在 30 秒内完成与宿主的界面初始化；脚本崩溃或始终没有握手时，宿主显示启动失败，并提供重载和具体错误详情，不无限显示加载中。该期限不要求后台 MCP 提前连接，也不适用于无需 SDK 握手的普通页面模式（connection: page）。失败后不会自动重放业务操作，手动重载会创建新的界面连接。

使用 `createAppServer` 时，`watchPaths` 的监听在独立 Worker 中异步建立。默认不递归进入 `.pi`、`.git`、`node_modules`、`dependencies`、`.pinory-installed`、`runtime-home` 和 `__pycache__`，防止安装依赖或缓存写入触发业务刷新。显式列在 `watchPaths` 的目录仍会监听，包括扩展自己的 `.pi/data/...`；新增业务子目录会自动接入。确有其它监听要求时可通过 `watchIgnoredDirectories` 指定要跳过的目录名称。不要用整个项目或依赖树的变动代替准确的业务数据通知。

Pinory 的主窗口始终以对话和应用使用为主，不提供常驻开发面板。应用菜单提供“刷新界面”“重载应用”和“查看详情”；版本、请求耗时和连接标识只在详情中显示。错误先用简明状态提示，不把堆栈或开发日志铺在工作区。

刷新界面只重新建立当前视图，不停止项目后台服务。重载应用检查未保存修改和正在执行的工作，停止该包业务实例、清理模块依赖并失效工具缓存；MCP 由下一次真实调用按需启动，不为刷新元数据而探测所有项目。显式开启的该包项目后台服务单独恢复，后台权限请求不阻塞重载响应。包修订未变化时保留其它设备的页面连接、资源地址和内容；后台恢复后派发新请求，不重放已发送写操作。包内容变化、停用或卸载仍会使旧页面失效，处理草稿后再刷新。共享包重载可能影响其它项目的后台实例。Agent 在窗口中恢复已有标签的接口见[上文](#agent-打开-app)。

把浏览器资源放进扩展构建后的界面目录，不要从 `node_modules` 或已安装的运行环境目录直接加载。包修订未变时，Pinory 会复用资源网址；旧网址不会返回替换后的文件。更改已安装 App 的界面后，重载应用获得新网址。

当前视图主动刷新或重载时显示进行中状态，关闭旧连接属于正常替换过程；替换失败才显示操作失败。事件通道连接期间，视图不会因没有点击、输入或业务请求而失效。最后一个事件通道断开后保留 90 秒重连窗口；失联视图遗弃的请求不能无限延长回收期限，超期清理仍保留前端页面供用户处理草稿。停用、卸载或包绑定改变会立即使连接失效，不受重连窗口影响。重连恢复原页面的读取、通知和上下文，不重放写操作。

App 应通过 MCP Apps `ui/update-model-context` 的 `structuredContent.dirty` 报告未保存修改。失效或更新不会关闭含草稿的界面，宿主也不会自动重放进行中的调用。未保存时，手动刷新或重载需要用户确认放弃；Agent 直接重载仅放弃目标标签的修改。整包重载还要求其他视图没有已报告的未保存修改、包没有正在执行的请求。开发者修改源码后执行重载即可，不需要用 Proxy、随机查询参数或自行管理宿主模块缓存。

包内 MCP、JSON、HTTP handler 和项目服务在相同项目、安装包路径、扩展类型及执行约束内，共用一个可销毁的 Worker 与模块依赖图；插件和 App 使用同一机制。执行位置、工作目录、目录范围、网络策略或数据作用域不同，可以使用不同 Worker。不能依赖跨项目、跨执行边界的模块全局变量共享业务状态，应把需要持久保存或跨边界共享的数据写入自己的存储。

当前可信本机模式按活跃项目惰性启动 Node 进程，在进程内复用扩展 Worker；项目进程的工作目录固定为项目根。严格隔离模式中，扩展进程由 Runner 在项目容器内按扩展身份启动，工作目录为 /workspace。第三方 runtimeEntries 通过 Pi 可信代理注册可序列化工具、异步命令及限定事件，支持执行、进度更新和取消；工厂及回调在授权 Worker 中运行，本机和隔离模式使用同一包入口。具体 JSON 子集及未支持的同步状态和终端 UI 能力见[Pi 运行合同](pi-runtime.zh-CN.md#新版入口取舍)，不能把代理子集当成完整 Pi API。系统随 Pinory 发布的可信入口仍按系统组件加载。扩展可用相对路径访问项目文件，无需拼接 PINORY_PROJECT_DIR；包内资源和私有数据分别使用其分配路径。详见[项目级 AI 系统运行与路径合同](project-paths.zh-CN.md)。

宿主按需加载执行能力：网络 MCP Worker 不加载 App 发现和业务容器，纯项目服务不预先监听 HTTP 端口，首次业务请求才创建内部监听。页面、调用和持续服务分别持有运行环境；普通模块调用全部释放后，App 的空闲模块最多保留 5 分钟，插件最多 60 秒，空闲模块缓存总上限为八个。App 的热 MCP 租约会同时持有其模块 Worker，连续 5 分钟无业务调用后释放。执行中的调用、上传、响应流和实际后台工作不算闲置，计时从工作完成后开始；订阅、页面打开和宿主心跳本身不等于业务工作。MCP 与模块共享剩余闲置期限，不在关闭 MCP 后再多等待一轮。真正运行的后台服务仍有独立所有者，扩展应通过现有生命周期释放已完成的服务。重开页面可以复用尚存的 MCP 和模块；缓存已回收时正常重新加载。浏览器另外管理独立的浏览器进程，见[浏览器生命周期](browser.zh-CN.md#生命周期细节)。Pi runtimeEntries 的工具注册代理按会话启动和停止，与包内 handler 和外部 stdio MCP 的生命周期不同。

打开页面、连接后台 MCP 和建立业务数据库连接是独立环节。静态界面通过页面桥与宿主通信，不因此连接后台 MCP；业务 HTTP 请求可单独启动业务入口。MCP 在真正使用时才连接，动态 HTML 资源入口则需要先连接 MCP 取得页面。数据库连接由扩展业务代码决定，宿主提供执行环境及已授权网络，不统一建立或预热扩展的数据库连接。

包入口的顶层代码仍会在首次使用时执行。顶层只保留轻量声明；把索引构建、浏览器启动、数据库扫描及较重的可选 SDK 移到真正需要的函数，用动态导入和共享 Promise 复用初始化。初始化失败应清除可重试的 Promise，避免把失败永久缓存；有副作用的操作不得自动重放。项目服务 `start` 完成必要初始化即可返回，持续工作应异步执行，并在 `stop` 中取消和等待自己创建的工作。HTTP 和 MCP 入口复用业务层，避免一方导入另一方协议 SDK。宿主发布构建会保留 Worker 的按需加载边界；自定义 Pinory 发布流程必须携带完整 `build/server/`（包含同级 Worker 分块），不能只复制 `security-worker.mjs`。扩展自己的发布规则仍按[独立包与依赖](#独立包与依赖)执行。

诊断只保留有界的操作记录：请求编号、阶段、结果类别、耗时、安装包修订、包版本和实例。Worker 异常退出会另行保留退出码、信号、执行后端及 PID 或线程号；失败的调用不会自动重放，下一次明确请求可以启动新 Worker。不会记录工具参数、消息正文、返回内容、凭据或任意错误堆栈。用户详情和 Agent 的 `app_ui(action="diagnostics", instanceId=...)` 读取同一组记录。Agent 可用 `app_ui(action="reload", instanceId=...)` 重载空闲且无草稿的包；有草稿或运行中操作时返回明确拒绝，不能强制丢弃。

Worker 启动诊断将依赖检查、Runner/进程启动和模块初始化分别计时；总启动耗时达到 1.5 秒时记录一条不含业务参数的日志，App 诊断结果也会提供这些分段耗时，便于确认慢在依赖准备、容器执行入口还是扩展模块初始化。

修订标识依据包内文件的名称、大小和修改时间生成，排除 `node_modules`、`.git`、`.pi`，用于提示资源变化，不是文件内容校验或供应链完整性证明。界面修订标识打开连接时的包状态，运行实例修订标识该 Worker 创建时的包状态；修改源码后刷新界面不会替代重载后端。

可选客户端辅助库的工具调用与上下文、消息、关闭操作支持 `timeout`、`maxTotalTimeout`、`signal` 和 `onstate`（pending/succeeded/failed/cancelled）。默认总等待上限 120 秒，包括连接就绪时间；`timeout` 是执行阶段的请求超时，`maxTotalTimeout` 是总等待上限，省略时等于 `timeout`。工具调用还支持 `onprogress`，仅在服务实际报告进度时触发。长操作需明确设置时间上限，并遵循后端清单的请求时限。错误类型为 `TIMEOUT`、`CANCELLED`、`CLOSED` 或 `REMOTE_ERROR`。调用超时或取消只表示等待结束，不能证明写入没有发生，也不保证回滚。宿主和 SDK 不自动重试业务调用；界面应显示“结果尚未确认”，再通过只读查询核实状态。

主界面是无 `allow-same-origin`、无 `allow-modals` 的沙箱 iframe。App 应在自身界面实现确认框、Toast 和表单，调用 `alert/confirm/prompt` 时，Pinory 只在当前应用中短暂提示，不显示或转发弹窗内容；`confirm` 返回 `false`，`prompt` 返回 `null`。iframe 隔离页面样式与 DOM，但不承诺独立的内存或 CPU 限额。

App 和插件的定时工作、持续监听、项目身份及资源回收统一遵循[后台工作](extension-background.zh-CN.md)。页面保活与 MCP 协作连接分别管理。

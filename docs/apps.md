# App 开发与接入

**给 AI 编程助手：实现或修改 App 前，先查阅本页和 [App 与插件通用接口](app-platform.md)。按功能查找接口：页面布局、跳转、分享、文件、提醒和 Agent 对话见通用接口；安装清单、UI 通信和后台开发见本页。找到候选接口后，先确认它覆盖当前需求并检查 `capabilities()` 的可用状态和限制，再优先使用。没有合适接口的部分由 App 自行实现，不必让整套 App 强行接入。**

App 包含插件的扩展能力，增加主工作区界面和界面交互。App 与插件共用发现、配置、Skill、原生 Pi hooks、项目服务、目录和执行策略；身份、安装目录和设置命名空间独立。总边界见 [扩展合同](extension-contract.md)。

[完整笔记示例](examples/notes-app/README.md) 可独立构建和安装，展示官方 SDK 接入、配置、资源订阅、UI 工具、Agent 请求和版本冲突；不会自动加载为内置 App。

## 独立包与依赖

**包内代码和导入路径不依赖安装层；同一份构建产物可以分别安装到清单声明允许的层级，无需为路径差异维护三份代码。** 每份安装的可见范围、配置和可声明的数据层上限由实际安装目录决定；项目安装只属于当前项目，不能向上变成全局或系统应用。宿主注入实际的包目录、项目目录和数据目录。

新建 App 从上面的独立示例开始。相对导入用于包内模块，例如 `./store.js`；第三方库使用包名导入，例如 `@modelcontextprotocol/server`，并随包发布运行依赖。不能用 `../../../../resources/...`、开发机器的绝对路径或 `app/core/...` 导入宿主源码。`resources` 属于 Pinory 安装目录，不属于用户项目；跨出安装包寻找宿主文件会破坏可移植性，调整 `../` 的数量无法解决。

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

安装到哪个作用域不改变依赖规则。后端运行依赖必须随包携带，或声明锁文件由统一环境机制准备到该扩展的私有数据；不能依赖 Node 恰好从 Pinory 父目录找到 `node_modules`。前端 SDK、框架和样式构建为包内浏览器资产。运行时使用注入的 `context.packageDir` 定位包资产，使用 `context.pinory.data` 读取分配的数据目录，不从入口文件层数推导宿主或项目目录。

后端语言不限定 JavaScript。直接 stdio 服务只要真实支持 MCP `2026-07-28`，可使用任意语言；包也可选择新版协议薄适配层调用 Python 或原生业务程序。Node/Python 的共享运行时、自动下载、`environment` 声明及私有依赖合同见 [多语言运行环境](runtime-environments.md)。完整的 [Python/原生示例](examples/polyglot-app/README.md) 可独立复制、构建和发布，不自动增加常用应用。

`resources/extension-runtime/` 是 Pinory 源码树中的共享 SDK 实现位置，不是已发布的 npm 包，也不是 App 安装后的导入路径。使用这些可选 helper 时，发布构建须将所需实现打入安装包。内置 App 的源码构建可引用仓库共享实现，但成品与其它 App 遵守同一规则：不能保留指向宿主源码树的导入。宿主能力优先使用注入的 `context.pinory`，无需导入宿主源码。宿主不改写错误导入、不另设 App 专用运行库、不为某个包补路径别名。

## 安装和清单

| 安装层 | 包目录 | 可见范围 | 设置 |
| --- | --- | --- | --- |
| 系统 | `resources/apps/<id>` | 该 Pinory 安装下的各项目 | 全局和项目覆盖 |
| 全局 | `userdata/.pi/apps/<id>` | 当前用户的各项目 | 全局和项目覆盖 |
| 项目 | `<project>/.pi/apps/<id>` | 仅当前项目 | 仅当前项目 |

数据层上限同样由安装目录决定：系统安装可声明 `system/global/project`，全局安装可声明 `global/project`，项目安装只能声明 `project`。实际分配仍取决于 `dataScopes`，默认只有项目数据；系统数据只读。例如声明全局数据或全局业务实例的包不能原样安装到项目层，宿主会报告声明越界。

项目包覆盖同 ID 的全局包，全局包覆盖系统包。高层包损坏时报告错误，不回退到低层包。私有数据根、安装层级和一般工作目录是独立维度，见 [数据作用域](plugin-data-scopes.md) 与 [权限和执行隔离](security.md)。

全局与项目应用在扩展详情中按包卸载，与插件和独立 Skill 共用卸载入口、停止资源和回滚规则。默认保留数据，也可在确认时逐项选择删除该包的全局/项目数据。系统应用只支持停用，详见 [卸载](plugin-management.md#卸载)。

```json
{
  "id": "my-notes",
  "name": "笔记",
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
    "id": "notes", "label": "笔记", "icon": "document",
    "entry": "./ui/dist/index.html", "instanceScope": "project",
    "server": "main", "resourceUri": "ui://my-notes/main.html",
    "runtime": {
      "contractVersion": "1.0", "preferred": ["web"], "minimum": "web",
      "requiredCapabilities": ["viewport", "pauseResume"]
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
  "uiHints": {"compact": {"label": "紧凑显示"}}
}
```

`entry` 是包内 HTML 的资产定位路径；界面内容通过 `server` 对应服务的标准 `resources/read` 获取，MIME 为 `text/html;profile=mcp-app`。`resourceUri` 必须是 `ui://` URI。工具用标准 `_meta.ui.resourceUri` 关联界面，`_meta.ui.visibility` 区分 `app` 与 `model` 可见性。

若界面 HTML 完全由包内 `entry` 提供，且不依赖资源响应中的 `_meta.ui` 或动态 HTML，可在该视图声明 `"uiSource": "entry"`。宿主直接加载包内页面，在页面加载和 UI 握手后尝试一次后台 MCP 预连接，并优先让首批 HTTP 数据完成。界面及自身 HTTP 数据操作不等待 MCP；预连接失败不使页面失效，也不循环重连。连接可复用，连续空闲 5 分钟后回收（每 30 秒检查），最后一个视图关闭时立即释放。执行中的 MCP 调用不回收，空闲时间从调用结束开始计算；页面事件和普通 HTTP 业务读写不延长 MCP 空闲期限。后续实际需要 MCP 时重新连接，并在发送业务调用前检查旧连接；不定时探活，也不自动重放已发送的写入。后台仍应提供声明的 `ui://` 资源，供其它 MCP 客户端使用。省略 `uiSource` 或声明 `"resource"` 时，继续从标准资源接口加载 HTML 及安全元数据，这种动态入口需要等待 MCP 资源读取。`connection: "page"` 无 MCP 后台，只能使用 `entry`。工作台打开视图时可随连接一次获取宿主能力和包内 HTML，减少后续请求；未随连接提供的内容按原接口获取。无论使用哪种加载方式，必需能力检查通过后才执行页面脚本，刷新时重新读取，恢复连接时保留当前页面。

`instanceScope` 为 `project` 或 `global`，说明视图业务归属。全局业务实例要求包的安装层和数据声明支持全局；界面连接始终绑定打开时的项目，跨项目共享业务数据由 App 自己明确实现。视图的目录及数据声明可以收窄包声明，不能扩大。

`adapterVersion`、`storageVersion`、`stateSchema`、`initialState`、`actions` 和旧 `capabilities` 字段已移除，出现时拒绝清单。宿主不要求业务采用统一 JSON 状态快照。业务数据、草稿存储、事务和版本冲突由 App 所有。

`runtime` 是可选的 App 运行时合同。当前只支持 `contractVersion: "1.0"`、`minimum: "web"` 和 `preferred: ["web"]`；`requiredCapabilities` 目前可声明 `viewport` 与 `pauseResume`。未知字段、版本、平台或必需能力会报清晰的清单错误，不会静默降级。旧清单没有 `runtime` 和 `presentation` 时继续使用工作区视图；声明 `runtime` 但省略 `presentation` 时，手机默认使用沉浸视图、桌面仍使用工作区。是否进入手机沉浸视图由 App 开发者在 `presentation.mobile` 中明确决定：文件、任务等尚未为宿主胶囊和安全区适配的普通 App 应声明 `workspace`；只有完成适配的 App 才声明 `mobile-immersive`。声明 `presentation.mobile: "workspace"` 可让 App 在手机保留工作区；`preferredOrientation` 只通知当前方向偏好，不会锁定屏幕方向。

`presentation.layout` 决定页面如何占用宿主区域，和 `presentation.mobile` 的工作区/手机沉浸切换是两个独立选项。省略时为 `immersive`：iframe 占满宿主区域，胶囊悬浮在内容上方，应用根据 `viewport.safeArea`、`viewport.capsule` 和 `viewport.usableRect` 排布内容，避免按钮被遮挡。普通表单页面可以显式声明 `"layout": "safe"`：宿主将 iframe 放在安全区及胶囊下方，页面无需重复留白。完整接入方式见[布局与手机安全区](app-platform.md#布局与手机安全区)；内置星环弹球采用铺满布局，笔记和多语言示例显式采用安全布局。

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

包内 Node handler 在 `trusted-local` 下属于本机信任边界，可以直接使用 `fs`、网络和子进程；使用宿主托管的能力时，由对应能力入口检查策略。在 `isolated-strict` 下，宿主先建立受管 Runner 和数据挂载，再在 Runner 内导入并执行 handler；Runner 不可用时直接拒绝，不回退到宿主进程。传输认证不等于逐次审批内部系统调用。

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

首屏先渲染界面，再读取必要业务数据。`uiSource: "entry"` 的静态 MCP App 在页面加载及 UI 握手完成后，宿主尝试一次后台 MCP 预连接，并让同项目、同包正在执行的 HTTP 数据请求优先完成；持续繁忙时可以跳过这次预连接。无 HTTP 请求的 App 也会尝试预连接。预连接失败不影响页面、HTTP 或草稿，不在后台无限重试。实际 MCP 操作立即连接或复用正在建立的连接，不等待这次预连接的排队；连续空闲 5 分钟后回收，之后按需重连。不要自行加心跳或等待 MCP 成功才初始化业务界面。`connection: "page"` 不启动 MCP；动态资源 UI 仍需先通过 MCP 获取 HTML，适用于确实需要后端动态生成界面的情况。普通打开、HTTP 读写和 MCP 握手本身都不会调用模型。

`resourcesChanged` 回调同时接收 MCP 数据更新、业务更新及宿主恢复连接后的补读通知；回调应刷新业务数据并保留未提交草稿。业务写入后调用注入的 `context.pinory.extensions.notifyDataChanged()`，通知同项目、同 App 的所有打开视图；后台任务和 Agent 工具也使用这个入口，无需维持 MCP 订阅。通知只包含当前扩展身份，多次连续变化合并发送，不携带业务内容或启动模型。可选的包内 `notifyAppDataChanged(appId, projectDir)` helper 提供尽力通知，通知失败不改变已保存结果。全局业务跨项目共享时，包仍需自行实现对应的数据同步。

`client.call` 仍支持调用 MCP 工具，但这种调用需要后台连接就绪，不适合作为普通界面读写的必经路径。页面事件连接用于通用 UI 交互和数据通知，独立于 MCP 的空闲回收；重连连接本身不会发起模型请求。

### 通用文件分享

任意 App 都可以调用 `client.shareFile()` 打开宿主统一的“分享文件”面板，让用户选择目标 App；文件 App 和其它 App 使用同一入口。接收端在对应的 `app.json` App 声明中设置 `"acceptsFiles": true`，不需要声明文件类型，再用 `onFile` 处理浏览器 `File`；首次打开和已经打开时均会收到：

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

每次分享最多 15 MB，临时内容最长保留 5 分钟，交付结束后释放。目标只得到当前文件的内容、名称和类型，不会获得宿主路径或其它文件的访问权。内置文件 App 将收到的文件保存为项目 `Attachments` 中的副本，重名时自动更名，不覆盖原文件；存在未完成的编辑时会拒绝接收。

MCP 工具参数、结果和 UI 上下文使用 JSON 数据。薄封装在发送时生成 JSON 快照，支持 Vue 等框架的响应式表单；函数、循环引用和其它非 JSON 值不得作为消息数据传递。

```ts
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({name: "my-notes", version: "1.0.0"}, {tools: {}}, {autoResize: false});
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
  renderProject(host.pinory.project, host.theme);
};
app.setNotificationHandler("notifications/resources/updated", () => { void refresh().catch(showError); });
async function call(name, args = {}) {
  const result = await app.callServerTool({name, arguments: JSON.parse(JSON.stringify(args))});
  if (result.isError) throw new Error(result.content.filter(item => item.type === "text").map(item => item.text).join("\n"));
  return result.structuredContent;
}
async function refresh() {
  const data = await call("notes.read");
  renderDataWithoutReplacingDirtyDraft(data);
}
await app.connect();
renderProject(app.getHostContext().pinory.project, app.getHostContext().theme);
await refresh();
// 点击普通按钮直接调用工具，不启动模型。
// call("notes.save", {text, expectedRevision});
// app.updateModelContext({structuredContent: {selection, draft, dirty}}); // 不启动 Agent
// app.sendMessage({role: "user", content: [{type: "text", text: "分析当前选择"}]});
// call("pinory.view.compose", {text: "@notes.md"}); // 只填写会话输入框
window.addEventListener("pagehide", () => { void app.close(); });
```

UI 运行在不允许同源访问的 iframe 内。SDK 与脚本、样式随包发布，界面不能读取宿主 DOM、认证信息或存储。Pinory 的连接凭据留在宿主。

UI 工具是可选能力，与 App 后端提供的工具独立。只调用后端工具的界面可以使用 `new App(info, {})`，无需实现 UI 的 `tools/list` 或提供占位工具。需要让 Agent 操作界面时，UI 声明 `tools` 能力并实现工具列表和调用；宿主仅在 UI 声明该能力时通过标准 `tools/list` 发现、通过 `tools/call` 执行。工具应在真实界面应用操作后返回回执，目标不存在或草稿阻止操作时报告失败。

HTML 资源的 `_meta.ui.csp` 可声明 `resourceDomains`、`connectDomains`、`frameDomains`、`baseUriDomains`。宿主在 srcdoc 内应用 CSP，默认只允许当前视图资产、本包 HTTP 地址和 data/blob 媒体；额外来源必须声明，不能通过修改 HTML base 绕过。inline 模块由宿主 nonce 允许；不默认开放 unsafe-eval。

UI 的业务工具与 Agent 工具调用相同业务函数。Core 不实现文件、任务或其它 App 的业务方法。`app_ui` 是 Pi 的通用视图发现和调用工具：`list` 返回当前项目的实例、工具 schema 和上下文，`call` 必须指定 `instanceId`、`tool`、`arguments`。该入口代理标准 UI 工具，不针对固定 App。

## Pinory 宿主补充约定

标准宿主上下文的 `pinory` 命名空间包含 `project`、`packageId`、`instanceId`、有效 `config`、`active`、`navigation`、`refreshKey` 和 `httpBaseUrl`。

可选 `sessionId` 是宿主当前选中的会话，`sessionPending` 为 true 表示新建会话的占位 ID，还未启动 Agent。切换或新建聊天会更新这些字段，保留的 App 视图会看到新会话；已经提交的 Agent 工作以及已经捕获的操作来源仍属于原会话。

- `instanceId` 标识一个打开的视图，不是协议会话 ID。切换聊天和隐藏保留实例，关闭撤销该实例的 UI 工具。
- `updateModelContext` 只更新上下文。宿主保存它的副本；`structuredContent.dirty` 报告未保存状态，业务选择、草稿等由 App 自己定义。
- `sendMessage`（薄 SDK 的 `ask`）适合立即发起请求，绑定宿主接收时的会话、项目、视图和上下文快照。空白会话用原占位 ID 创建；没有选中会话时生成新的项目会话。已存在的目标丢失、属于其它项目或正在执行时，工作明确失败，不能转投当前会话或静默重建。
- 标准消息回执确认接收；回执 `_meta` 中的 `pinory/requestId` 关联工作，`pinory/sessionId` 从 queued 阶段起就标识固定会话。它不代表工作完成。
- 异步业务完成后再回报，应在业务开始前调用 `pinory.agent.capture`（参数 `context` 可选），保存返回的 `{id, sessionId}`。捕获只保存来源，不创建会话或启动 Agent。完成后调用 `pinory.agent.reply({originId, text})`；回报只能使用这份来源，不能替换目标或上下文。成功接收消耗来源一次，重复提交拒绝；失败和取消的业务用 `pinory.agent.release({originId})` 释放未使用来源。薄 SDK 对应 `captureAgent(contextSnapshot?)`，返回 `reply(text)` 与 `release()`。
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

`ai.generate` 是宿主托管的模型网络访问，沿用统一扩展授权：记录真实 App 身份，检查 `net.connect`，复用相同来源在有效范围内的“访问网络”类别授权，不因模型服务目标变化再次审批。`approvalMode` 支持 `smart`、`manual`、`off`、`trusted`；`off` 是缺少授权就停止，`trusted` 是完全信任、无需操作审批。目录、隔离、身份和扩展启用状态独立生效；不能增加 App 专用放行分支。App 自行实现的外部服务调用仍遵循扩展运行环境边界。完整规则见 [权限系统](security.md)。

UI 可通过标准工具 progress 接收文本候选增量，并使用 AbortSignal 取消。宿主为共享 MCP 连接分配独立进度关联，返回原视图的 token，不把其它视图的进度混进来。服务端仍必须响应取消；外部服务忽略取消时，宿主不能证明远端执行已结束。

界面内生成应显示运行、失败及取消状态，输出先作为候选。应用候选时检查源版本和本地草稿，冲突保留内容并让用户合并或重新生成。文件 App 使用这个流程。

HTTP/REST 继续适用于业务 API、上传下载、图片、视频和流式响应。声明 `serverApis` 后，UI 使用 `client.httpUrl(apiId, query)` 获取绑定本包、项目和视图的 URL。宿主只分发，业务 handler 处理请求与响应；普通业务参数不能切换包或项目。JSON 后台入口仍可使用共用 Server API 合同，详见 [扩展合同](extension-contract.md)。

## 配置接入

App 使用与插件相同的 `configSchema`、`uiHints`、可选 `configPanel`、`runtimeEntries`、`projectServices` 和 `serverApis`。宿主扩展配置与 App 内部设置有不同的职责和存储位置：

| 类别 | 编辑入口 | 存储与校验 |
| --- | --- | --- |
| 宿主扩展配置 | 扩展管理页的通用表单或包声明的 `configPanel` | `apps.entries.<id>.config`，由共享配置合同校验、合并 |
| App 内部设置和业务数据 | App 自己的 UI 或工具 | 包声明的私有数据层，由 App 自己定义结构、默认值、校验和读写 |

宿主配置管理安装、启停、接入和运行默认参数，例如服务地址、凭据引用、调度服务检查间隔、并发上限。启用状态为 `apps.entries.<id>.enabled`；项目安装仅有项目配置。读取有效配置使用共享 Host SDK，不能另行合并 settings 文件。`configSchema` 定义这些配置的结构、默认值和校验规则，`uiHints` 控制表单展示。设置面板合同独立于主工作区 MCP Apps UI。

App 内部设置管理用户在业务界面维护的状态，例如具体计划的执行周期、提示词、执行条件。它们属于 App 数据，不能为了复用宿主表单校验而放进宿主配置，再隐藏重复的编辑入口。App 自己通过既有 MCP 工具或业务 API 读写，UI 和 Agent 使用同一业务实现，无需新增宿主设置 API。保存内部设置不得顺带写回未编辑的宿主配置。

```json
{
  "uiHints": {
    "endpoint": {"label": "服务地址"},
    "timeoutMs": {"label": "超时（毫秒）", "advanced": true}
  }
}
```

同一配置只维护一份：如果 App UI 确实提供接入配置入口，仍应调用共享配置合同，而不是在私有数据里复制宿主配置。业务设置则只由本包管理，扩展页不重复展示。

内部设置的数据层由 `dataScopes` 和包的业务设计决定，不自动继承宿主配置的全局、项目合并方式。全局安装的 App 可以声明项目和全局数据，但项目业务设置不因此变成所有项目共享。文件名和业务 schema 由 App 自行选择，宿主只提供通用数据目录、执行边界和生命周期。例如任务 App 只声明项目数据层，其内部设置存放在当前项目的 `.pi/data/app.pinory-tasks/settings.json`；这不是其它 App 必须采用的文件格式。

## 服务与发布

私有数据由宿主分配到 `.pi/data/app.<id>`，未声明时默认项目层；原生入口使用 `pinory.data`，受管进程使用同一目录上下文，不需要自己拼接路径。数据层上限、默认值、只读系统层与隔离规则见 [数据作用域](plugin-data-scopes.md)。业务文件可以位于声明的一般工作目录范围内。App 停用或移除应停止拥有的服务、子进程、监听器及连接；完成 stop 回调代表活动工作已回收，不能删除其它扩展或共享目录的数据。

推荐从独立笔记示例复制源码到自己的开发目录，安装依赖并运行该包的 UI 构建。安装目录必须包含清单指向的成品 HTML、脚本、样式、Node 入口和所需运行依赖；宿主不会替项目或全局 App 编译 UI。直接复制整包时，包内相对路径不变，无需使用 Pinory 打包器。

在 Pinory 源码开发环境中，也可用通用打包器生成独立成品；以下 `source` 可以在任何位置，不要求位于 `resources/apps`：

```powershell
.\runtime\node\node.exe scripts/package-app.mjs C:/work/my-notes C:/work/my-notes-package --with-dependencies
```

打包器收集清单声明的 HTML 资产目录、Skill、原生运行入口、项目服务、业务 API 和包内 MCP handler，打包相对源码依赖。外部 npm 运行依赖必须声明在本包 `package.json`；`--with-dependencies` 携带这些依赖。动态读取的模板、Python 程序、原生库等非 JS 运行资产用清单 `files` 声明包内相对文件或目录，或由等价发布流程显式携带，并使用 `packageDir` 定位。`files` 拒绝包外路径；它不自动发现代码中的字符串路径。

## 安装后的验证

开发完成必须验证真实安装成品，不能只验证源码目录的构建：

1. 把包移到项目或全局的合法 `apps/<id>` 目录；同时让开发源码目录不可用，避免父目录依赖掩盖问题。
2. 在扩展管理的应用分类启用包，刷新 MCP 工具清单。确认新版握手成功；如包声明工具能力，检查 `tools/list` 返回真实名称和 schema，未声明时工具清单为空是正常结果。`Cannot find module` 表示代码或依赖缺失，应修包或发布流程，不能在 Core 补包专用路径。
3. 从应用栏打开视图，确认 `resources/read` 返回 HTML，脚本、样式正常加载，界面能完成一次安全的只读工具调用。仅显示“已加载”或工具清单存在不能证明 UI 已可用。
4. 验证 Agent 与界面调用同一业务实现；如支持 Agent 回报，切换、新建会话后结果仍回到原会话。写入验证使用测试数据，涉及真实交易时另行确认。
5. 验证停用、卸载和数据保留，以及包声明的安装层、数据层和隔离限制。卸载不应破坏 Core 或其他扩展。

`Version negotiation probe failed` 是连接初始化失败的阶段标签，不一定是协议版本错误；后面的模块、权限或网络错误才是排查依据。正式文档说明公共合同；开发验证产物默认在临时目录中生成并在验证结束时删除，需要留存时明确指定输出位置。

扩展 MCP 初始化或工具清单刷新失败时，宿主报告具体服务与错误，该服务的工具暂不注册；其它扩展和普通聊天继续可用。不会伪造成功或改用低层同 ID 包。修复安装包后可刷新清单，后续会话加载也会重试未取得清单的服务。

## 开发、重载与诊断

Pinory 的主窗口始终以对话和应用使用为主，不提供常驻开发面板。应用菜单提供“刷新界面”“重载应用”和“查看详情”；版本、请求耗时和连接标识只在详情中显示。错误先用简明状态提示，不把堆栈或开发日志铺在工作区。

刷新界面只重新建立当前视图，不停止项目后台服务。重载应用使用插件和 App 共用的整包重载流程：检查未保存修改和正在执行的请求，停止旧连接与包实例，清空其完整模块依赖图，更新工具清单和后台服务。菜单随后为当前视图建立新连接；其他已打开的视图保留原页面，明确提示连接失效，保存或处理草稿后再手动刷新。Agent 的重载动作不自动打开或刷新界面。全局或内置包的重载可能影响使用该包的其他项目。关闭视图不停止计划任务或项目服务。

当前视图主动刷新或重载时显示进行中状态，关闭旧连接属于正常替换过程；替换失败才显示操作失败。事件通道连接期间或 MCP 请求执行期间，视图不会因空闲超时而失效。最后一个事件通道断开、请求完成后保留 90 秒重连窗口；超期清理仍保留前端页面供用户处理草稿。停用、卸载或包绑定改变会立即使连接失效，不受重连窗口影响。重连只恢复读取和通知，不重放写操作。

App 应通过 MCP Apps `ui/update-model-context` 的 `structuredContent.dirty` 报告未保存修改。宿主不会在失效、更新或重载时默默关闭含草稿的界面，也不会自动重放进行中的调用。未保存时，刷新需要用户明确选择放弃；整包重载还要求其他视图没有未保存修改、包没有正在执行的请求。开发者修改源码后执行重载即可，不需要用 Proxy、随机查询参数或自行管理宿主模块缓存。

包内 MCP、JSON、HTTP handler 和项目服务在相同项目、安装包路径、扩展类型及执行约束内，共用一个可销毁的 Worker 与模块依赖图；插件和 App 使用同一机制。执行位置、工作目录、目录范围、网络策略或数据作用域不同，可以使用不同 Worker。不能依赖跨项目、跨执行边界的模块全局变量共享业务状态，应把需要持久保存或跨边界共享的数据写入自己的存储。

可信本机模式使用宿主 Node 进程中的 Worker 线程，独立加载模块并保留缓存，不为每个请求另启动一个 Node 进程；它用于模块生命周期管理，不是安全沙箱。严格隔离模式下模块图运行在受管 Runner 内，Runner 不可用就失败关闭。严格项目不会把第三方 `runtimeEntries` 直接加入宿主 Pi 进程；需要原生 Pi 扩展能力的包应改为声明 MCP、JSON 或 HTTP 入口，或在可信本机模式运行。宿主 SDK 调用保留每次请求的项目、会话、调用链和取消信号。业务事务、备份、幂等和审计仍由扩展实现。

宿主按需加载执行能力：网络 MCP Worker 不加载 App 发现和业务容器，纯项目服务不预先监听 HTTP 端口，首次业务请求才创建内部监听；重开页面和 MCP 空闲断开不清除包的模块缓存。扩展不需要为这些优化增加清单开关或创建自己的宿主 Worker。`runtimeEntries` 继续使用 Pi 原生加载流程，外部 stdio MCP 则运行自己声明的命令，两者不等同于包内 handler 的 Worker。

包入口的顶层代码仍会在首次使用时执行。顶层只保留轻量声明；把索引构建、浏览器启动、数据库扫描及较重的可选 SDK 移到真正需要的函数，用动态导入和共享 Promise 复用初始化。初始化失败应清除可重试的 Promise，避免把失败永久缓存；有副作用的操作不得自动重放。项目服务 `start` 完成必要初始化即可返回，持续工作应异步执行，并在 `stop` 中取消和等待自己创建的工作。HTTP 和 MCP 入口复用业务层，避免一方导入另一方协议 SDK。宿主发布构建会保留 Worker 的按需加载边界；自定义 Pinory 发布流程必须携带完整 `build/server/`（包含同级 Worker 分块），不能只复制 `security-worker.js`。扩展自己的发布规则仍按[独立包与依赖](#独立包与依赖)执行。

诊断只保留有界的操作记录：请求编号、阶段、结果类别、耗时、安装包修订、包版本和实例。不会记录工具参数、消息正文、返回内容、凭据或任意错误堆栈。用户详情和 Agent 的 `app_ui(action="diagnostics", instanceId=...)` 读取同一组记录。Agent 可用 `app_ui(action="reload", instanceId=...)` 重载空闲且无草稿的包；有草稿或运行中操作时返回明确拒绝，不能强制丢弃。

修订标识依据包内文件的名称、大小和修改时间生成，排除 `node_modules`、`.git`、`.pi`，用于提示资源变化，不是文件内容校验或供应链完整性证明。界面修订标识打开连接时的包状态，运行实例修订标识该 Worker 创建时的包状态；修改源码后刷新界面不会替代重载后端。

可选客户端辅助库的工具调用与上下文、消息、关闭操作支持 `timeout`、`maxTotalTimeout`、`signal` 和 `onstate`（pending/succeeded/failed/cancelled）。默认总等待上限 120 秒，包括连接就绪时间；`timeout` 是执行阶段的请求超时，`maxTotalTimeout` 是总等待上限，省略时等于 `timeout`。工具调用还支持 `onprogress`，仅在服务实际报告进度时触发。长操作需明确设置时间上限，并遵循后端清单的请求时限。错误类型为 `TIMEOUT`、`CANCELLED`、`CLOSED` 或 `REMOTE_ERROR`。调用超时或取消只表示等待结束，不能证明写入没有发生，也不保证回滚。宿主和 SDK 不自动重试业务调用；界面应显示“结果尚未确认”，再通过只读查询核实状态。

主界面是无 `allow-same-origin`、无 `allow-modals` 的沙箱 iframe。App 应在自身界面实现确认框、Toast 和表单，避免 `alert/confirm/prompt`；不需要为这些普通 UI 组件新增宿主 API。iframe 隔离页面样式与 DOM，但不承诺独立的内存或 CPU 限额。

源码工作区提供通用验证入口：

```text
node tests/verification/verify-installed-app.mjs --url http://127.0.0.1:30142 --project <项目ID> --key <包ID:视图ID> --scenario <场景JSON>
```

它复用生产 AppHost 与真实 iframe，等待 MCP Apps 握手完成，再执行点击、输入和断言。支持 `click`、`fill`、`select`、`check`、`visible`、`hidden`、`text`、`value`、`count`；每个目标使用 `role` + `name`、`text` 或 `css` 三者之一，必要时指定从零开始的 `index`。例如笔记 App 的测试场景：

```json
{
  "viewport": {"width": 390, "height": 844},
  "steps": [
    {"action": "fill", "target": {"role": "textbox", "name": "笔记内容"}, "value": "验证用笔记"},
    {"action": "click", "target": {"role": "button", "name": "保存"}},
    {"action": "visible", "target": {"text": "已保存"}}
  ]
}
```

选择器应匹配被测 App 的真实界面。需认证时在环境变量 `PINORY_VERIFY_COOKIE` 或 `PINORY_VERIFY_BEARER` 提供登录凭据；可选 `--session` 指定测试会话。报告记录步骤、页面错误类型、失败请求的状态与路径、元数据诊断和截图，不记录请求正文。默认输出到用户数据根目录的 `runtime-home/Temp/pinory-verification-<随机值>`，进程结束时删除；需要保存报告和截图时，显式传入 `--output <保存目录>`。截图仍可能包含界面内容，应只对独立测试数据运行；涉及 Agent 的点击可能实际启动模型。无场景时只验证挂载，不能当作业务功能通过。业务验证至少覆盖一次创建与删除的确认流程，不需要在正式窗口添加测试工具栏。

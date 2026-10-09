# App 开发与接入

App 包含插件的扩展能力，增加主工作区界面和界面交互。App 与插件共用发现、配置、Skill、原生 Pi hooks、项目服务、目录和执行策略；身份、安装目录和设置命名空间独立。总边界见 [扩展合同](extension-contract.md)。

[完整笔记示例](examples/notes-app/README.md) 可独立构建和安装，展示官方 SDK 接入、配置、资源订阅、UI 工具、Agent 请求和版本冲突；不会自动加载为内置 App。

## 安装和清单

| 安装层 | 包目录 | 设置 |
| --- | --- | --- |
| 系统 | `resources/apps/<id>` | 全局和项目覆盖 |
| 全局 | `userdata/.pi/apps/<id>` | 全局和项目覆盖 |
| 项目 | `<project>/.pi/apps/<id>` | 仅当前项目 |

项目包覆盖同 ID 的全局包，全局包覆盖系统包。高层包损坏时报告错误，不回退到低层包。私有数据根、安装层级和一般工作目录是独立维度，见 [数据作用域](plugin-data-scopes.md) 与 [目录权限](directory-access.md)。

```json
{
  "id": "my-notes",
  "name": "笔记",
  "version": "1.0.0",
  "directoryAccess": "project",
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
    "server": "main", "resourceUri": "ui://my-notes/main.html"
  }],
  "configSchema": {"type": "object", "properties": {
    "compact": {"type": "boolean", "default": false}
  }, "additionalProperties": false},
  "uiHints": {"compact": {"label": "紧凑显示"}}
}
```

`entry` 是包内 HTML 的资产定位路径；界面内容通过 `server` 对应服务的标准 `resources/read` 获取，MIME 为 `text/html;profile=mcp-app`。`resourceUri` 必须是 `ui://` URI。工具用标准 `_meta.ui.resourceUri` 关联界面，`_meta.ui.visibility` 区分 `app` 与 `model` 可见性。

`instanceScope` 为 `project` 或 `global`，说明视图业务归属。全局业务实例要求包的安装层和数据声明支持全局；界面连接始终绑定打开时的项目，跨项目共享业务数据由 App 自己明确实现。视图的目录及数据声明可以收窄包声明，不能扩大。

`adapterVersion`、`storageVersion`、`stateSchema`、`initialState`、`actions` 和旧 `capabilities` 字段已移除，出现时拒绝清单。宿主不要求业务采用统一 JSON 状态快照。业务数据、草稿存储、事务和版本冲突由 App 所有。

## MCP 接入版本

App 的 MCP 接入只接受核心协议 `2026-07-28`，传输为 stdio 或 Streamable HTTP。版本必须明确声明；旧 SSE、旧版本和协商降级均拒绝。清单与实际连接分别校验，声明新版不能让旧服务器通过。插件保留已有协议适配。MCP Apps 的 UI 协议是独立协议，由官方 SDK 协商，不按核心协议日期比较新旧。

包内服务使用上述 `entry`、`handler`；宿主把标准 Web `Request` 交给导出的 handler，并接收 Web `Response`。第二个参数包含 `projectDir`、`packageDir`、`extensionId`、`extensionKind` 和共享 `pinory` Host SDK；使用 `packageDir` 定位资产可避免打包后入口目录变化。它适用于 App 与插件，不依赖固定业务包名。外部服务使用 `url`；stdio 使用 `command`、`args`、`cwd`。包内 serving 与 URL/command 互斥。

```ts
import { join } from "node:path";
import { z } from "zod/v4";
import { createAppServer, appResult } from "../../../app-runtime/server.ts";
// 开发时使用共享 SDK；独立发布时打包进去。
const servers = new Map();
export async function handleMcp(request, context) {
  const project = context.projectDir;
  let service = servers.get(project);
  if (!service) {
    // readNotes/saveNotes 是本包业务层，实现数据目录、持久化与冲突检查。
    const resourceUri = "ui://my-notes/main.html";
    service = createAppServer({
      name: "my-notes", resourceUri,
      htmlPath: join(import.meta.dirname, "../ui/dist/index.html"),
      stateUri: "notes://project/state", readState: () => readNotes(project),
      configure(server, changed) {
        server.registerTool("notes.read", {
          inputSchema: z.object({}), _meta: {ui: {resourceUri}},
          annotations: {readOnlyHint: true}
        }, async () => appResult(await readNotes(project)));
        server.registerTool("notes.save", {
          inputSchema: z.object({text: z.string(), expectedRevision: z.number()}),
          _meta: {ui: {resourceUri}}
        }, async input => {
          const value = await saveNotes(project, input);
          changed(); return appResult(value);
        });
      }
    });
    servers.set(project, service);
  }
  return service.fetch(request);
}
```

共享 helper 使用官方 `createMcpHandler`、`legacy: "reject"` 和每请求 Server 工厂。业务状态存放在业务层。视图初始工具输入发送一次，持续数据变化使用资源订阅。自写服务器也必须遵守这些标准边界，无需使用 helper。

包内 Node handler 属于可信扩展代码，可以直接使用 `fs`、网络和子进程。使用宿主托管的能力时，由对应能力入口检查策略。强制隔离配置下，宿主在导入包内 handler 前拒绝运行；需要这种隔离的包应使用受管 stdio 服务。传输认证不等于逐次审批内部系统调用。

## MCP Apps 界面

使用官方 `@modelcontextprotocol/ext-apps` 的 `App`。Pinory 的可选薄封装是 `resources/app-runtime/client.ts`，用于读取宿主上下文及通用宿主补充约定；它不实现第二套 UI 协议。

MCP 工具参数、结果和 UI 上下文使用 JSON 数据。薄封装在发送时生成 JSON 快照，支持 Vue 等框架的响应式表单；函数、循环引用和其它非 JSON 值不得作为消息数据传递。

```ts
import { createAppClient } from "../../../app-runtime/client.ts";
const client = createAppClient({
  name: "my-notes",
  init(context, theme) { renderProject(context.project, theme); void refresh(); },
  changed(context, theme) { renderTheme(theme); },
  resourcesChanged() { void refresh(); },
  workChanged(work) { renderAgentProgress(work); }
});
client.setTools([{
  name: "read_view_context", description: "Read selection and unsaved draft",
  inputSchema: {type: "object"}, execute: () => ({selection, draft, dirty})
}]);
async function refresh() {
  const data = await client.call("notes.read");
  renderDataWithoutReplacingDirtyDraft(data);
}
// 点击普通按钮直接调用工具，不启动模型。
// client.call("notes.save", {text, expectedRevision});
// client.updateContext({selection, draft, dirty}); // 不启动 Agent
// client.ask("分析当前选择"); // 创建完整 Agent 工作
// client.compose("@notes.md"); // 只填写会话输入框
window.addEventListener("pagehide", () => client.dispose());
```

UI 运行在不允许同源访问的 iframe 内。SDK 与脚本、样式随包发布，界面不能读取宿主 DOM、认证信息或存储。Pinory 的连接凭据留在宿主。UI 工具在连接时通过标准 `tools/list` 发现、通过 `tools/call` 执行；应在真实界面应用操作后返回回执，目标不存在或草稿阻止操作时报告失败。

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

私有数据根为 `.pi/data/app.<id>`，按安装与声明解析项目/全局/系统数据层。业务文件可以位于声明的一般工作目录范围内。App 停用或移除应停止拥有的服务、子进程、监听器及连接；完成 stop 回调代表活动工作已回收，不能删除其它扩展或共享目录的数据。

构建 UI 后运行：

```powershell
.\runtime\node\node.exe scripts/package-app.mjs resources/apps/my-notes reports/my-notes-package --with-dependencies
```

打包器收集 UI、Skill、原生运行入口、项目服务、业务 API 和包内 MCP handler，打包共享源码依赖。外部 npm 运行依赖必须声明在本包 `package.json`。成品可放入任一合法安装目录，不依赖源码仓库或 Core 业务代码。正式文档说明公共合同；开发验证记录留在 `reports`。

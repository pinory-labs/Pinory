# 跨语言业务后端与 Host API v1

此合同由 App 和插件共用。语言名称不决定接入资格或权限；任何能在目标平台运行并提供 HTTP 接口的程序都可接入。Node 可继续使用 `entry + handler` 的 Worker 模块方式，也可使用本页的独立进程方式。

三条通道分别负责三种工作：

| 通道 | 用途 | 是否需要 MCP |
| --- | --- | --- |
| 界面 → 宿主业务 HTTP 路由 → 后端 | 数据读写、上传下载、业务增量响应 | 不需要 |
| Agent → 标准 MCP → 显式业务工具 | Agent 调用业务功能 | 需要，按需连接 |
| 后端 → Host API → 宿主能力 | Agent、模型、活动、用户输入等 | 不需要应用自己连接 MCP |

普通业务操作不隐式调用模型。打开静态界面、发现 MCP 工具也不启动业务进程。按请求运行的业务后端在第一次业务请求时启动；同项目、同安装包和相同有效执行约束下，HTTP 与 MCP 工具复用业务实例。权限边界不同的请求不会借用更宽权限的进程。所有 HTTP 后端也可通过 `projectServices.api` 声明由宿主发起的后台登记、执行与启停，不等待界面或 MCP，详见[后台工作](extension-background.md#其它语言与第三方扩展)。

## 一套能力，两种执行方式

Node 的 `entry/handler` 与通用 `process` 是同一扩展架构的两种执行适配方式，不是两套产品接口。已有 Node App 或插件可以保留模块入口，无需为支持其它语言重写；Node 也可选择独立进程。新包按依赖、部署和执行需求选择，不按语言分配不同的权限或业务能力。

保留 Worker 是为了复用正在运行的 Node、模块缓存和请求调度，避免仅为已有 Node handler 再启动业务进程。这是执行成本上的选择，不能据此承诺所有 Node App 都比其它语言快。Worker 有独立的 JavaScript 执行环境和模块图；可信本机 Worker 不是安全沙箱。独立进程同样会复用实例，不为每次请求重新启动运行环境。

两种方式共用以下规则：

- 身份、启用状态、配置和私有数据由同一扩展发现与绑定流程提供。
- 业务请求使用同一模块运行层、实例复用边界、Runner 授权、请求上下文及停用/重载清理规则。具体启动和空闲回收方式按执行适配器实现，不要求存活时长相同。
- 宿主能力由 `PinoryHostApi` 及宿主已有实现定义。Worker API 负责转发；HTTP Host API 调用这份已绑定的 API，只转换 JSON、信号、回调、事件和命令句柄，不另写模型选择、Agent 调度、权限、配置或数据业务逻辑。
- UI 使用业务 HTTP，Agent 使用显式 MCP 工具；这条分工不因后端执行方式变化。

Host API v1 是已发布的跨语言能力集合，不代表包含所有 Node 辅助接口。本页方法表是当前 HTTP 能力范围。计划登记、账号绑定和数据锁可通过 HTTP 使用；项目服务通过 `projectServices.api` 接收宿主回调。通道注册、扩展安装和嵌套 MCP 连接没有对应的公共 HTTP 合同，不能假定可远程调用。Node 本地路径/文件辅助函数可由其它语言标准库替代。新增通用能力应扩展同一合同，用标识和事件表达跨进程状态。

维护规则：新增或修改通用能力，先修改共享类型与宿主实现，再检查 Worker 转发、HTTP 映射、OpenAPI、示例和两种执行方式的回归测试。公共能力应同步更新两种接入方式；仅用于本地模块的辅助函数须明确说明范围。不得为某一种语言复制权限、模型、会话或配置系统。`extension-host-http.test.ts` 对已发布方法验证相同的绑定 API、调用上下文、结果与事件；后端生命周期和 Runner 边界继续由共用运行层测试覆盖。

## 清单

```json
{
  "serverApis": {
    "business": {
      "transport": "http",
      "process": {
        "command": "python",
        "args": ["./backend.py"],
        "environment": { "language": "python", "version": "3.12" },
        "readyTimeoutMs": 30000
      }
    }
  }
}
```

`process` 与 `entry/handler` 互斥。当前进程接口只接受 HTTP 传输。`command`、`args`、`env`、`environment`、`readyTimeoutMs` 是允许的字段。就绪期限默认 30 秒，可设置 100–300000 毫秒；它不包括下载环境的准备阶段。

预编译程序省略 `environment`，例如 `command: "./bin/backend-{platform}-{arch}{exe}"`；宿主替换命令中的 `platform`、`arch` 和 `exe`（Windows 为 `.exe`，其它系统为空）。发布方须提供目标系统和架构的程序，不能把 Windows 文件当作 Linux 文件使用。运行成品不安装编译器。Python、Java、.NET 等解释型或运行时驱动程序可声明需要的环境；详见[环境管理](runtime-environments.md)。

默认工作目录为安装包，包内资产用 `PINORY_PACKAGE_DIR` 定位；可写数据从 `PINORY_DATA_DIRS` JSON 映射中读取，不能向包目录写业务数据。Node 声明私有依赖时，运行的是准备后的私有包副本。数据层和授权仍遵循[数据作用域](plugin-data-scopes.md)与[安全规则](security.md)，不增加应用自设的目录权限。

隔离 Node Worker 使用同一目标平台的准备包和依赖，依赖挂在该包自身的 `node_modules`，不会回退加载宿主包内的依赖。宿主选择的准备包挂载同时确定来源和读写模式，项目默认挂载不能覆盖它。源码更新复用未变的锁定依赖，只生成新的源码副本；命令原位执行与 Worker 重定位使用各自的源码视图，保持包内 `file:` 依赖的正常解析。

## 进程就绪与退出

程序在当前执行环境的 `127.0.0.1` 上监听临时端口，再向 stdout 输出一行 UTF-8 JSON 记录并刷新输出：

```text
PINORY_READY {"port":43123}
```

注入的 `PINORY_PORT` 为 `0`，表示由系统分配空闲端口；输出实际端口。宿主不接受程序自报外部 URL。日志可输出到 stdout/stderr，但不得包含凭据；宿主持续排空并限制保留量。

宿主管理并发启动、停止和故障后的下一次启动。已派发的写请求失败时不会自动重放，因为程序可能已完成写入。应用应以事务、版本号或幂等键判断结果。进程退出不清空自己的数据。停用、卸载、重载和宿主关闭会清理实例；进程适配器还有五分钟空闲回收兜底，共用模块层可以按下面的规则更早释放。单纯订阅事件不永久保活。

## 生命周期与资源所有权

这些规则同时适用于 App 和插件，不以语言或包 ID 区分：

| 情况 | 宿主行为 |
| --- | --- |
| 同项目、同包还有界面打开 | 复用对应模块；打开界面本身不启动 Worker、业务进程或 MCP |
| 最后一个界面关闭 | 已就绪的 App MCP 连接及其 Worker 最多保留 5 分钟，窗口内重开复用握手与依赖；其它空闲 App 模块也按 5 分钟窗口回收。业务进程由同一空闲策略检查，不能永久占用资源 |
| 界面关闭，但还有请求或后台工作 | 等待实际工作结束；后台服务需要明确登记，不能用模块全局变量或私有定时器代替 |
| 仅有工具调用或插件面板请求，没有 App 界面 | 空闲模块最多缓存一分钟，最多保留八个闲置模块；不保留无界模块缓存 |
| 停用、卸载、整包重载或宿主退出 | 通过统一生命周期停止服务、连接和进程树，随后销毁 Worker |

同包的多个页面、多个项目和不同有效执行约束有各自的使用关系。关闭一个页面不能杀掉其它页面或项目正在使用的实例。旧实例尚在清理时，新请求等待清理完成；不会自动重放业务写入。进程的后台上下文本身不代表正在工作：关闭最后一个界面时，还会检查是否有业务请求、Host 调用或命令正在执行。忙时保留并再次检查，空闲时释放。

扩展启动子进程应使用 `pinory.security.startCommand/runCommand`，多语言后端使用 Host API 的 `command.start/run`。这些入口由 Runner 管理进程树，扩展即使忘记清理句柄，宿主退出清理也会收回；正常结束的命令会释放宿主登记。MCP 连接、订阅也归创建它们的 Worker 所有。启动中途被取消或停用时，后到的资源会立即关闭，不能重新登记到已经关闭的实例。

MCP 协议断连不代表进程、租约已经释放。受管 stdio 连接的关闭会等待启动中的进程返回并清理它，即使进程已异常退出也必须完成资源回收；清理失败保留句柄供再次关闭重试。异常退出诊断保留退出码、信号和执行后端，不能仅显示笼统的 `Worker disconnected`。

可信本机 Node Worker 额外记录普通 `node:child_process` 创建的直接子进程，在 Worker 正常或异常退出后清理其进程树。这是兜底，不是安全隔离，也不代替 Runner：原生库、扩展自行脱离所有权的守护程序和外部服务端任务不能依靠这种记录保证收回。需要完整进程边界时使用受管进程后端及平台 Job/cgroup/容器，不能自行后台化脱离 Runner。

模块缓存可以被回收，不能把唯一业务数据只放在模块变量里。数据库和文件句柄、监听、定时器和应用自己建立的网络连接应在服务 stop 中停止并等待完成；Worker 销毁会回收它自身的执行环境和连接。插件连接到用户已经在运行的数据库、浏览器或其它共享服务时，只释放自己的连接、会话和订阅，不关闭不属于它的整个服务。停止本地进程也不等于撤销已提交到外部服务器的任务，需要扩展通过服务端取消接口处理。

面板只读状态应只加载读取所需模块；任务执行器、模型推理、后台调度等能力在对应操作发生时再导入或启动。读取页面不能顺带执行任务或启动后台循环。内置任务 App 的状态读取遵循这条规则，修改后调度同步仍独立报告失败，不能把已保存的数据误报为未保存。

诊断中的 `active` 只计普通请求；应同时查看 `streaming`、`backgroundContexts`、`views`、`preparing` 与 `idleSince`。`active: 0` 不能作为实例已经完全退出的证据。

App MCP 的环境准备与业务请求分开计时：依赖准备、Worker 启动及握手总准备期限为 10 分钟，客户端断开仍立即取消本次等待；准备成功后才开始该次业务请求期限。业务读取和工具调用默认 120 秒，读取使用服务的 `requestTimeoutMs`，工具优先使用对应 `toolTimeouts`。SDK 调用与 HTTP 层使用同一期限，不再对读取额外施加 30 秒限制。扩展忽略取消并超过 5 秒协作清理期限时，宿主仍会终止它的 Worker，诊断记录 `EXTENSION_CANCELLATION_TIMEOUT`；不会为避免退出而留下失控进程，也不会自动重放业务写入。

项目容器的空闲回收与 App Worker 分层管理：没有任务或常驻服务租约后，30 分钟停止容器但保留容器和数据，下次原位启动。有效后台服务仍在工作时不强制回收。普通权限或共享目录变更替换受影响的内部进程视图，不改外层容器；镜像、引擎或固定资源池等容器规格变化才需要排空后替换。

运行时复用验收入口为 `node tests/run.mjs runtime-reuse.integration.test.ts`，实际容器检查须设置 `PINORY_TEST_SUPERVISOR_IMAGE`。可用 `PINORY_TEST_APP_PACKAGE` 指向待验收的已安装 App，测试会复制到临时项目，不修改原包；`PINORY_TEST_APP_CONFIG` 可提供该临时项目的配置副本。设置 `PINORY_TEST_APP_READ_TOOL` 后，仅允许调用工具清单明确声明 `readOnlyHint: true` 的指定工具。验收覆盖两种运行模式、状态读取、关闭重开与 Worker 身份复用，结束后清理测试自己的项目、容器和数据卷，不记录业务结果或配置内容。

进程位于授权的 Runner 内；业务 loopback 与 Host API loopback 均在该执行环境中。宿主通过既有流式通道转发，不要求访问容器的内部端口。Runner 或其必需网络/执行能力不可用时失败，不回退到更宽的宿主执行环境。

## 界面 HTTP

使用 MCP Apps 官方桥接获得宿主上下文；这一步不连接业务 MCP 服务。`context.pinory.httpBaseUrl` 是本视图绑定的业务基址，例如：

```js
const response = await fetch(context.pinory.httpBaseUrl + "business/calculate", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ quantity: 2, unitPriceCents: 150 })
});
if (!response.ok) throw new Error(`HTTP ${response.status}`);
const result = await response.json();
```

后端收到 `/calculate`；API 根请求收到 `/`，查询参数保留。业务响应直接透传，不强制包在 `{result}` 内。支持请求体、二进制和流式响应，按流读取会尽早得到首批数据。HTTP 服务器必须支持正常的 HTTP/1.1 请求体分帧（包括 chunked）；不要假定每次都有 `Content-Length`。

已有 Node `entry/handler` 根接口保持原 URL 语义；明确使用后缀路径时，handler 与进程后端一样收到后缀路径。已有 `client.request()` 仍用于它原有的 `{result}` / NDJSON 合同；对原始 HTTP 响应使用 `fetch`。

经过正常宿主登录认证的插件面板也可以使用 `/api/extensions/http/{app|plugin}/{projectId}/{extensionId}/{apiId}/{path}`。项目和扩展身份由已注册项目及启用清单解析，不能用业务请求参数切换授权身份。App 视图优先使用自己的 `httpBaseUrl`，保留视图的数据范围和生命周期约束。

浏览器不得访问 `localhost` 或硬编码内部端口。宿主的登录 Cookie、Authorization 与连接级请求头不传给业务后端。Host 凭据也不进入前端。

后端返回指向自身的 `Location`（包括 `/path` 或自身 loopback 绝对地址）时，宿主转换为当前 API 内的相对路径，保留查询参数与片段；浏览器不会被导向内部端口。指向其它源的跳转仍遵循浏览器和应用 CSP 规则。

### 业务 WebSocket

HTTP 进程后端可以在同一个端口接收 WebSocket Upgrade；前端仍用当前视图的业务地址：

```js
const url = new URL(context.pinory.httpBaseUrl + "business/events");
url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(url, "my-app-v1");
```

Node 模块在对应 `serverApis` 中声明 `websocket:"upgradeBusiness"`，该导出接收 `{signal,context:{request,socket,head,url,pinory}}`；例如调用包内 `WebSocketServer.handleUpgrade(request,socket,head,...)`，协议和消息处理归包负责。进程后端直接实现自己的 Upgrade，不填写 Node 导出。普通 HTTP handler 保持原样。

```js
import { WebSocketServer } from "ws";
const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
export function upgradeBusiness({ context: { request, socket, head } }) {
  sockets.handleUpgrade(request, socket, head, client => {
    client.on("error", () => client.terminate());
    client.on("message", (data, isBinary) => client.send(data, { binary: isBinary }));
  });
}
```

宿主沿用当前页面身份、启用状态、数据范围和执行环境，在 Runner 内连接已声明后端，不接受任意目标 URL。App 的不透明 iframe 使用有效的页面地址；普通扩展面板路由必须通过宿主登录和同源检查。浏览器 Cookie、Authorization 以及伪造的 `X-Pinory-Context` 不会交给业务端；进程后端收到的是宿主重新签发的上下文。

通道转发文本、二进制、子协议和控制帧，按有界数据块传输并执行背压，不缓存完整消息；消息大小与业务协议校验由后端负责。连接存活期间保留执行资源；页面失效、停用、重载、取消或进程退出会断开并释放。连接不保活 MCP，也不因打开静态页面而提前建立。后端或网络失效后由前端重建连接并重新同步状态，不自动重放写入消息。反向代理需转发 WebSocket Upgrade；业务地址使用当前公开地址，不暴露内部端口。

## Host API

机器描述见 [Host API v1 OpenAPI](schemas/host-api-v1.openapi.json)。

环境变量：

| 变量 | 含义 |
| --- | --- |
| `PINORY_HOST_URL` | 当前执行环境内的 Host API 地址 |
| `PINORY_HOST_TOKEN` | 当前实例专用 Bearer 凭据，退出后作废 |
| `PINORY_PACKAGE_DIR` | 安装包资产路径 |
| `PINORY_DATA_DIRS` | 已分配数据层的 JSON 对象 |

`PINORY_DATA_DIRS` 与模块接口 `pinory.data` 字段相同，默认目录读 `default`，也可按需读 `project`、`global`、`system`、`globalDefaults`、`systemDefaults`。未分配或未挂载的层不会出现。示例 Python 后端用 `json.loads(os.environ["PINORY_DATA_DIRS"])["default"]` 取默认写入目录。

请求带 `Authorization: Bearer <PINORY_HOST_TOKEN>`。业务请求中宿主注入 `X-Pinory-Context`，后端在与本次业务相关的 Host 调用中原样传递该头，继承会话、调用链及取消状态。这个标识随业务请求结束失效，不得长期保存。没有该头的 Host 调用使用实例后台上下文，不继承启动它的聊天会话。身份由宿主绑定，不接受请求体中的 `projectDir`、`extensionId`、`extensionKind`、`principal`、`chain`、`callId`。

- `GET /v1/context` 返回 `{version:1, extensionId, extensionKind, projectDir, data}`。
- `POST /v1/call/{method}` 接受 JSON 参数对象；普通响应为 `{result:...}`，空结果为 `null`；失败返回非 2xx 和 `{error:{message}}`。
- 设置 `Accept: text/event-stream` 后，长调用通过 SSE 返回 `text`、`result`、`error` 事件。`ai.generate` 的 `text` 数据为 `{text}`，表示真实增量；最后的 `result` 与普通响应的 result 相同。断开进行中的请求会传播取消。
- `GET /v1/events` 订阅 `agent.update`、`activity.cancel`、`command.output`、`command.end`。事件 ID 支持 `Last-Event-ID`，只保留有界近期事件；收到 `reset` 后重新读取活动和 Agent 工作状态。重连事件流不能重发业务写入或模型请求。

方法参数与同名 Node Host API 共用现有能力及授权；HTTP 通过 ID/事件代替函数和进程对象：

| 方法 | 参数 / 行为 |
| --- | --- |
| `platform.capabilities` | `{}`，读取平台能力 |
| `config.read` | `{}`，读取本扩展配置状态 |
| `data.changed` | `{sharedFiles?:boolean}`，通知自身数据变化 |
| `files.request` | `{action,path?,paths?,destination?,name?,text?,contentBase64?,expectedVersion?}`；原件位置、版本读写及移动/删除，见 SDK `workspace-contract.ts` |
| `collaboration.start` | `{messageId,instruction,projects,grantId?}`；检查来源的 Agent 合作权限与共享原件范围，不维护 Agent 连接名单，不能自行授权 |
| `collaboration.read/cancel` | `{taskId,branchId?}`；读取或停止本来源任务，不调用模型 |
| `collaboration.dispatch` | `{taskId,assignments}`；稳定 key、依赖与续接，见 [Agent 合作](collaboration.md) |
| `activity.update` | `{item, cancellationId?}`；取消时推送 `activity.cancel` 的 `{id}` |
| `activity.list` | `{}`，列出本扩展活动 |
| `activity.read/cancel` | `{key}`；标记已读或取消本扩展活动，read 不表示读取活动正文 |
| `background.schedule/cancel` | 计划登记对象或 `{serviceId,planId}`；更新或取消本项目计划，见[后台工作](extension-background.md) |
| `background.bindAccount/unbindAccount` | `{namespace,accountId}`；绑定或解除本扩展账号的项目归属 |
| `locks.acquire/release` | `{key,wait?}` 获取锁，`{lease}` 释放；锁绑定项目与扩展，须在 finally 释放 |
| `agent.capture/release` | 来源选项或 `{originId}` |
| `agent.start` | `{text,sessionId?,createSession?,originId?,context?,session?,output?,tools?,background?}`；更新推送为 Agent 工作对象。scheduled 执行可传 `background:{stepId,state?}` 获得持久、去重的接受回执，再返回 `waitFor`；普通页面请求不能使用此选项 |
| `agent.read/cancel` | `{requestId}`；只允许操作自身工作 |
| `ai.capture` | `{sessionId,enabled}` |
| `ai.generate/fork` | 同 Node API 的 JSON 参数，信号与回调由宿主提供；使用 SSE 接收增量 |
| `browser.call` | `{name,args?,options?}` |
| `browser.panel/openDisplay/readDisplay/writeDisplay/closeDisplay` | 浏览器 App 专用的面板及画面流操作；须由所属浏览器 App 连接调用，画面 ID 和票据不能跨 App 或项目复用 |
| `interaction.request` | 用户输入表单参数，支持会话取消 |
| `secrets.unlock` | Provider 解锁参数，仍须拥有对应 Provider |
| `command.run` | Node `security.runCommand` 的 JSON 参数；经过统一授权与环境准备 |
| `command.start` | `{id,request}`；最多 32 个本实例命令，`id` 为 1–80 位字母数字、`_` 或 `-` |
| `command.write/stop` | `{id,data}`（base64，编码后最多 256 KiB）或 `{id}`；输出事件带 `{id,stream,data}`，结束事件带 `{id}` |

HTTP 单次 JSON 输入上限 4 MiB，事件与消费者缓冲有界。内部 Worker RPC、挂载、管理员接口和 Node 对象都不是公共合同。Host API v1 不提供 Node 专用的本地模块/文件工具函数；其它语言直接使用自己的标准库访问已授权文件，或者请求上述宿主能力。

### 文件路径与稳定引用

`files.request({ action: "inspect", paths: [...] })` 逐项返回路径的可读写状态。无权访问的项目配置等条目返回不可访问，不使同批的普通文件检查整体失败；实际读取、写入和执行仍分别检查权限，路径转换本身不授予访问权。

App、插件和 Skill 使用同一套文件引用规则，不按扩展种类或语言另设路径格式。项目内文件用相对项目根目录的路径；扩展自有数据用 `pinory-data://<kind>/<id>/<scope>/<relative-path>`；已登记的跨项目共享位置用 `pinory-share://<share-id>/<relative-path>`。这些字符串只标识位置，不携带权限。每次 `files.request` 都由宿主按当前项目、扩展身份、数据作用域和最新共享记录解析并授权；撤销共享后，旧共享引用随下一次请求失效。

`PINORY_PROJECT_DIR`、`PINORY_DATA_DIRS`、`PINORY_PACKAGE_DIR` 和 Node SDK 的 `files.nativePath()` 提供的是当前执行环境可用的路径，隔离时可能是 `/workspace` 或容器挂载路径，本机运行时则是宿主路径。它们只供当前进程调用标准文件 API，不能保存为扩展状态、跨任务参数或浏览器 URL。持久化位置时保存项目相对路径或上述 `pinory-*` 引用；Node `files.referencePath()` 是本机 SDK 的辅助方法，跨语言合同仍是 `files.request`，其它语言可直接通过 Host API v1 发送同样的引用。未共享的项目外文件没有稳定引用，应通过文件交接传内容，或先登记为共享位置。

`ExecutionPathMapper` 只把当前执行计划中的挂载路径转换为本机或隔离环境路径，不能授予文件访问。扩展不要自行把 `F:\...` 改写成 `/workspace/...`，也不要把容器路径拼进 `file://` 或 HTTP URL；需要调用业务 HTTP 时使用 `context.pinory.httpBaseUrl`，需要读写文件时使用稳定引用和宿主文件接口。

## 通用 MCP 适配器

```json
{
  "mcp": { "servers": { "main": {
    "transport": "streamable-http", "protocolVersion": "2026-07-28",
    "adapter": { "api": "business", "tools": [{
      "name": "calculate", "description": "计算总价，单位为分",
      "inputSchema": { "type": "object", "properties": {"quantity":{"type":"integer"},"unitPriceCents":{"type":"integer"}}, "required":["quantity","unitPriceCents"] },
      "path": "/calculate", "annotations": { "readOnlyHint": true }
    }] }
  } } }
}
```

适配器与 `entry/handler`、`command`、`url` 互斥。`api` 必须是本包声明的 HTTP API。每个工具明确声明名称、描述、JSON Schema 和 POST 路径，可带 `outputSchema`、`annotations`、`_meta`；不会自动暴露其它 HTTP 路由。结果中的 JSON 对象同时作为 `structuredContent`，原文作为 text content，非 2xx 标记为工具错误。工具结果上限 4 MiB。

适配器使用官方 MCP SDK 的真实协议与 Schema 校验，App 的 UI 资源按清单注册，保留 `_meta.ui.resourceUri` 关联。自定义 MCP 服务仍可直接接入；插件没有强制最新协议的额外限制，使用此适配器时它本身采用当前协议。Host API 的 `/v1` 与 MCP/UI 协议日期各自版本化。

## 游戏与展示目标

前端协议不随后端语言变化。重型 Web 游戏在浏览器内处理绘图、逐帧计算、音频和输入；可使用可用的 JS/WASM/Worker/WebGL/WebGPU，静态资源走 HTTP 缓存。不要逐帧调用 Host API 或 MCP。跨源隔离与 SharedArrayBuffer 不能假定可用，须按浏览器和 iframe 策略单独验证。

多人实时通信可使用上述业务 WebSocket；服务端负责身份之外的业务校验、消息上限与状态同步。浏览器断线后应重连并读取权威状态，不自动重发购买、提交等结果不明的写操作。

当前展示目标仍只有 Web。后端程序采用原生语言不等于宿主支持原生窗口。以后若增加本机原生窗口或远程游戏串流，需要独立的展示、输入、音频、GPU、会话生命周期合同；手机不能直接看到服务器的原生窗口。目前不接受虚假的 native 展示声明。

完整示例见 [HTTP 进程 App](examples/http-process-app/README.md)。


App 和插件的定时工作、持续监听、项目身份及资源回收统一遵循[后台工作](extension-background.md)。页面保活与 MCP 协作连接分别管理。

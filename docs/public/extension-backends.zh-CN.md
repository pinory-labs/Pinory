# 跨语言业务后端与 Host API v1

[English](extension-backends.md) · **简体中文**

多 Agent 共用 Node/Worker/HTTP 合同：`agent.list` 列出本项目成员，`agent.start` 可带 `agentId`，回执携带固定 `agentId`。省略时新业务会话使用项目默认 Agent；`app/key` 保持首次绑定；`current` 与 `originId` 继承原身份。后端按项目及实际约束共享，不为每位 Agent 启动常驻进程。合作使用 `agents:[{agentId}]` 和按 `agentId` 的分工，不再接收跨项目合作。见 [多 Agent](agents.zh-CN.md)。

此合同由 App 和插件共用。语言名称不决定接入资格或权限；任何能在目标平台运行并提供 HTTP 接口的程序都可接入。Node 可继续使用 `entry + handler` 的 Worker 模块方式，也可使用本页的独立进程方式。

三条通道分别负责三种工作：

| 通道 | 用途 | 是否需要 MCP |
| --- | --- | --- |
| 界面 → 宿主业务 HTTP 路由 → 后端 | 数据读写、上传下载、业务增量响应 | 不需要 |
| Agent → 标准 MCP → 显式业务工具 | Agent 调用业务功能 | 需要，按需连接 |
| 后端 → Host API → 宿主能力 | Agent、模型、活动、用户输入等 | 不需要应用自己连接 MCP |

普通业务操作不隐式调用模型。打开静态界面、发现 MCP 工具也不启动业务进程。按请求运行的业务后端在第一次业务请求时启动；同项目、同安装包和相同有效执行约束下，HTTP 与 MCP 工具复用业务实例。权限边界不同的请求不会借用更宽权限的进程。所有 HTTP 后端也可通过 `projectServices.api` 声明由宿主发起的后台登记、执行与启停，不等待界面或 MCP，详见[后台工作](extension-background.zh-CN.md#其它语言与第三方扩展)。

## 一套能力，两种执行方式

Node 的 `entry/handler` 与通用 `process` 是同一扩展架构的两种执行适配方式，不是两套产品接口。已有 Node App 或插件可以保留模块入口，无需为支持其它语言重写；Node 也可选择独立进程。新包按依赖、部署和执行需求选择，不按语言分配不同的权限或业务能力。

保留 Worker 是为了复用正在运行的 Node、模块缓存和请求调度，避免仅为已有 Node handler 再启动业务进程。这是执行成本上的选择，不能据此承诺所有 Node App 都比其它语言快。Worker 有独立的 JavaScript 执行环境和模块图；可信本机 Worker 不是安全沙箱。独立进程同样会复用实例，不为每次请求重新启动运行环境。

两种方式共用以下规则：

- 身份、启用状态、配置和私有数据由同一扩展发现与绑定流程提供。
- 业务请求使用同一模块运行层、实例复用边界、Runner 授权、请求上下文及停用/重载清理规则。App Worker 和独立业务进程共用五分钟闲置规则；执行中的请求、上传、响应流和 Host API 调用不算闲置，从工作完成后开始计时。外层 Worker 请求清理时，业务进程也检查自己的最后工作时间，不能因外层期限更早而提前结束刚完成工作的进程。模块缓存仍有容量上限，持续服务的显式租约按[后台工作](extension-background.zh-CN.md)保留。
- 宿主能力由 `PinoryHostApi` 及宿主已有实现定义。Worker API 负责转发；HTTP Host API 调用这份已绑定的 API，只转换 JSON、信号、回调、事件和命令句柄，不另写模型选择、Agent 调度、权限、配置或数据业务逻辑。
- UI 使用业务 HTTP，Agent 使用显式 MCP 工具；这条分工不因后端执行方式变化。

Host API v1 是已发布的跨语言能力集合，不代表包含所有 Node 辅助接口。本页方法表是当前 HTTP 能力范围。计划登记、账号绑定和数据锁可通过 HTTP 使用；项目服务通过 `projectServices.api` 接收宿主回调。通道注册、扩展安装和嵌套 MCP 连接没有对应的公共 HTTP 合同，不能假定可远程调用。Node 本地路径/文件辅助函数可由其它语言标准库替代。新增通用能力应扩展同一合同，用标识和事件表达跨进程状态。

两种接入方式遵守同一套 Host API 合同。仅适用于本地模块的辅助函数会明确标出范围。

### 外部文件来源的执行能力

`files.sources` 的 WebDAV、SMB 和 SFTP 登记、修改和断开使用同一公开合同，保存时不联网。实际外部 `files.request/files.path` 当前需要绑定原生来源的 Docker Worker；隔离 HTTP 网关没有此执行绑定时返回不支持，不为了方法同名而在 Core 同步访问远端。独立进程不自动继承另一个 Worker 的原生挂载。原生目录准备完成后，扩展可继续直接使用语言标准文件接口，不要求逐文件调用 Host API。

目录结果可以携带 `operations` 的可选支持提示，缺省沿用普通项目操作；它不授予权限。当前外部服务器受管通道仅处理已有小文件预览/编辑、分页、目录和同来源变更，不提供原子新建、二进制流上传或递归搜索。准确大小、凭据和撤销边界见[文件来源](file-sources.zh-CN.md)。前端只需依提示调整用到的控件，独立 App 不必接入宿主文件管理 UI。

## 清单

```json
{
  "serverApis": {
    "business": {
      "transport": "http",
      "process": {
        "command": "python",
        "entry": "./backend.py",
        "environment": { "language": "python", "version": "3.12" },
        "readyTimeoutMs": 30000
      }
    }
  }
}
```

`process` 与模块式 `entry/handler` 互斥。当前进程接口只接受 HTTP 传输。`process.entry` 必须是包内相对启动文件，可带或不带 `./`；`command` 可选，用于指定解释器或启动命令。只有 `environment` 时使用该语言的运行时；两者均省略时直接执行 `entry`。宿主先解析包入口，再以项目根为工作目录启动。`args` 是追加在入口之后的程序参数，`env` 是扩展自有环境变量，`readyTimeoutMs` 设置就绪等待时间。旧的“把包内启动文件塞进 args”的写法不再接受。就绪期限默认 30 秒，可设置 100–300000 毫秒；它不包括下载环境的准备阶段。

自包含或原生的预编译程序省略 `command` 和 `environment`，例如 `entry: "./bin/backend-{platform}-{arch}{exe}"`；宿主替换入口中的 `platform`、`arch` 和 `exe`（Windows 为 `.exe`，其它系统为空）。发布方须提供目标系统和架构的程序，不能把 Windows 文件当作 Linux 文件使用。依赖共享框架的 C# 后端用 `entry: "./backend/Worker.dll"`、`command: "dotnet"` 和 `environment: { "language": "dotnet", "version": "10.0" }`；ASP.NET Core 后端将语言改为 `dotnet-aspnetcore`。运行成品不安装 SDK。其它运行时驱动程序同样声明 `entry` 和 `environment`；`command` 可覆盖默认解释器。详见[运行环境](runtime-environments.zh-CN.md#c-与-net)。

路径合同是：扩展 Worker、配置面板和默认子进程以当前项目根为工作目录。`reports/result.csv` 与 `./reports/result.csv` 等价，宿主生成的引用统一为前者，项目根为 `.`。本机与 Docker 中的同一项目相对路径指向同一个项目文件；挂载点不属于业务身份。独立业务进程的包资产从 `PINORY_PACKAGE_DIR` 定位，模块 handler 使用 `context.packageDir`，可写数据从 `PINORY_DATA_DIRS` JSON 映射读取。依赖准备后的入口与模块位置可以变化，但不能改变业务 `cwd`；不能假定当前目录就是包目录，也不能向包目录写业务数据。

扩展直接使用 `notes.txt` 这样的相对路径即可，不必先读取或拼接 `PINORY_PROJECT_DIR`。该变量仅供确实需要当前环境绝对路径的代码查询。以 `/` 开头的路径保留系统绝对路径含义，不代表项目根；跨模式可保存和传递的是项目相对路径或 `pinory-data://`、`pinory-share://` 稳定引用。

本机项目包内 Worker 运行在按项目惰性创建的 Node 进程里，各扩展仍有独立 `worker_threads` 和模块图；该进程启动时将 `cwd` 固定为项目根，不切换其它项目的工作目录。项目进程不预热，不在每次 RPC 时重建，也不新增空闲计时器：最后一个模块 Worker 被现有租约回收后释放项目进程。进程异常会断开该项目的 Worker，Core 与其它项目继续运行；下一次请求重新准备，已经派发的业务写操作不自动重放。本机完整访问仍不是安全沙箱。

后台任务按项目身份执行，不跨项目复用模块全局状态。每个活跃项目的扩展 Worker 进程以该项目为 `cwd`，因此定时处理器和前台 handler 都能直接用项目相对路径；包内资源仍通过 `packageDir` 定位，数据通过宿主分配的数据目录访问。惰性启动、现有租约和空闲回收限制进程数量，不为未运行任务预热 Worker。

第三方 Pi runtimeEntries 的工具、命令与限定事件 JSON 子集通过可信代理注册到原生 Pi；扩展工厂和回调在本机项目 Worker 或隔离 Runner 中运行，调度与聚合仍由 Pi 执行。具体支持列表、历史权限与不支持项见[Pi 运行合同](pi-runtime.zh-CN.md#新版入口取舍)，不支持的接口明确失败。Node 声明私有依赖时，运行准备后的私有包副本。数据层和授权仍遵循[数据作用域](plugin-data-scopes.zh-CN.md)与[安全规则](security.zh-CN.md)，不增加应用自设的目录权限。

隔离 Node Worker 使用同一目标平台的准备包和依赖，依赖挂在该包自身的 `node_modules`，不会回退加载宿主包内的依赖。宿主选择的准备包挂载同时确定来源和读写模式，项目默认挂载不能覆盖它。源码更新复用未变的锁定依赖，只生成新的源码副本；命令原位执行与 Worker 重定位使用各自的源码视图，保持包内 `file:` 依赖的正常解析。

## 进程就绪与退出

程序在当前执行环境的 `127.0.0.1` 上监听临时端口，再向 stdout 输出一行 UTF-8 JSON 记录并刷新输出：

```text
PINORY_READY {"port":43123}
```

注入的 `PINORY_PORT` 为 `0`，表示由系统分配空闲端口；输出实际端口。宿主不接受程序自报外部 URL。日志可输出到 stdout/stderr，但不得包含凭据；宿主持续排空并限制保留量。

宿主管理并发启动、停止和故障后的下一次启动。已派发的写请求失败时不会自动重放，因为程序可能已完成写入。应用应以事务、版本号或幂等键判断结果。进程退出不清空自己的数据。停用、卸载、重载和宿主关闭会清理实例；进程适配器还有五分钟空闲回收兜底，共用模块层可以按下面的规则更早释放。单纯订阅事件不永久保活。

进程式业务 HTTP 使用 `httpUrl` 和标准 `fetch`。宿主最多等待 10 分钟准备环境和启动后端；就绪后才发送业务请求，并开始独立的 2 分钟 HTTP 期限。下载、授权和进程就绪各自仍有上限，可能更早失败。需要自设浏览器超时时，把首次环境准备计入总时长，并允许用户取消。就绪前取消不会派发业务写入；就绪后取消，应先核实结果再决定是否重试。

## 生命周期与资源所有权

这些规则同时适用于 App 和插件，不以语言或包 ID 区分：

| 情况 | 宿主行为 |
| --- | --- |
| 同项目、同包还有界面打开 | 复用对应模块；打开界面本身不启动 Worker、业务进程或 MCP |
| 最后一个界面关闭 | 已就绪的 App MCP 连接及其 Worker 最多保留 5 分钟，窗口内重开复用握手与依赖；其它空闲 App 模块也按 5 分钟窗口回收。业务进程由同一空闲策略检查，不能永久占用资源 |
| 界面关闭，但还有请求或后台工作 | 等待实际工作结束；后台服务需要明确登记，不能用模块全局变量或私有定时器代替 |
| 插件工具调用或插件面板请求 | 空闲插件模块最多缓存一分钟，App 模块使用五分钟窗口；宿主最多保留八个闲置模块 |
| 停用、卸载、整包重载或宿主退出 | 通过统一生命周期停止服务、连接和进程树，随后销毁 Worker |

同包的多个页面、多个项目和不同有效执行约束有各自的使用关系。关闭一个页面不能杀掉其它页面或项目正在使用的实例。旧实例尚在清理时，新请求等待清理完成；不会自动重放业务写入。进程的后台上下文本身不代表正在工作：关闭最后一个界面时，还会检查是否有业务请求、Host 调用或命令正在执行。忙时保留并再次检查，空闲时释放。

MCP 和模块缓存共用剩余空闲窗口：连接释放最后一个模块租约时，即使原请求尚在准备、发送响应或结束通知中，也保留已确定的回收截止时间。已有请求从准备转入响应、登记后端上下文或结束不能再增加一个完整窗口；真实工作未结束时继续持有，结束后使用剩余时间。新请求、新视图或服务有新的所有者，旧期限不能误杀它们。

宿主开始停止时先停止接收新业务及升级连接，再清理已拥有的服务和运行环境。重复停止信号共享同一次清理；启动中的后台准备必须结束后再回收，延迟预热不能在停止后新建资源。一个清理项失败仍继续清理其他所有者，并以失败状态退出。目录适配器中可能卡在内核 I/O 的线程退役后不再接受请求，不能无限等待它阻塞整个宿主停止。

扩展启动子进程应使用 `pinory.security.startCommand/runCommand`，多语言后端使用 Host API 的 `command.start/run`。这些入口由 Runner 管理进程树，扩展即使忘记清理句柄，宿主退出清理也会收回；正常结束的命令会释放宿主登记。MCP 连接、订阅也归创建它们的 Worker 所有。启动中途被取消或停用时，后到的资源会立即关闭，不能重新登记到已经关闭的实例。

MCP 协议断连不代表进程、租约已经释放。受管 stdio 连接的关闭会等待启动中的进程返回并清理它，即使进程已异常退出也必须完成资源回收；清理失败保留句柄供再次关闭重试。异常退出诊断保留退出码、信号和执行后端，不能仅显示笼统的 `Worker disconnected`。

项目 Agent 可通过 Core 内置 `manage_process` 按需查询、采样和停止受管执行资源；不必等待闲置回收。该工具调用既有所有者清理流程，按项目签发运行标识，不能用任意 PID 操作其他项目或宿主进程。本机共用项目进程中的 Worker 分别停止，系统占用按共享进程标记。扩展仍通过自己的执行句柄管理子进程，无需增加接入步骤。完整参数及取消行为见[项目进程管理](process-management.zh-CN.md)。

可信本机 Node Worker 额外记录普通 `node:child_process` 创建的直接子进程，在 Worker 正常或异常退出后清理其进程树。这是兜底，不是安全隔离，也不代替 Runner：原生库、扩展自行脱离所有权的守护程序和外部服务端任务不能依靠这种记录保证收回。需要完整进程边界时使用受管进程后端及平台 Job/cgroup/容器，不能自行后台化脱离 Runner。

模块缓存可以被回收，不能把唯一业务数据只放在模块变量里。数据库和文件句柄、监听、定时器和应用自己建立的网络连接应在服务 stop 中停止并等待完成；Worker 销毁会回收它自身的执行环境和连接。插件连接到用户已经在运行的数据库、浏览器或其它共享服务时，只释放自己的连接、会话和订阅，不关闭不属于它的整个服务。停止本地进程也不等于撤销已提交到外部服务器的任务，需要扩展通过服务端取消接口处理。

面板只读状态应只加载读取所需模块；任务执行器、模型推理、后台调度等能力在对应操作发生时再导入或启动。读取页面不能顺带执行任务或启动后台循环。内置任务 App 的状态读取遵循这条规则，修改后调度同步仍独立报告失败，不能把已保存的数据误报为未保存。

诊断中的 `active` 只计普通请求；应同时查看 `streaming`、`backgroundContexts`、`views`、`preparing` 与 `idleSince`。`active: 0` 不能作为实例已经完全退出的证据。

App MCP 的环境准备与业务请求分开计时：依赖准备、Worker 启动及握手总准备期限为 10 分钟，客户端断开仍立即取消本次等待；准备成功后才开始该次业务请求期限。业务读取和工具调用默认 120 秒，读取使用服务的 `requestTimeoutMs`，工具优先使用对应 `toolTimeouts`。SDK 调用与 HTTP 层使用同一期限，不再对读取额外施加 30 秒限制。扩展忽略取消并超过 5 秒协作清理期限时，宿主仍会终止它的 Worker，诊断记录 `EXTENSION_CANCELLATION_TIMEOUT`；不会为避免退出而留下失控进程，也不会自动重放业务写入。

项目容器的空闲回收与 App Worker 分层管理：没有任务或常驻服务租约后，30 分钟停止容器但保留容器和数据，下次原位启动。有效后台服务仍在工作时不强制回收。权限页变化通过现有执行策略切换停止对应模块；共享修订停止持有该原生来源的执行所有者，其他执行继续运行，不重建项目容器。受管文件接口每次按最新授权检查。镜像、引擎或固定资源池等外层规格变化才排空后替换。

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

### 托管页面的地址与传输规则

UI 桥会为当前 App 视图提供 `context.pinory.httpBaseUrl`。它是业务路由的主机、路径和对外传输协议的唯一来源。视图通常运行在沙箱 `srcdoc` 中；此时页面的 `location`、`location.host` 和 `location.protocol` 不代表 Pinory 对外地址。不要从这些值推导业务 URL，也不要写死公网主机、端口或协议。

所有业务 URL 都从这个基地址生成：

```js
const businessUrl = new URL("business/calculate", context.pinory.httpBaseUrl);
const response = await fetch(businessUrl, options);

function businessWebSocketUrl(httpBaseUrl, path) {
  const url = new URL(path, httpBaseUrl);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") url.protocol = "ws:";
  else throw new Error("业务基地址必须使用 HTTP 或 HTTPS");
  return url;
}

const socket = new WebSocket(
  businessWebSocketUrl(context.pinory.httpBaseUrl, "business/events/ws")
);
```

这条规则也适用于 WebSocket、Server-Sent Events、流式 `fetch` 以及浏览器连接 App 后端的其它方式。后端仍监听宿主分配的本机端口；浏览器必须使用 `httpBaseUrl` 下的宿主路由，不能直接连接进程端口。实时连接属于可选能力时，连接失败必须保留可用界面，不能阻止首屏渲染。重连时先读取权威业务状态；结果未知的写操作不能自动重放。

验收 App 时，要在 HTTPS 托管视图和 HTTP 本机视图中使用同一份构建页面。只能在独立网页中打开，或依赖 `location.protocol` 才能工作的页面，不符合 Pinory 规范。

没有 UI 桥的独立 `connection: "page"` 视图没有业务后端合同。它只能保持自包含；需要访问业务后端时，必须改为带 UI 桥的 App 视图。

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

模块 Worker 与进程 HTTP 共享同一套宿主能力与授权；普通 JSON 方法使用共同分发，流、事件订阅、取消、进程句柄和路径转换由各自传输适配器负责。Node 的 `pinory.extensions.notifyDataChanged(...)` 和 HTTP 的 `data.changed` 表示同一数据变化通知；`agent.capture` 也通过公共分发处理。扩展不应依赖内部 Worker 消息名。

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
| `runtime.context` | `{}`，可信的 `{projectId,agentId?,sessionId?}`，没有当前调用身份时不猜默认 Agent |
| `services.list` | `{awaitDelegations?,retryDelegations?,refresh?,withStatus?}`；默认返回商城来源数组，可等待企业外部目录，不返回凭据。`withStatus: true` 改为返回 `{items,connected}`；手动刷新时传 `refresh: true` 重新向账号系统查询。 |
| `services.request` | `{sourceId,scope,path,method?,body?}`；只访问所选已发现商城的接口，使用按目标缩小范围的短期凭据 |
| `services.packages` | `installed/compatibility/preview/install/publish`；读取安装信息、判断适用性、预览成品或经校验安装/发布，见[账号与商城](service-accounts.zh-CN.md) |
| `services.authorization` | `{sourceId,action,delivery?}` 针对调用扩展自己的商品。`inspect` 查看资格，`acquire` 开始或续订受保护工作，`release` 结束占用，`context` 绑定商家身份，`activate` 和 `deactivate` 管理设备许可。`inspect` 和 `acquire` 可指定 `delivery: "online"` 或 `"offline"`。 |
| `sessions.list` | `{agentId,cursor?,limit?}`，仅当前项目已登记 Agent；默认 100、最多 200 条元数据 `{id,revision,size}`，返回 `nextCursor?`，不读取正文 |
| `sessions.read` | `{agentId,sessionId,offset?,limit?}`，按字节读取 UTF-8，默认及最多 262144 字节；返回 `{text,offset,nextOffset,size,revision}`。为补齐字符最多额外返回 3 字节，继续使用 `nextOffset`；不存在为 ENOENT，不接受路径 |
| `platform.capabilities` | `{}`，读取平台能力 |
| `config.read` | `{}`，读取本扩展配置状态 |
| `data.changed` | `{sharedFiles?:boolean}`，通知自身数据变化 |
| `files.request` | `{action,path?,paths?,destination?,name?,text?,contentBase64?,expectedVersion?}`；原件位置、版本读写及移动/删除，见 SDK `workspace-contract.ts` |
| `files.sources` | `{action,...}`；来源及接收者分页、浏览、保存、移除、接收、拒绝和重新邀请，见 SDK `file-source-management.ts`。沿用当前项目/扩展身份及通用共享权限；浏览与保存还检查文件读取权限 |
| `files.path` | `{direction:"native"|"reference",paths:[...]}`；批量在稳定引用和当前进程路径之间转换，返回同序的 `{paths:[...]}`；项目相对路径和已稳定的引用由 SDK 原样透传 |
| `collaboration.start` | `{messageId,instruction,agents:[{agentId}]}`；检查来源的 Agent 合作权限，不弹出成员选择，不自行授权文件 |
| `collaboration.read/cancel` | `{taskId,branchId?}`；读取或停止本来源任务，不调用模型 |
| `collaboration.dispatch` | `{taskId,assignments}`；登记后立即返回分工 ID；稳定 key、依赖与续接，见 [Agent 合作](collaboration.zh-CN.md) |
| `collaboration.wait` | `{taskId,branchIds?}`；等待已登记分工并返回有界摘要，不轮询、不占用模型执行名额；取消等待不取消分工 |
| `activity.update` | `{item, cancellationId?}`；取消时推送 `activity.cancel` 的 `{id}` |
| `activity.list` | `{}`，列出本扩展活动 |
| `activity.read/cancel` | `{key}`；标记已读或取消本扩展活动，read 不表示读取活动正文 |
| `background.schedule/cancel` | 计划登记对象或 `{serviceId,planId}`；更新或取消本项目计划，见[后台工作](extension-background.zh-CN.md) |
| `background.bindAccount/unbindAccount` | `{namespace,accountId}`；绑定或解除本扩展账号的项目归属 |
| `locks.acquire/release` | `{key,wait?}` 获取锁，`{lease}` 释放；锁绑定项目与扩展，须在 finally 释放 |
| `agent.list` | `{}`，列出当前项目已登记的 Agent，不授予管理 Agent 的权限 |
| `agent.capture/release` | 来源选项或 `{originId}` |
| `agent.start` | `{text,agentId?,sessionId?,createSession?,originId?,context?,session?,output?,tools?,background?}`；更新推送为 Agent 工作对象。scheduled 执行可传 `background:{stepId,state?}` 获得持久、去重的接受回执，再返回 `waitFor`；普通页面请求不能使用此选项 |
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

`runtime.context` 与 `sessions` 由通用合同 `host-contract.ts` 定义；历史读取使用既有 `agent-invoke` 能力，按需调用，目录和文件必须属于指定 Agent，拒绝跨 Agent 的目录符号链接。插件不得自行拼接 `.pi/agents` 猜测宿主会话路径。`ai.generate/fork` 可带本项目 `agentId`，后台工作须保存明确身份。

宿主按运行身份、历史、文件、Agent 执行、合作、模型推理、活动、后台、扩展数据、交互、安全、凭据、浏览器、通道和短锁组织领域。Node API 是能力入口；Worker 与进程 HTTP 对普通 JSON 方法共用 `extension-host-dispatch.ts` 的静态分发，路径、进程句柄、流、回调和租约留在各自传输适配器。App iframe 只使用 AppHost 明确开放的前端 SDK 子集，不获得任意后端分发入口。

HTTP 单次 JSON 输入上限 4 MiB，事件与消费者缓冲有界。内部 Worker RPC、挂载、管理员接口和 Node 对象都不是公共合同。Host API v1 不提供 Node 专用的本地模块/文件工具函数；其它语言直接使用自己的标准库访问已授权文件，或者请求上述宿主能力。

公共类型位于 `resources/extension-runtime/host-api-contract.ts`；运行能力清单只有 `execution-capabilities.ts` 一份来源，Core 转导出，公开 SDK 不导入宿主 `app/`。同步辅助函数和回调仍只存在合适的传输，SDK 不作为强制运行依赖。

### 来源管理与二进制上传

`files.sources` 是 Node、Worker 和 HTTP JSON 共用操作。分页请求为 `{action:"list",cursor?,limit?}`、`{action:"recipients",query?,cursor?,limit?}` 和 `{action:"browse",path,cursor?,limit?}`；结果由 `kind: sources | recipients | browse` 区分。修改请求为 `save/remove/accept/decline/reinvite`，精确字段以公开 `file-source-management.ts` 为准。来源权限为 `file-sharing`，不按 App ID 放行；浏览/创建另外遵守文件读取策略。共享表单和树由 App 自己实现。

`files.request({action:"list",path,limit?,cursor?,showHidden?})` 和 `files.sources({action:"browse",...})` 的目录 `nextCursor` 是短期、不透明的字符串，只能随原请求身份、路径和过滤选项续读，不可转为数字、持久保存或交给其他调用者。每次续读仍检查当前权限。底层延续同一个原生目录句柄，不重扫已读前缀，不承诺全目录排序或并发变更下的快照；Core 仅在当前返回页内排序。来源元数据/接收者分页是独立合同，不与目录句柄混用。

`list` 返回 `{path,canWrite,canDelete,entries,nextCursor?}`，`search` 返回 `{entries,scanned,truncated}`；条目使用公开的 `WorkspaceFileStat`，包含 `canWrite/canDelete`。结果已按当前读取范围筛选，App 可直接显示并决定操作按钮，不必再对同一批结果调用 `inspect`。这些字段只反映本次操作的能力提示，不是可缓存的授权；后续读写、删除和移动仍检查当前身份、约束和共享状态。浏览状态、图标、排序偏好和表单由 App 决定，不属于 Core 的返回合同。

系统目录适配器按需启动，总计最多8个读取线程，其中保留2个名额给项目内目录；登记项目和来源不创建线程。一次读取超时5秒，空闲游标20秒回收，容量不足时可淘汰空闲游标。失效返回 `DIRECTORY_CURSOR_EXPIRED`，调用方提示重新打开目录；超时为 `DIRECTORY_TIMEOUT`，繁忙为 `DIRECTORY_BUSY`。超时线程在实际退出前仍计入预算，同一故障来源短暂退避。这个超时机制适用于目录枚举、搜索中的枚举与元数据读取。路径解析、权限预检和其他文件读写仍可能等待远端系统响应。

受管 `search` 复用一个有界线程逐页读取目录，不全量读取或排序整棵目录，也不为每个子目录新建线程。Core 在进入子目录和每次系统读取返回后检查当前范围；系统适配器不持有项目授权。搜索最多处理20,000个普通条目、返回200个匹配项，约500ms的处理预算不包含 Worker 启动/系统读取等待，开始5秒后不再发起下一页。达到限制返回 `truncated:true`，不是完整搜索；单次系统读取仍受上述超时约束。结束、取消或失败后回收此次句柄，不保留搜索游标。

Node 上传：`await host.files.upload({path:"reports/new.bin",body,contentLength?,signal?})`，`body` 为二进制异步迭代器。HTTP 使用 `POST /v1/files/upload?path=reports/new.bin`，沿同一 Bearer 身份和 `x-pinory-context`，body 为原始字节，不走 JSON/Base64。成功返回 `{result:{path,bytes}}`；可信单文件策略超限返回 413，网关超过 8 个活动上传返回 429。声明长度不能代替实际计数，重名不覆盖；取消和停止释放上传所有权并清理临时文件。重试前由调用方确认目标状态，不能自动重放不明写入。

Worker 拉取按 48 KiB 分块且最多 8 个活动流，不预先把整个文件复制到 Core。HTTP 请求断开及网关停止传播取消。自定义异步迭代器自身不响应取消时，不能承诺终止任意用户代码；Core 释放 RPC 所有权，不等待不合作的 `return()`，最终仍由受管进程退出回收。

### 文件路径与稳定引用

`files.request({ action: "inspect", paths: [...] })` 逐项返回路径的可读写状态。无权访问的项目配置等条目返回不可访问，不使同批的普通文件检查整体失败；实际读取、写入和执行仍分别检查权限，路径转换本身不授予访问权。

`files.request({action:"stat",path})` 在授权后只读取指定普通文件或目录的元数据，返回 `path/name/directory/size/modifiedAt/canWrite/canDelete`；它不枚举父目录、不读取文件正文。读取复用上述有界原生适配器，返回前重新检查当前权限、共享与执行模式。与只计算能力的 `inspect` 不同，无权读取、失联、取消及路径替换明确失败。App 在大目录内创建或移动文件后应查询目标，而不是从目录第一页猜测操作结果。

内置文件 App 的原生目录分页也延续本 App 内的系统目录句柄，使用不透明游标，最多保留8个，空闲20秒回收；HTTP和MCP消费者使用同一逻辑，成功修改后失效当前项目的句柄。Core Worker与文件App共用runtime中的纯原生目录组件，授权、游标和线程归属不在该组件中。它没有借 Core 逐项读取原生项目目录，也不承诺全目录排序。共享来源仍由受管文件接口授权；此处 App 本地分页改进不代表远端I/O隔离已全部完成。

App、插件和 Skill 使用同一套文件引用规则，不按扩展种类或语言另设路径格式。项目内文件用相对项目根目录的路径；扩展自有数据用 `pinory-data://<kind>/<id>/<scope>/<relative-path>`；已登记的跨项目共享位置用 `pinory-share://<share-id>/<relative-path>`。这些字符串只标识位置，不携带权限。每次 `files.request` 都由宿主按当前项目、扩展身份、数据作用域和最新共享记录解析并授权；撤销共享后，旧共享引用随下一次请求失效。

`PINORY_PROJECT_DIR`、`PINORY_DATA_DIRS`、`PINORY_PACKAGE_DIR` 提供由 Runner 启动的当前进程可直接使用的路径。Node 模块 Worker 的项目根也通过绑定的 `pinory.cwd` 提供。本机模块 Worker 由项目专属进程承载，其 `cwd` 固定为项目根；隔离进程同样从挂载的项目根运行。因此原生文件 API 可直接使用 `reports/result.csv`，无需按模式拼接路径，也不在共享的 Core 进程切换工作目录。包内资源使用包目录，自有数据使用分配的数据目录。

通过 `files.request` 请求 Core 读写文件时，传项目相对路径、`pinory-data://` 或 `pinory-share://` 稳定引用，Core 按项目和扩展身份解析并授权。需要原生目录时调用 `files.path`；本机可返回已授权原件路径，Docker绑定Worker惰性准备本执行的来源视图。原生路径仅供当前执行使用；持久化前转换回稳定引用。隔离HTTP未绑定原生视图时明确返回SOURCE_UNSUPPORTED，仍可用files.request。绝对宿主路径和容器路径不保存到扩展状态、跨任务参数或浏览器URL。具体撤权、读写属性和生命周期见[文件来源](file-sources.zh-CN.md)。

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

完整示例见 [HTTP 进程 App](examples/http-process-app/README.zh-CN.md)。


App 和插件的定时工作、持续监听、项目身份及资源回收统一遵循[后台工作](extension-background.zh-CN.md)。页面保活与 MCP 协作连接分别管理。

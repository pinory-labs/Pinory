# MCP

[English](mcp.md) · **简体中文**

Pinory 把 MCP 作为插件和 App 的共用能力处理。两者使用相同的 `mcp.servers` 声明、工具发现、连接管理和权限流程。

stdio 的 `environment` 声明用于选择 Node、Python、.NET 等受管运行环境，并按语言声明扩展依赖，详见 [多语言运行环境](runtime-environments.zh-CN.md)。原生可执行服务不需要该声明，远端服务自行管理环境。语言、SDK 包版本与 MCP 协议版本是不同概念。

App 仅接受核心协议 **2026-07-28**，必须声明版本和 stdio/Streamable HTTP 传输，实际握手也固定该版本；拒绝旧版本、旧 HTTP+SSE 和降级。下文涉及旧协议的支持仅适用于插件。App 的标准 UI 交互、资源以及完整示例见 [apps.md](apps.zh-CN.md)。

## 加载原则

```text
扩展未启用：不加载扩展，不启动 MCP，不连接 HTTP/SSE，不注册工具。
扩展启用：只允许该扩展的 MCP 进入可用范围。
开会话：从静态声明或有效缓存注册工具；没有清单的服务仅列出名称，普通聊天不连接这些服务。
发现工具：在 pinory_search_tools 中指定尚无清单的服务，只连接该服务并读取清单。
调用工具：执行时按需连接对应 server，复用仍有效的连接；静态 App 页面就绪不预连接后台 MCP。
工具调用结束：连接进入空闲复用状态，默认 3 分钟无调用后关闭。
会话销毁或重载：释放本会话的连接所有权；共享连接最后一个 owner 释放后关闭。
```

发现工具时建立的连接可继续用于调用。Bot 使用相同的工具发现规则，连接随当前隔离任务结束关闭。

项目后台服务由 `lifecycle: "project"` 和 `projectServices` 单独声明、由宿主启动和停止，不靠 MCP 连接保活。任务计时等工作在 MCP 未连接或空闲断开时仍可运行；后台需要启动 Agent 时可直接调用 Host SDK。全局启用与各项目服务的关系、停用时的资源清理见 [后端 API 与项目服务](apps.zh-CN.md#后端-api-与项目服务)。

静态 `uiSource: "entry"` 直接加载包内页面，打开和页面就绪不建立后台 MCP 连接；实际协作或显式 MCP 调用时才连接。页面与宿主的 MCP Apps 消息桥接不等于后台 MCP 连接。动态 `uiSource: "resource"` 需要通过 MCP 读取 UI HTML 及元数据，因此打开时仍建立资源连接。视图使用的 MCP 连接由同项目、同包和同 server 的打开视图共享，连续空闲 5 分钟回收，计时从最后一次业务调用结束开始；服务端声明 `resources.subscribe` 时才订阅业务资源，可读取资源不代表支持订阅。正常关闭最后一个视图不会立即断开已就绪连接及对应模块 Worker，而是保留到上述空闲期限；卸载、停用、重载、项目切换或权限变化仍立即释放。Agent 工具连接仍遵循上面的按需流程，关闭视图不撤销业务工具或 App 的项目服务。

Pinory 销毁会话时会先发送 `session_shutdown`，再释放底层会话。这样 MCP bridge 不依赖前端切换状态，也不会在配置重载、删除会话或服务退出时继续占用已启动的 MCP 进程。`mcp.servers.<server>.idleTimeoutMs` 可覆盖默认空闲关闭时间。

MCP worker 由进程级共享 coordinator 按 `项目 cwd + 资源类型 + 扩展路径 + 包 ID + server name + 生效配置` 生成确定性 runtime ID。同名 App 与插件拥有独立连接。多个会话并发首次调用同一扩展的 server 时，共用一个启动 Promise、Client 和 transport；运行时注册表禁止覆盖仍活跃或 PID 仍存活的同 ID 记录。共享 runtime 按会话代次记录 owner，最后一个 owner 释放后才关闭；启动尚未完成时，也会等待启动收敛后关闭。扩展事务直接停止 worker 时，同步失效共享 runtime；会话后续调用会按需创建新连接。整个过程由事件驱动，不做后台轮询。

项目执行环境边界变更时，MCP 工具调用按任务计入当前代际。配置保存后，旧连接不再接收新任务；已经提交的工具调用正常结束后，宿主关闭旧连接并释放旧环境，下一次调用按新配置连接。长挂连接本身不会阻塞边界切换，正在运行的工具调用会排空后再切换。

工具清单刷新、连接启动和后续调用都携带真实扩展身份与父调用约束，复用宿主 SDK 的授权绑定。清单的目录范围、项目权限和隔离限制在这些入口同样生效；停用后的旧连接不能继续发起工具调用。

stdio worker 只会通过 SDK transport 关闭 Pinory 自己启动并持有 PID 的子进程，不按命令行模糊匹配其他 Node 进程。registry 只有在确认对应 PID 已退出后才能注销 stopped runtime；关闭失败或 PID 仍存活时保留 crashed 记录并返回错误，不能让后续启动静默覆盖。

运行中的 stdio PID 会写入当前 Pinory 进程独立的轻量 ownership 文件。只有确认记录中的 worker 已退出，文件才会删除对应记录；孤立 worker 终止失败、仍存活或暂时无法确认状态时保留 ownership 文件，供下次启动继续处理。非正常退出后的下一次启动只在确认原父进程已不存在，并且子进程的 PID、启动时间和可执行文件名仍与记录一致时清理孤立 worker。另一个仍在运行的 Pinory 实例不会被处理。该检查只在启动时读取一次，不增加轮询开销。

## 工具清单

导入、打包和上传商城时，Pinory 会检查 `tools` 和 `adapter.tools` 的静态参数声明，不运行扩展代码。例如，设置了 `additionalProperties: false` 且没有匹配的字段模式时，`required` 中的每个必填字段都必须在 `properties` 中允许。清理参数说明时，不能把 `properties.title` 这样的业务字段当成标题删掉。

已安装的扩展在注册时发现参数声明有误，只跳过出错的工具，缓存清单和新发现的工具也一样。可在宿主日志中查找 `Skipped invalid tool`，按提示修正生成器里的对应字段，重新生成清单并重载扩展。动态服务修好后，刷新对应的 MCP 工具清单。Pinory 不会自行猜测或补写参数。

Pinory 注册 MCP 工具需要知道工具名、描述和参数 schema。工具清单有两个来源：

```text
1. 插件或 App manifest 可选声明：mcp.servers.<server>.tools
2. 宿主统一缓存：userdata\.pi\cache\mcp-tools
```

第三方 MCP 不要求为了 Pinory 改 manifest。没有静态声明时，Pinory 通过刷新工具清单连接一次 MCP server，根据协商的工具能力调用 `tools/list`，再把结果写入缓存。

新版 MCP 适配器遵循协商得到的能力声明：未声明 `tools` 或 `resources` 时，对应发现结果为空，不调用未提供的接口；未声明 `resources.subscribe` 时不发起订阅。空工具列表是有效结果，纯界面或资源型 App 无需提供占位工具。已声明能力对应的接口失败仍报告错误，不用空结果掩盖。UI 自身的工具能力由 MCP Apps 单独协商，不能从后端是否有工具推断。页面在 UI 握手前声明 `tools` 能力和处理器，宿主通过页面桥接的 `tools/list` 发现，通过 `tools/call` 执行；它不读取这里的后台工具清单缓存。Agent 通过 Pinory 的 `app_ui` 入口发现当前项目的打开视图并调用。HTTP 业务接口不替代这项 UI 能力，后台 MCP 空闲断开也不撤销页面工具。完整说明见 [连接、就绪与工具发现](apps.zh-CN.md#连接就绪与工具发现)和 [界面工具排查](apps.zh-CN.md#界面工具排查)。

## 刷新规则

```text
安装、覆盖、启用或修改扩展：强制刷新本次改动扩展的 MCP 工具清单缓存。
停用扩展：停止对应 worker、使缓存失效并重建会话，不再挂载旧工具。
手动刷新 MCP 工具清单：强制连接当前项目已启用 MCP server，并重新生成缓存。
```

工具清单刷新使用的临时 transport 也进入同一 worker 注册表；手动刷新会先关闭当前项目中对应的活动 transport，避免同一项目/kind/包/server 同时保留执行连接和 schema 刷新连接。

缓存键包含项目路径、资源类型、包 ID、版本、manifest 内容指纹、MCP server 配置和静态工具 schema。项目级操作不会清理其他项目的有效工具清单；扩展类型、路径、版本、manifest 和 MCP 配置完全一致时，新项目可以只复用已有工具 schema，不复用 worker 或项目运行状态。成功刷新后记录 schema 内容哈希，读取时重新校验；空工具清单也是有效缓存。刷新失败不会覆盖已有成功缓存；接口返回 `success: false`、`stale` 和上游错误。

Pinory 不在应用或会话启动时连接所有 MCP。在会话中首次定向发现工具时，Agent 会缓存成功取得的清单。扩展生命周期操作或手动刷新也可以更新清单。

## Manifest

Pinory 只读取标准 `mcp.servers` 结构：

```json
{
  "mcp": {
    "servers": {
      "demo": {
        "transport": "stdio",
        "command": "node",
        "args": ["server.mjs"],
        "cwd": ".",
        "connectionTimeoutMs": 15000,
        "requestTimeoutMs": 120000,
        "toolTimeouts": {
          "long_task": 600000
        },
        "idleTimeoutMs": 180000,
        "restartMaxAttempts": 2,
        "restartBackoffMs": 500
      }
    }
  }
}
```

可选静态工具声明：

```json
{
  "mcp": {
    "servers": {
      "demo": {
        "transport": "stdio",
        "command": "node",
        "args": ["server.mjs"],
        "tools": [
          {
            "name": "echo",
            "description": "回显文本",
            "inputSchema": {
              "type": "object",
              "properties": {
                "text": { "type": "string" }
              },
              "required": ["text"]
            }
          }
        ]
      }
    }
  }
}
```

静态工具声明是性能优化，不是兼容要求。

## 受管进程的数据目录

属于 App 或插件的 stdio worker 启动时，由宿主按安装层和 `dataScopes` 准备私有目录，并注入 `PINORY_EXTENSION_ID`、`PINORY_EXTENSION_KIND`、`PINORY_PROJECT_DIR` 和 `PINORY_DATA_DIRS`。`PINORY_PROJECT_DIR` 是环境信息；普通项目文件应使用相对路径，扩展不必拼接该变量。`PINORY_DATA_DIRS` 是与原生 `pinory.data` 相同的 JSON 映射；App 与插件共用，不再提供多个单层变量。配置中同名变量不能覆盖分配结果；未分配或未挂载的层从映射中省略，虚拟执行环境只暴露实际挂载后的路径。合法自有数据不受一般业务目录交集过滤，隔离执行挂载失败则拒绝启动。不声明数据层时默认项目数据；未指定 `cwd` 时使用项目目录。项目文件访问统一由宿主权限设置决定，显式 `cwd` 仍需符合宿主边界。Node 可用共享 `getExtensionDataDirectories`，其他语言直接解析 `PINORY_DATA_DIRS`，详见 [数据作用域](plugin-data-scopes.zh-CN.md)。

包内 handler 使用 `context.pinory.data`。外部 HTTP/SSE 服务在远端运行，不获得本机的数据目录或本机文件访问权；其持久化由服务自身管理。

## 客户端与协议

MCP 的协议版本用日期表示，例如 `2026-07-28`；TypeScript SDK 的 `2.x` 是客户端库的版本号，两者不是同一编号。当前安装的官方 v2 客户端是 `@modelcontextprotocol/client` **2.3.1**，v1 兼容库是 `@modelcontextprotocol/sdk` **1.32.0**。接入 v2 客户端不代表宿主已经实现协议的全部交互。

所有受管 `stdio` 服务都使用 Pi 1.9；每次调用保留自己的 `_meta`。服务端要求追加输入时，宿主返回错误，不再次执行工具。子进程由 Pinory Runner 启动和回收。`streamable-http` 的旧协议使用 Pi；显式固定为 `2026-07-28` 时使用官方 MCP SDK，新连接可以直接用缓存的工具定义生成第一次调用的参数请求头，头不匹配时报错而不重发。所有服务仍按需连接。

基础工具接入覆盖 `2024-11-05`、`2025-03-26`、`2025-06-18`、`2025-11-25` 和 `2026-07-28`。默认请求 `2025-11-25`，仅支持无状态协议的服务须显式指定 `2026-07-28`。这个范围不是对未来协议或所有可选功能的兼容承诺。

需要新协议时，在插件 manifest 的 `mcp.servers.<server>` 中显式设置 `"protocolVersion": "2026-07-28"`。例如支持该协议的 HTTP 服务可以声明：

```json
{
  "mcp": {
    "servers": {
      "demo": {
        "transport": "streamable-http",
        "url": "http://127.0.0.1:8000/mcp",
        "protocolVersion": "2026-07-28"
      }
    }
  }
}
```

这表示只为该 server 选择并固定新协议，不是按日期触发更新，也不会把所有已安装 MCP 自动升级。上游 server 必须支持该版本；固定版本不匹配时返回错误，不把可能产生副作用的调用切换客户端后重发。保留默认 Pi 客户端是为了配合 Pi 本身，同时维持已有 server 的连接契约。

新版目前支持普通 `tools/list`、`tools/call`、进度及取消。MRTR/input-required（工具要求宿主追加输入或交互）和远端 Tasks（MCP 服务端的异步任务）尚无宿主交互入口，收到非完整结果会明确报错，不自动重提调用。sampling（MCP 服务端请求宿主调用模型）默认不启用。因此当前是新版协议的工具调用接入，不能称为完整实现所有 v2 能力。

新版连接也支持 `resources/list`、`resources/read`、`subscriptions/listen` 和资源/工具清单通知；隔离 Worker 传递相同能力。工具的 `_meta`、`annotations` 和 `outputSchema` 保留到缓存。`_meta.ui.visibility: ["app"]` 的工具仅供界面调用，不注册到 Agent；包含 `model` 或未声明 visibility 时可提供给 Agent。官方 MCP Apps SDK **2.0.3** 负责 UI 协议，不能用 MCP 核心协议日期替代 UI 协议版本。

包内服务可声明 `entry` 与 `handler`，由扩展返回标准 Web Response。这种新增 serving 方式也要求 2026-07-28；外部服务继续使用 `url`，受管 stdio 使用 `command`。协议和传输只决定通讯方式，业务工具仍由扩展实现；HTTP/REST 不被禁止。

已有 `transport: "sse"` 使用按需加载的 SDK 1.32.0 兼容分支。这里的“旧 SSE”特指早期 MCP 的 **HTTP+SSE 传输方式**：先连接 SSE 接收地址，服务端再提供另一个 POST 地址接收客户端消息。新的 Streamable HTTP 使用同一个 MCP 地址处理请求，也可以用 SSE 流返回内容；SSE 这项流式技术本身并没有过时。聊天界面的 SSE 事件连接不受这项 MCP 兼容选择影响。

HTTP+SSE 是 `2024-11-05` 时代的标准远程传输，`2025-03-26` 起由 Streamable HTTP 替代。传输方式与协议版本是两个维度，不能把所有使用 SSE 流的服务都归为某一个协议日期。

“隔离”指兼容代码分支与导入分离，并非额外启动一个兼容服务。官方 SDK v2 不再提供旧 HTTP+SSE 客户端，因此旧服务仍需要 v1 兼容分支。2026-07-28 只允许 stdio 或 Streamable HTTP。SDK2 禁止 schema 失配后自动重提交可能有副作用的调用；HTTP 恢复也不重放工具调用。协议选择和认证配置参与缓存及 runtime 标识。

`pinory_search_tools` 可以按用途、`browser_launch` 这样的短名或完整注册名搜索。工具说明只有英文时，如果中文没搜到，可改用英文关键词。将 `query` 留空并设置 `names`，可批量查最多 6 个准确短名或全名，可以跨服务。准确且唯一的匹配会在响应预算内返回参数定义。短名重复时列出来源；全名查不到时不会改推其他服务的同名工具。参数定义过大时会标明截断，并提供有上限的参数摘要。

`query` 留空且不传 `names` 可列出服务。指定 `server` 可浏览该服务或缩小搜索范围，`offset` 用于翻页。搜索已有清单不启动服务、不安装依赖。只有能通过服务名或工具全名明确定位服务时，才读取缺失的清单。按用途搜索可能返回标记为 `catalog: "pending"` 的服务候选；可通过 `server` 读取该服务的清单，而不是把未命中当成工具不存在。

将返回的完整 `name` 和参数对象 `arguments` 交给 `pinory_call_tool`，由 Pi 验参、检查权限并执行真实工具。搜索和调用都不会把工具定义追加到后续请求开头。

插件的项目开关覆盖全局开关。`lifecycle: "lazy"` 不会阻止已启用插件的 `runtimeEntries` 随 Agent 会话加载和注册工具；插件是否加载、工具是否发送给模型、保险库是否解锁是三件独立的事。开关变更后，空闲会话重新加载；正在执行的回合结束后再重新加载。

## 超时、进度和取消

`connectionTimeoutMs` 只限制连接和初始化，默认 15 秒。工具调用使用独立的 `requestTimeoutMs`，默认 60 秒；`toolTimeouts.<tool-name>` 可以覆盖单个工具。所有超时都必须是有限正数且不超过 24 小时，不支持无限等待。`restartMaxAttempts` 必须是 0 到 10 的整数。

MCP 标准 `notifications/progress` 会通过 Pi 的 `tool_execution_update` 进入界面，活动工具显示 `Running`、elapsed time、progress 和 message。用户停止生成时，AbortSignal 会让 MCP SDK 发送 `notifications/cancelled`，界面显示 `Cancelling`。服务端若忽略取消通知，Pinory 无法证明后台任务已经停止，因此超时和取消错误会明确写出“已发送取消，后台状态未知/未确认终止”，不会假装任务已停止。

错误分为：

```text
MCP client timed out：客户端等待超时，已发送取消，后台状态未知。
MCP worker exited：transport/worker 在请求中退出。
MCP tool cancelled：用户或上层 AbortSignal 取消，服务端终止未确认。
MCP tool returned a business error：MCP 返回 isError=true，并保留脱敏后的上游文本。
MCP tool failed：其他协议或上游错误，并保留脱敏后的原始错误文本。
```

worker 意外退出后不会后台无限重启，也不会重放可能有副作用的工具调用。下次真实调用才按 `restartMaxAttempts` 和 `restartBackoffMs` 做有限、指数退避的惰性重连；一次工具成功后清零该 server 在当前会话的失败计数。

## 连接、调用与取消

connectionTimeoutMs 只限制建立连接和协议握手，不作为工具调用或复用 Worker 的执行时限。每次工具调用按 toolTimeouts、requestTimeoutMs 的优先级取得自己的预算；当前调用者已经授予的更短执行时限、文件范围、网络和资源限制仍然生效，子调用不能扩大授权。

连接可以复用，但项目、会话、任务、取消信号和父级执行限制必须在每次调用时重新绑定，不能沿用建立连接时的身份或时限。连接失败或调用超时不会自动重放业务操作。

浏览器 Worker 收到取消后停止继续执行步骤，保存运行编号、已完成步骤数和当前步骤的终止状态；超时与上层取消分别记录。宿主最多等待 2 秒接收终止回执，未收到回执就明确返回状态未知。上层 MCP transport 也可能先结束等待；不能据此声称 Worker 已终止或页面动作已经回滚，应通过工作流运行记录核对已有写入，再决定后续操作。

## 敏感参数

工具 input schema 可标记敏感字段：

```json
{
  "type": "string",
  "x-pinory-sensitive": true
}
```

界面、MCP 进度、结果、错误和受控 stderr 使用固定 `[REDACTED]`，不显示秘密长度。最终 assistant tool call 在会话落盘前会把标记字段替换为仅当前会话内存有效的 `pinory-secret://...` 引用，执行时临时 hydrate。服务重启后引用失效，重试必须重新提供秘密，不会从普通历史参数恢复明文。

`x-pinory-sensitive` 适合本轮用户直接输入但不应落盘的敏感参数。需要重复使用的外部秘密必须走 `SecretRef` 与 Secret Broker，不能把明文写进 MCP manifest、插件配置或工具参数。完整规则见 `secrets.md`。

带项目上下文的 stdio worker 在真实启动时自动获得内存态 Broker 身份；是否在 manifest 写 `secrets.permissions` 不影响这一点。该字段最多用于扩展主动收窄 Provider/action 范围，不是能力授予。主进程中的外部 Provider 凭据不会继承到普通 MCP worker，也不允许通过 `mcp.servers.<server>.env` 显式写回保留字段。Broker 解析出的值会在 lease 存续期间动态加入当前 runtime 的结果与 stderr 脱敏集合，release 或自动过期后移除。本地保险库和 Docker Secrets 的完整规则见 `secrets.md`。

模型供应商已经收到的请求、第三方 MCP server 自己绕过 Broker 写出的日志，以及绕过 schema 和 SecretRef 契约的插件私有持久化不属于平台能够反向清除的范围。

凭据取用沿用宿主“使用受保护的凭据”类别授权，按真实来源与用户选择的范围记住；保险库解锁是独立步骤，允许取用不自动解锁。实际交付仍绑定 runtime、SecretRef、action、nonce 和短期 lease；浏览器输入另检查真实页面或 iframe 的 HTTP(S) origin。任务标识通过 `_meta.pinorySecretTaskId` 传递，不写入模型参数；任务结束、取消或租约到期后释放交付资格。不要把交付约束描述成每个网站、凭据或任务都要重新确认，完整规则见[凭据](secrets.zh-CN.md)。

## Worker 状态

插件设置页按 server 显示：

```text
Disabled：插件未启用。
Lazy：已启用但尚未发生真实工具调用。
Starting：正在连接/初始化。
Running：worker 或 HTTP/SSE transport 已连接。
Stopping：生命周期操作正在关闭资源。
Crashed：worker 意外退出；可查看经过脱敏和长度限制的最近错误。
```

## 工具名

MCP 工具在 Pinory 运行时注册为：

```text
mcp__<kind>__<extension-id>__<server-name>__<tool-name>
```

有清单的服务可直接注册实际工具。尚无清单时，工具搜索只给出服务标识，定向发现后才注册工具，不注册占位工具。

## MCP 结果限制

自定义 MCP 工具的结果会在加入当前模型上下文前进行限制：

- 单个结果默认最多 50 KiB。
- 同一活动轮次共享一个按模型上下文窗口计算的预算，最低 16 KiB，最高 128 KiB。
- 每轮开始时重置预算。Pi 内置的 `bash`、`read`、`grep`、`ls` 仍使用 Pi 自己的结果限制。
- 结果超过单结果或轮次预算时，返回可读摘要和完整结果路径。完整的脱敏 JSON 写入当前项目的 `.pi/tmp/mcp-results/`。
- 模型需要细节时可以对该路径调用 `read`。文件使用原子写入，超过 7 天的结果文件会被清理。
- 返回给模型的内容不会包含原始大文本或大体积结构化内容。敏感值会在生成模型结果和文件前统一脱敏。

这项限制保护的是尚未形成最终答复的当前活动轮次；它不改写已完成的历史，也不参与界面上的过程/结果分区。

## 浏览器 App 宿主接口

浏览器工具由内置 `pinory-browser` App 通过 MCP server 发布，工具限定名为 `mcp__app__pinory_browser__browser__*`，由 Pinory 的统一按需工具目录发现。App MCP facade 与界面复用项目专属 Worker；Core 不注册页面操作工具。

浏览器 App 负责账号、Profile、指纹策略、页面操作和 Workflow；其宿主桥负责项目 Worker 与会话路由，通用 Runner 负责执行边界和环境复用。App 遵循统一的 MCP、权限和生命周期规则。代码职责见 [browser.md](browser.zh-CN.md)，审批与执行模式见 [security.md](security.zh-CN.md)。


App 和插件的定时工作、持续监听、项目身份及资源回收统一遵循[后台工作](extension-background.zh-CN.md)。页面保活与 MCP 协作连接分别管理。

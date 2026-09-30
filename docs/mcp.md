# MCP

PiAgentUI 把 MCP 作为插件能力处理，不作为独立的常驻系统。

## 加载原则

```text
插件未启用：不加载插件，不启动 MCP，不连接 HTTP/SSE，不注册工具。
插件启用：只允许该插件的 MCP 进入可用范围。
开会话：只读取 manifest 静态工具声明或本地 MCP 工具清单缓存，不主动连接 MCP server。
调用工具：只有真正执行 MCP 工具时，才连接对应 MCP server。
工具调用结束：连接进入空闲复用状态，默认 3 分钟无调用后关闭。
会话销毁或重载：立即关闭本会话按需启动过的 MCP 连接。
```

这条规则的目的，是避免 MCP 影响 PiAgentUI 的启动速度、项目切换速度和普通聊天速度。

PiAgentUI 销毁会话时会先发送 `session_shutdown`，再释放底层会话。这样 MCP bridge 不依赖前端切换状态，也不会在配置重载、删除会话或服务退出时继续占用已启动的 MCP 进程。`mcp.servers.<server>.idleTimeoutMs` 可覆盖默认空闲关闭时间。

MCP worker 由进程级共享 coordinator 按 `项目 cwd + plugin path + plugin ID + server name + 生效配置` 生成确定性 runtime ID。多个扩展实例或会话刷新上下文并发首次调用同一 server 时，共用一个启动 Promise、Client 和 transport；运行时注册表禁止覆盖仍处于 starting/running/stopping 或 PID 仍存活的同 ID 记录。共享 runtime 按会话代次记录 owner，最后一个 owner 释放后才关闭；启动尚未完成时释放最后一个 owner，也会等待启动收敛后关闭，不会清空局部 Map 后遗留 worker。插件事务通过运行时注册表直接停止 worker 时，也会同步失效 coordinator 中对应的 runtime；当前 agent session 后续调用会按需创建新 Client 和 transport，不会复用已关闭的连接。整个过程由事件驱动，不做后台轮询。

stdio worker 只会通过 SDK transport 关闭 PiAgentUI 自己启动并持有 PID 的子进程，不按命令行模糊匹配其他 Node 进程。registry 只有在确认对应 PID 已退出后才能注销 stopped runtime；关闭失败或 PID 仍存活时保留 crashed 记录并返回错误，不能让后续启动静默覆盖。

运行中的 stdio PID 会写入当前 PiAgentUI 进程独立的轻量 ownership 文件。只有确认记录中的 worker 已退出，文件才会删除对应记录；孤立 worker 终止失败、仍存活或暂时无法确认状态时保留 ownership 文件，供下次启动继续处理。非正常退出后的下一次启动只在确认原父进程已不存在，并且子进程的 PID、启动时间和可执行文件名仍与记录一致时清理孤立 worker。另一个仍在运行的 PiAgentUI 实例不会被处理。该检查只在启动时读取一次，不增加轮询开销。

## 工具清单

PiAgentUI 注册 MCP 工具需要知道工具名、描述和参数 schema。工具清单有两个来源：

```text
1. 插件 manifest 可选声明：mcp.servers.<server>.tools
2. PiAgentUI 缓存：userdata\.piagentui\mcp-tools
```

第三方 MCP 不要求为了 PiAgentUI 改 manifest。没有静态声明时，PiAgentUI 通过刷新工具清单连接一次 MCP server，调用 `tools/list`，再把结果写入缓存。

## 刷新规则

```text
安装、覆盖、启用或修改插件：强制刷新本次改动插件的 MCP 工具清单缓存。
停用插件：停止对应 worker、使缓存失效并重建会话，不再挂载旧工具。
手动刷新 MCP 工具清单：强制连接当前项目已启用 MCP server，并重新生成缓存。
```

工具清单刷新使用的临时 transport 也进入同一 worker 注册表；手动刷新会先关闭当前项目中对应的活动 transport，避免同一项目/plugin/server 同时保留执行连接和 schema 刷新连接。

缓存键包含项目路径、plugin ID、plugin version、manifest 内容指纹、MCP server 配置和静态工具 schema。项目路径参与刷新、失效和运行状态归属，项目级操作不会覆盖或清理其他项目的有效工具清单；当 plugin path、版本、manifest 和 MCP 配置完全一致时，新项目可以只复用已有工具 schema，不复用 worker 或项目运行状态。成功刷新后还会记录返回 schema 的内容哈希，读取时重新校验；合法的空工具清单也会作为有效缓存保留。刷新失败不会覆盖已有成功缓存；接口会返回 `success: false`、`stale` 和上游错误，不能把旧 schema 当作新版本刷新成功。

PiAgentUI 不在应用启动时连接所有 MCP。定向刷新只发生在明确的插件生命周期操作或手动刷新时，因此不会增加普通启动时间。

## Manifest

PiAgentUI 只读取标准 `mcp.servers` 结构：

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

## 超时、进度和取消

`connectionTimeoutMs` 只限制连接和初始化，默认 15 秒。工具调用使用独立的 `requestTimeoutMs`，默认 60 秒；`toolTimeouts.<tool-name>` 可以覆盖单个工具。所有超时都必须是有限正数且不超过 24 小时，不支持无限等待。`restartMaxAttempts` 必须是 0 到 10 的整数。

MCP 标准 `notifications/progress` 会通过 Pi 的 `tool_execution_update` 进入界面，活动工具显示 `Running`、elapsed time、progress 和 message。用户停止生成时，AbortSignal 会让 MCP SDK 发送 `notifications/cancelled`，界面显示 `Cancelling`。服务端若忽略取消通知，PiAgentUI 无法证明后台任务已经停止，因此超时和取消错误会明确写出“已发送取消，后台状态未知/未确认终止”，不会假装任务已停止。

错误分为：

```text
MCP client timed out：客户端等待超时，已发送取消，后台状态未知。
MCP worker exited：transport/worker 在请求中退出。
MCP tool cancelled：用户或上层 AbortSignal 取消，服务端终止未确认。
MCP tool returned a business error：MCP 返回 isError=true，并保留脱敏后的上游文本。
MCP tool failed：其他协议或上游错误，并保留脱敏后的原始错误文本。
```

worker 意外退出后不会后台无限重启，也不会重放可能有副作用的工具调用。下次真实调用才按 `restartMaxAttempts` 和 `restartBackoffMs` 做有限、指数退避的惰性重连；一次工具成功后清零该 server 在当前会话的失败计数。

## 敏感参数

工具 input schema 可标记敏感字段：

```json
{
  "type": "string",
  "x-piagentui-sensitive": true
}
```

界面、MCP 进度、结果、错误和受控 stderr 使用固定 `[REDACTED]`，不显示秘密长度。最终 assistant tool call 在会话落盘前会把标记字段替换为仅当前会话内存有效的 `piagentui-secret://...` 引用，执行时临时 hydrate。服务重启后引用失效，重试必须重新提供秘密，不会从普通历史参数恢复明文。

`x-piagentui-sensitive` 适合本轮用户直接输入但不应落盘的敏感参数。需要重复使用的外部秘密必须走 `SecretRef` 与 Secret Broker，不能把明文写进 MCP manifest、插件配置或工具参数。完整规则见 `secrets.md`。

声明 `secrets.permissions` 的 stdio worker 只在真实启动时获得内存态 Broker 身份；普通 worker 不获得相关环境变量。主进程中的外部 Provider 凭据不会继承到普通 MCP worker，也不允许通过 `mcp.servers.<server>.env` 显式写回保留字段。Broker 解析出的值会在 lease 存续期间动态加入当前 runtime 的结果与 stderr 脱敏集合，release 或自动过期后移除。本地保险库和 Docker Secrets 的完整规则见 `secrets.md`。

模型供应商已经收到的请求、第三方 MCP server 自己绕过 Broker 写出的日志，以及绕过 schema 和 SecretRef 契约的插件私有持久化不属于平台能够反向清除的范围。

凭据使用采用统一弹窗：锁定的本地保险库在该弹窗输入主密码并允许，已解锁时只需允许。授权按宿主当前 Agent 任务、plugin/runtime、完整 SecretRef 和 action 限定，并覆盖该凭据的账号及秘密值；每次消费仍使用独立 nonce 和短期 lease。宿主把任务标识放入 `_meta.piagentuiSecretTaskId`，不写入模型工具参数，任务结束或取消立即撤销。非浏览器操作不要求网站；浏览器输入额外绑定当前页面或 iframe 的真实 HTTP(S) origin。工作流使用子任务，完成、失败、取消和暂停后关闭，恢复时重新授权。未适配任务标识的 worker 保持单次使用确认。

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

MCP 工具在 PiAgentUI 运行时注册为：

```text
mcp__<plugin-id>__<server-name>__<tool-name>
```

只有存在工具清单的 MCP server 才会挂载 MCP bridge。没有工具清单时，不注册占位工具，也不为了探测而拖慢会话启动；需要工具清单时走“刷新 MCP 工具清单”入口，由刷新流程单独连接一次 MCP server 并写入缓存。

## MCP 结果限制

自定义 MCP 工具的结果会在加入当前模型上下文前进行限制：

- 单个结果默认最多 50 KiB。
- 同一活动轮次共享一个按模型上下文窗口计算的预算，最低 16 KiB，最高 128 KiB。
- 每轮开始时重置预算。Pi 内置的 `bash`、`read`、`grep`、`ls` 仍使用 Pi 自己的结果限制。
- 结果超过单结果或轮次预算时，返回可读摘要和完整结果路径。完整的脱敏 JSON 写入当前项目的 `.pi/tmp/mcp-results/`。
- 模型需要细节时可以对该路径调用 `read`。文件使用原子写入，超过 7 天的结果文件会被清理。
- 返回给模型的内容不会包含原始大文本或大体积结构化内容。敏感值会在生成模型结果和文件前统一脱敏。

这项限制保护的是尚未形成最终答复的当前活动轮次；它不改写已完成的历史，也不参与界面上的过程/结果分区。

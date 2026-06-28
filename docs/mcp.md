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

## 工具清单

PiAgentUI 注册 MCP 工具需要知道工具名、描述和参数 schema。工具清单有两个来源：

```text
1. 插件 manifest 可选声明：mcp.servers.<server>.tools
2. PiAgentUI 缓存：userdata\.piagentui\mcp-tools
```

第三方 MCP 不要求为了 PiAgentUI 改 manifest。没有静态声明时，PiAgentUI 通过刷新工具清单连接一次 MCP server，调用 `tools/list`，再把结果写入缓存。

## 刷新规则

```text
保存并重载插件：只为本次改动插件补齐缺失的 MCP 工具清单缓存。
手动刷新 MCP 工具清单：强制连接当前项目已启用 MCP server，并重新生成缓存。
```

缓存已存在时，普通保存不会重新探测，避免慢 MCP server 拖慢插件配置保存。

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
        "cwd": "."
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

## 工具名

MCP 工具在 PiAgentUI 运行时注册为：

```text
mcp__<plugin-id>__<server-name>__<tool-name>
```

只有存在工具清单的 MCP server 才会挂载 MCP bridge。没有工具清单时，不注册占位工具，也不为了探测而拖慢会话启动；需要工具清单时走“刷新 MCP 工具清单”入口，由刷新流程单独连接一次 MCP server 并写入缓存。

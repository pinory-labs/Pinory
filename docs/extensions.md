# 插件

PiAgentUI 的插件规则是：目录存在不等于加载，只有启用清单里的插件才会加载。

## 插件位置

内置插件：

```text
resources\extensions
```

用户全局插件：

```text
userdata\.pi\agent\extensions
```

项目插件：

```text
<cwd>\.pi\extensions
```

## 加载语义

PiAgentUI 接管插件加载：

```text
目录里存在 != 自动加载
启用清单里存在 = 才加载
```

禁用插件时，应做到：

```text
不 import
不进内存
不注册工具
不执行 hook
```

启用插件时，PiAgentUI 把启用路径传给会话运行环境。

## 启用状态

插件启用应区分：

- 全局启用：不管打开哪个项目都加载插件。
- 项目启用：打开该项目时加载插件。

如果一个后台任务属于项目 B，那么任务执行时应按项目 B 的插件启用状态加载，而不是按当前前台项目 A。
channel 插件同样按项目上下文运行。外部平台消息进入插件后，插件必须明确使用对应项目的 cwd、项目会话 id，或自己为该项目创建会话，不能依赖 Web 当前选中的项目。

内置 `pi-channels` 是通道插件，统一承载微信、飞书等外部消息入口。当前已实现微信 iLink 官方通道和飞书开放平台通道。

微信通过插件自带配置面板做扫码绑定，微信凭据和轮询状态写入：

```text
<cwd>\.pi\data\pi-channels\wechat
```

飞书通过插件自带配置面板做扫码绑定。扫码后会为当前项目写入飞书 App ID、App Secret，并默认使用 WebSocket 长连接监听消息。token 缓存、扫码会话和运行记录写入：

```text
<cwd>\.pi\data\pi-channels\feishu
```

插件启用并重载后才会监听对应 channel。禁用时不轮询、不监听端口、不连接外部平台、不启动回复 worker。不同 channel 在同一项目内使用各自的会话空间和数据子目录。当前版本提供微信和飞书文本消息闭环：不同项目使用各自的绑定凭据、监听状态和回复会话。

群聊由插件配置控制：

```text
<channel>.groupPolicy       ignore / notice / reply
<channel>.groupSessionMode  group / group-user
<channel>.allowedGroups     一行或逗号分隔；留空表示所有群
```

`ignore` 不处理群聊；`notice` 只回复未启用提示；`reply` 允许群聊进入项目助手。`group` 表示整个群共用一个会话，`group-user` 表示同一个群里每个发言人独立会话。

媒体消息按平台能力处理：微信语音如果带转文字内容，会作为文字消息进入助手；微信图片、语音、文件、视频会按 iLink 消息里的 CDN 参数下载密文并用 AES-128-ECB 解密，成功后保存到：

```text
<cwd>\.pi\data\pi-channels\wechat\media
```

飞书图片、文件、音频、视频会优先下载到：

```text
<cwd>\.pi\data\pi-channels\feishu\media
```

下载成功时，本地路径会作为消息上下文交给助手；下载失败时记录失败原因并继续处理可用文本。飞书默认使用 WebSocket，不需要用户手动配置公网回调；Webhook 只作为高级备用方式，当前支持未加密事件回调。如果飞书应用开启了 Encrypt Key，需要后续补解密。OpenClaw hook relay 不接入，后续如需兼容 hook 插件，再按插件边界单独设计。

## 插件配置

插件开关和轻配置放：

```text
settings.json
```

配置结构统一使用：

```json
{
  "plugins": {
    "entries": {
      "<plugin-id>": {
        "enabled": true,
        "config": {}
      }
    }
  }
}
```

`enabled` 只表示这个作用域是否启用插件；插件自己的配置项放进 `config`。

PiAgentUI 支持插件根目录声明：

```text
plugin.json
openclaw.plugin.json
```

优先读取 `plugin.json`；没有时读取 `openclaw.plugin.json`。Manifest 里的 `configSchema` 用来生成插件配置表单，`uiHints` 用来显示字段名、说明、占位符、敏感字段等。

插件可以通过 `skills` 声明附带 Skill 目录。路径相对插件根目录，只有插件启用后才加载。

插件可以通过 `configPanel` 声明自带配置面板。PiAgentUI 只负责把面板放进插件详情页，并为面板提供一个受管 RPC 入口；具体按钮、扫码、轮询、状态展示都由插件自己的面板实现。

```json
{
  "configPanel": {
    "entry": "./panel/index.html",
    "rpcEntry": "./panel/rpc.ts",
    "height": 244
  }
}
```

`entry` 和 `rpcEntry` 必须位于插件根目录内。面板 HTML 负责交互；RPC 入口运行时会收到项目目录、插件目录、项目数据目录、method 和 payload。传统 `configSchema + uiHints` 自动表单仍然保留，适合简单字段；`configPanel` 只是复杂配置能力的扩充。

插件可以通过 `mcp.servers` 声明 MCP server。PiAgentUI 只读取这一种结构，不另建 `mcpServers` 等自定义字段：

```json
{
  "mcp": {
    "servers": {
      "memory": {
        "transport": "stdio",
        "command": "node",
        "args": ["server.js"]
      }
    }
  }
}
```

当前支持的 MCP transport：

```text
stdio
sse
streamable-http
```

MCP 也遵循插件加载语义。插件未启用时，不启动 MCP 进程，不连接 HTTP/SSE，不拉取工具列表，也不注册任何 MCP 工具。插件启用并重载会话后，MCP 工具只从缓存注册，真正执行工具时才连接 MCP server。工具调用后默认空闲 3 分钟关闭；会话销毁或重载时立即关闭。MCP 工具注册为：

```text
mcp__<plugin-id>__<server-name>__<tool-name>
```

纯 MCP 插件可以只有 `plugin.json`，不要求一定有 `index.ts` 或 `index.js`。有脚本入口的插件仍按普通插件加载；只有 MCP 声明的插件只会通过 MCP bridge 注册工具。

配置按三层计算：

```text
系统默认：plugin.json 的 configSchema.default
全局覆盖：userdata\.pi\agent\settings.json
项目覆盖：<cwd>\.pi\settings.json
```

最终生效值：

```text
系统默认 + 全局覆盖 + 项目覆盖
```

保存时只写差异：

```text
全局配置只保存相对系统默认的差异
项目配置只保存相对“系统默认 + 全局覆盖”的差异
```

因此配置项恢复到父层相同值时，会从当前作用域的 `config` 中移除。

## 本地导入

插件管理器支持导入：

```text
plugin.json 插件目录
openclaw.plugin.json 插件目录
单文件 .ts 或 .js 插件
```

全局导入目标：

```text
userdata\.pi\agent\extensions\<plugin-id>
```

项目导入目标：

```text
<cwd>\.pi\extensions\<plugin-id>
```

如果来源是 OpenClaw 插件，导入时会转换为 `plugin.json`。`mcp.servers` 会保留并按 PiAgentUI 的插件启用规则加载；OpenClaw runtime hook、provider、channel 暂不直接接管。channel 以后按 PiAgentUI 插件能力单独设计，不提前在 core 里放空服务。

内容型数据放：

```text
<cwd>\.pi\data\<plugin-name>
```

真正跨项目的登记表才放：

```text
userdata\.pi\agent\data\<plugin-name>
```

## 插件依赖

PiAgentUI 根目录 `node_modules` 只属于程序主体。用户插件不要把依赖安装到根目录。

依赖解析优先级：

```text
插件自己的 node_modules
> 项目 .pi\node_modules
> 用户全局 userdata\.pi\agent\node_modules
> PiAgentUI 根目录 node_modules
```

安装原则：

```text
1. 插件必须声明依赖和版本。
2. 先检查上级是否已有兼容依赖。
3. 兼容就复用，不兼容就装到插件自己的 node_modules。
4. 原生二进制、强版本、容易冲突的依赖优先插件自带。
5. 禁止为了用户插件修改 PiAgentUI 根目录 node_modules。
```

## 内置插件应用

插件需要独立应用时，放：

```text
resources\apps\<app-name>
```

例如 MemPalace 的应用环境放：

```text
resources\apps\mempalace
```

插件运行数据仍然放项目或用户数据目录，不放 `resources`。

## 启用后重载

插件启用或禁用后，应保存并重载当前运行 session。已经加载的插件不会靠 UI 勾选自动从内存中消失，必须重建运行环境。

插件配置保存后同样需要重载。因为禁用插件应做到不 import、不注册工具，启用和配置都必须在新的运行环境里生效。

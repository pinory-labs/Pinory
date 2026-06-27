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

插件启用并重载后才会监听对应 channel。禁用时不动态加载、不轮询、不监听端口、不连接外部平台、不启动回复 worker。channel 的监听单例由 PiAgentUI 内部项目级 supervisor 管理，具体边界见 `background-services.md`；这不是公开插件 manifest 字段。不同 channel 在同一项目内使用各自的会话空间和数据子目录。当前版本提供微信和飞书文本消息闭环：不同项目使用各自的绑定凭据、监听状态和回复会话。

channel 监听是项目级单例，不按 Web 当前会话重复启动，也不会因为 Web 会话空闲销毁而停止。保存并重载、项目删除或应用退出会停止对应监听；同一项目的同一 channel 只能保留一个监听实例。消息进入处理前会先做原子占用，避免外部平台回放或短时间重载造成重复回复。

channel 回复不使用 Web 输入框当前选择的模型。收到外部消息后，回复路径会按对应项目 cwd 启动 PiAgentUI 项目会话，因此项目提示词、插件、Skill、MCP 和目录限制都与 Web 项目会话一致。回复 worker 不作为 channel 常驻服务预热；按需启动后由原有 idle 机制退出，插件停用、保存并重载、项目删除或应用退出时会主动清理。未配置 channel 模型时，使用 `userdata\.pi\agent\settings.json` 里的 `defaultProvider` / `defaultModel`；配置了 `<channel>.model.primary` 后，worker 会在该项目会话里切换到指定 `provider/model`，主力模型失败时再按 `<channel>.model.fallbacks` 里的备用模型顺序重试。同一个项目里微信和飞书各自使用独立会话空间；同一外部联系人或群聊会复用自己的 channel session。

channel 支持外部消息内的轻量控制命令：`/new` 为当前联系人或群聊开启新的 channel 会话轮次；`/reset` 清空当前 channel 会话内容但不更换会话身份，下一条消息仍从同一个 channel 会话 ID 重新开始；`/stop` 等同 Web 的停止按钮，只中断当前 agent 回复，不停止微信或飞书监听；`/compact` 总结压缩当前 channel 会话；`/help` 返回可用命令。`/new` 的轮次状态写入对应通道数据目录的 `session-state.json`。

channel 收到一条通过路由的有效消息后，会在对应数据目录写入 `notification-target.json`，记录该通道当前可通知对象。pi-tasks 保存“只提醒”任务时会把指定 channel 的目标固定到任务里；到点后只发送到这个快照目标。指定通道没有固定目标时只写任务运行记录，不启动新的监听或回复 worker，也不会改投其它 channel。

插件页里的 channel 配置按通道分组显示。切换微信 / 飞书配置面板时，下方配置项同步切换到对应通道；保存仍走插件页的“保存并重载”。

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

自定义配置面板如果修改了插件私有状态，例如凭据、绑定关系、缓存、外部平台连接状态，应通过统一宿主协议通知 PiAgentUI：

```js
window.parent.postMessage({
  type: "piagentui:extension-config-dirty",
  path
}, location.origin);
```

宿主只把它理解为“当前插件面板有外部状态变更，需要允许保存并重载”，不关心面板内部修改了什么。面板 RPC 也可以返回 `{ "host": { "needsReload": true } }`，由面板脚本统一转成上面的宿主通知。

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

如果来源是 OpenClaw 插件，导入时会转换为 `plugin.json`。`mcp.servers` 会保留并按 PiAgentUI 的插件启用规则加载；OpenClaw runtime hook、provider 和自定义生命周期暂不直接接管。channel 只借鉴 OpenClaw 的 channel gateway 思路：项目级启动、明确 stop、消息进入统一项目会话路径；不会直接加载完整 OpenClaw channel runtime。

内容型数据放：

```text
<cwd>\.pi\data\<plugin-name>
```

真正跨项目的登记表才放：

```text
userdata\.pi\agent\data\<plugin-name>
```

## OpenClaw 兼容边界

PiAgentUI 对 OpenClaw 的目标是“迁移兼容”，不是完整复刻 OpenClaw runtime。大多数静态资源类插件、Skill、配置型插件和 MCP 类插件应能通过导入迁移后使用。

可以兼容的范围：

- `plugin.json` 插件目录。
- `openclaw.plugin.json` 插件目录，导入时转换为 `plugin.json`。
- 单独的 `SKILL.md` 或包含 `SKILL.md` 的 Skill 目录。
- OpenClaw `workspace/skills/...` 只作为导入来源，导入后迁移到 PiAgentUI 的 Skill 目录规则。
- 插件 manifest 的 `configSchema`、`uiHints`、`skills`。
- 插件 manifest 的 `mcp.servers`，按 PiAgentUI 的插件启用和 MCP 懒加载规则运行。

不承诺原样兼容的范围：

- OpenClaw runtime hook。
- OpenClaw provider 注册。
- OpenClaw channel 插件 API 的完整运行时。
- OpenClaw 安装管理、权限策略和运行时上下文。
- 依赖 OpenClaw 特有 `registerChannel`、hook relay、provider API 或完整 gateway runtime 的插件。

这些复杂插件需要迁移成 PiAgentUI 插件，或只保留其中能按 PiAgentUI 规则表达的 manifest、MCP、Skill、配置和简单 channel adapter 部分。导入工具会尽量转换目录和 manifest，但不会为了兼容 OpenClaw 而运行时扫描 OpenClaw 原目录，也不会破坏 PiAgentUI 的轻量启动和按需加载规则。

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

插件需要自带可执行依赖或离线程序时，放在插件自己的目录下：

```text
resources\extensions\<plugin-id>\vendor
```

例如 MemPalace 的内置可执行依赖放：

```text
resources\extensions\mempalace\vendor
```

插件运行数据仍然放项目或用户数据目录，不放 `resources`。

## 启用后重载

插件启用或禁用后，应保存并重载当前运行 session。已经加载的插件不会靠 UI 勾选自动从内存中消失，必须重建运行环境。

插件配置保存后同样需要重载。因为禁用插件应做到不 import、不注册工具，启用和配置都必须在新的运行环境里生效。

## 知识库插件

内置 `pi-knowledge` 是系统插件，不是核心常驻能力。插件未启用时不加载、不扫描、不注册工具、不做自动检索。

默认知识源目录：

```text
<project>\Knowledge
```

支持子目录。索引缓存写入：

```text
<project>\.pi\data\pi-knowledge
```

知识库只管理索引缓存，不接管源文件。用户继续按普通文件夹维护知识源；索引可以用插件面板、`/knowledge-index` 或 `/knowledge-rebuild` 更新。

更多说明见 `docs/knowledge.md`。

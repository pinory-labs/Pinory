# 架构

PiAgentUI 是一套轻量的 agent 外壳。它把底层会话运行能力作为依赖接入，但对外只暴露 PiAgentUI 自己的项目、会话、模型、插件和任务模型。

## 组成

```text
app\ui       前端界面，负责三栏布局、聊天、项目、模型、插件、任务设置
app\core     后台运行核心，负责项目、会话、资源、模型、插件、任务、MCP
app\server   HTTP API 适配层，负责路由、请求解析、响应返回、文件预览
resources    PiAgentUI 内置默认资源，随 core 一起提供运行默认值
userdata     用户配置、会话、项目、插件数据
runtime      绿色运行时，例如 node / git / python
```

PiAgentUI 按“核心 + 适配器 + 前端”设计：

```text
后台核心：app\core + resources，负责真实运行能力
接口适配：app\server、未来 app\tui，负责把不同入口接到 core
前端界面：app\ui，以及以后可能出现的桌面壳、手机壳
```

Web 前台不是唯一入口，只是后台核心的一个客户端。TUI 也应该接入同一套 core 能力，不应该绕开会话运行通道。

## 端口

```text
前端：http://0.0.0.0:30142
后端：http://0.0.0.0:30143
```

前端开发服务只负责页面。所有真实数据和会话操作都走后端。

本机访问 `127.0.0.1` / `localhost` 默认绕过登录。非本机访问由 `userdata\.pi\agent\web-auth.json` 控制，`mode` 支持 `none`、`token`、`password` 三种。开发模式下 Vite 代理必须带 `X-Forwarded-For`，后端优先用这个地址判断是否本机请求。

## 启动加载

后端必须先完成 HTTP 监听，再加载较重的 PiAgent 运行时模块。`@earendil-works/pi-coding-agent`、`@earendil-works/pi-ai`、会话 RPC、session reader 和资源合成属于聊天常用核心，监听后会延迟很短时间在后台预热；用户真正发起聊天或读取会话时复用同一份加载结果。

低频能力保持按需加载，例如 DOCX 预览只在打开 DOCX 文件时加载 `mammoth`。管理接口、认证状态、项目列表、普通 bootstrap 和静态页面不应该因为 PiAgent 核心导入而阻塞首屏。

目录限制是防止 agent 乱访问项目外文件的运行约束，不是用户账号权限。设置保存在当前项目：

```text
<cwd>\.pi\settings.json
piagentui.directoryRestriction
```

`unrestricted` 表示不追加目录边界；`project` 表示本项目所有会话、任务和 channel 后台回复都应只操作该项目目录及其子目录。这个限制不是操作系统级沙箱，但 PiAgentUI 会做三层约束：运行时追加目录边界提示；文件类工具 `read`、`write`、`edit`、`grep`、`find`、`ls` 在执行前拒绝项目外路径；`bash` 在工具调用和直接执行通道里拒绝明显的项目外绝对路径、主目录引用和 `..` 路径跳转。channel 回复 worker 会启动同一套 PiAgentUI 项目会话，目录 guard 和运行提示按该项目资源策略生效。人工在界面里导入插件或 skill 属于用户主动管理操作，不受这个开关拦截。

## 会话运行通道

PiAgentUI 只保留一套当前会话运行通道：

```text
POST /api/agent/new
GET  /api/agent/:id
POST /api/agent/:id
GET  /api/agent/:id/events
```

聊天、引导、停止、总结、模型切换、思考等级、工具预设、从这里编辑、分叉，都必须通过当前会话运行通道完成。

不要再增加隐藏的全局 client，也不要在管理接口里偷偷创建会话。

## 管理接口

管理接口只负责读取或修改配置、项目、文件、模型、任务等状态：

```text
GET    /api/bootstrap
GET    /api/projects
POST   /api/projects
GET    /api/sessions
GET    /api/sessions/:id/context
GET    /api/models-config
POST   /api/models-config/provider
GET    /api/resources
PATCH  /api/extensions
GET    /api/tasks-config
PATCH  /api/tasks-config
```

管理接口不应该直接触发模型回复。

## Channel 边界

当前方向：Web 前端独立于 core，通过 HTTP/API 接入 core。channel 是项目级外部消息入口运行能力，负责会话空间、去重、运行记录、媒体落盘和外部平台投递；微信、飞书、HTTP webhook 等具体平台连接由系统插件实现。server 只提供轻量 channel supervisor，根据项目插件启用状态启动或停止监听，不接管普通会话资源加载。

内置 `pi-channels` 是系统 channel 插件，一个项目可以同时绑定多个 channel。每个 channel 共享同一个项目运行环境，但使用独立会话空间和数据子目录，例如：

```text
<cwd>\.pi\data\pi-channels\wechat
<cwd>\.pi\data\pi-channels\feishu
```

channel 插件必须绑定明确的项目上下文。外部消息投递时必须带项目 cwd、项目会话 id 或由插件明确创建项目会话，不能依赖 Web 当前选中的项目。插件未启用时，不动态加载、不监听、不连接外部平台。PiAgentUI 不接管 PiAgent 原生 hook。

channel 后台回复不读取 Web 当前模型下拉框。收到外部消息后，回复路径会按对应项目 cwd 启动同一套 PiAgentUI 项目会话，所以提示词、插件、Skill、MCP、目录限制和 Web 项目会话一致。回复 worker 不作为 channel 常驻后台服务预热；插件停用、项目删除、保存并重载或应用退出时会停止监听并清理已有回复 worker。没有显式 channel 模型配置时，使用 `userdata\.pi\agent\settings.json` 的 `defaultProvider` / `defaultModel`。如果插件配置了 channel 主力模型和备用模型，worker 会在项目会话里切换到指定模型；主力模型失败后按备用模型顺序重试。

channel 命令在进入模型前处理，不写入普通对话提示词。`/new` 通过通道数据目录的 `session-state.json` 为当前参与者切换会话轮次；`/reset` 删除当前参与者对应的 channel 会话文件并清理路径缓存，但保持同一个 channel 会话身份；`/stop` 只停止当前回复 worker，不停止监听服务；`/compact` 复用同一 worker 协议执行当前 channel 会话总结。

扫码绑定、状态检查、凭据测试这类复杂配置交互通过插件自带 `configPanel` 实现。HTTP server 只提供面板容器和受管 RPC 通道，不把微信、飞书等具体平台 API 写进 server；简单配置仍走 `configSchema + uiHints` 自动表单。微信平台连接在插件里轮询 iLink；飞书平台连接在插件里启动项目级事件回调监听。

OpenClaw hook relay 指把外部消息、模型请求、工具调用和回复发送等事件转发给 OpenClaw 风格 hook，让 hook 有机会观察、改写或拦截流程。PiAgentUI 当前不接入这层 relay；channel 插件先直接完成自己的消息收发和项目路由，不把 hook 作为默认依赖。

## 资源合成

PiAgentUI 在运行时把三层资源合成为一次会话使用的配置：

```text
resources                  程序内置默认
userdata\.pi\agent         用户全局
<cwd>\.pi                  当前项目
```

最终行为以 PiAgentUI 合成后的结果为准。

## 升级边界

升级程序时可以替换：

```text
app
resources
scripts
docs
package.json
package-lock.json
```

不要覆盖：

```text
userdata
runtime
```

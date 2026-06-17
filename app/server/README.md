# PiAgentUI 后端接入说明

PiAgentUI 后端只通过 PiAgent 官方 RPC 模式接入：

```text
runtime\node\node.exe node_modules\@earendil-works\pi-coding-agent\dist\cli.js --mode rpc
```

当前默认目录：

```text
PI_CODING_AGENT_DIR=F:\PiAgentUI\userdata\.pi\agent
PI_CODING_AGENT_SESSION_DIR=F:\PiAgentUI\userdata\.pi\agent\sessions
PI_PACKAGE_DIR=F:\PiAgentUI\node_modules\@earendil-works\pi-coding-agent
```

规则：

- 不依赖任何外部旧安装目录或旧数据目录。
- 不直接改 PiAgent 本体源码。
- PiAgentUI 内置资源放 `resources`，用户数据放 `userdata`。
- PiAgentUI 接管 extension 加载清单，禁用的 extension 不交给 PiAgent 加载。
- Web 端通过 HTTP/SSE 调用本后端，本后端再调用 PiAgent RPC。
- 会话、模型、设置、插件数据都进入 `userdata`。

当前已暴露的接口：

```text
GET  /api/health
GET  /api/bootstrap
GET  /api/projects
POST /api/projects
POST /api/project-name
GET  /api/project-files
GET  /api/file-preview
GET  /api/resources
PATCH /api/extensions
GET  /api/config-summary
GET  /api/prompt-files
POST /api/active-project
GET  /api/sessions
GET  /api/state
GET  /api/session-stats
GET  /api/models
GET  /api/models-config
POST /api/models-config/provider
POST /api/models-config/fetch
POST /api/reload-agent
POST /api/model
POST /api/thinking
POST /api/steering-mode
POST /api/follow-up-mode
GET  /api/messages
GET  /api/commands
POST /api/upload
GET  /api/events
POST /api/prompt
POST /api/steer
POST /api/follow-up
POST /api/abort
POST /api/new-session
POST /api/switch-session
GET  /api/fork-messages
POST /api/fork
POST /api/clone-session
POST /api/compact
POST /api/auto-compaction
POST /api/auto-retry
POST /api/abort-retry
POST /api/session-name
POST /api/archive-session
POST /api/export-html
POST /api/stop
```

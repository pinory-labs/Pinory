# PiAgentUI 后端接口说明

`app\server` 只负责 HTTP API 适配：路由、请求解析、响应返回和面向 Web 的文件预览。
项目、会话、资源、模型、插件、任务、MCP 等运行能力放在 `app\core`，以后 TUI 也应复用 core，而不是复制一套运行逻辑。

PiAgentUI 只保留一套 PiWeb 风格的会话运行通道。

会话运行接口：

```text
POST /api/agent/new
GET  /api/agent/:id
POST /api/agent/:id
GET  /api/agent/:id/events
```

所有聊天、流式事件、模型切换、思考等级、总结、分支、从这里编辑等运行时能力，都必须通过当前会话的 `/api/agent/:id` 发送命令，不再保留隐藏的全局 PiAgent client。工具由已加载的 Skill、插件和 App 自动注册。

普通管理接口：

```text
GET    /api/health
GET    /api/bootstrap
GET    /api/projects
POST   /api/projects
POST   /api/project-name
POST   /api/active-project
POST   /api/default-cwd
POST   /api/cwd/validate
GET    /api/project-files
GET    /api/file-preview
GET    /api/file-download
GET    /api/resources
GET    /api/secrets/providers
POST   /api/secrets/provider/manage
GET    /api/secrets/pending
GET    /api/secrets/pending/:id
POST   /api/secrets/pending/:id/confirm
POST   /api/secrets/pending/:id/deny
PATCH  /api/extensions
GET    /api/skills
PATCH  /api/skills
POST   /api/skills/search
POST   /api/skills/install
GET    /api/config-summary
GET    /api/prompt-files
POST   /api/plugin-api
GET    /api/sessions
GET    /api/sessions/:id
GET    /api/sessions/:id/context
PATCH  /api/sessions/:id
DELETE /api/sessions/:id
GET    /api/sessions/:id/export
GET    /api/models
GET    /api/models-config
POST   /api/models-config/provider
DELETE /api/models-config/provider
POST   /api/models-config/capabilities
POST   /api/models-config/fetch
POST   /api/models-config/test
POST   /api/upload
POST   /api/upload-temp
GET    /api/extensions/ui-panel
GET    /api/extensions/ui-panel/:projectId/:sessionId/:pluginId/:panelId/*
GET    /api/extensions/ui-panel/runtime
GET    /api/extensions/ui-panel/media
POST   /api/extensions/ui-panel/action
GET|POST /api/extensions/ui-runtime/:projectId/:sessionId/:pluginId/:panelId/*
```

`DELETE /api/models-config/provider` 接收 JSON `{ "name": "Provider ID" }`，按已保存的 Provider ID 删除供应商及其下全部聊天模型和模型覆盖配置，返回 `{ config, updateScope }`。使用该供应商的会话在安全边界更新，其它供应商的会话保留。独立功能模型和额外配置字段保留。模型能力模式、目录缓存、默认用途与测试契约见 [模型配置](../../docs/model-configuration.md)。

凭据接口均沿用 Web 认证，并使用 `no-store`。`GET /api/secrets/pending/:id?projectId=...` 返回请求及 Provider 的 `requiresUnlock`、可用凭据名称，不返回秘密值；确认接口接收 `{ projectId, password? }`，锁定时先解锁再授权，主密码错误保留待确认项。私有 `/api/_secret-broker/request|consume|release|task/start|task/end` 仅接受真实 loopback TCP 连接及 runtime token；任务结束同时撤销授权、待确认项和 lease，不能通过 Web 登录凭据访问这些端点。完整契约见 `docs/secrets.md`。

右侧插件面板接口属于管理/UI 通道，不属于 Agent 会话运行通道。它们必须经过统一 API 认证，并验证插件启用状态及 project/session 归属。HTML、静态资产、runtime HTTP、session action 和二进制媒体分开传输；媒体响应使用文件流和 `no-store`，禁止通过 JSON 返回截图 Base64。调用这些接口不得创建 Agent session、调用模型或写聊天历史。

规则：

- 不启动隐藏的全局 PiAgent 会话。
- 打开页面和健康检查不创建会话，不改变 cwd。
- 运行时状态只来自当前 session。
- 模型、插件、任务配置变更后销毁当前运行 session，下次按新配置重新启动。
- 用户数据放在 `userdata`，内置资源放在 `resources`，不修改 PiAgent 本体。
- 插件专属能力必须通过 `POST /api/plugin-api` 调用插件在 `plugin.json.serverApis` 声明的入口；`app\server` 不新增插件专属路由，`app\core` 不 import 具体插件实现。

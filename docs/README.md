# Pinory 文档入口

本目录提供 Pinory 的正式使用说明与扩展开发合同，也供 Agent 追溯实现细节。开发记录、测量结果和设计过程放在 `reports/`；底层依赖能力按 Pinory 的接入方式整理进专题文档。

## 优先阅读顺序

遇到 Pinory 相关问题，先从这里定位专题：

| 问题类型 | 阅读文档 |
|---|---|
| 整体架构、前后端关系、运行通道 | `architecture.md` |
| 目录、数据、资源、升级边界 | `directories.md` |
| 启动脚本、端口、绿色运行时 | `startup-runtime.md` |
| Linux / Docker 部署、容器数据目录 | `docker.md` |
| 项目助手、cwd、工作目录、文件、本轮文件改动与 Git 工作区审核 | `projects.md` |
| 会话、分叉、从这里编辑、总结标记、分页 | `sessions.md` |
| 发送消息、流式输出、本轮计划、工具事件、滚动体验 | `chat-flow.md` |
| App 安装、UI Bridge、配置、RPC、后台服务与开发示例 | [apps.md](apps.md) |
| Pi 依赖版本、运行时 API、生命周期与升级契约 | `pi-runtime.md` |
| 模型供应商、模型列表、思考等级、兼容项 | `models.md` |
| SYSTEM / AGENTS / APPEND_SYSTEM 合成规则 | `prompts.md` |
| skill / prompt / theme 资源层级 | `resources.md` |
| 插件安装、启用、配置和共享宿主运行合同 | [plugin-management.md](plugin-management.md) |
| 扩展全局/项目/系统数据、路径 SDK 与边界 | [plugin-data-scopes.md](plugin-data-scopes.md) |
| OpenClaw 商店、SkillHub / ClawHub 搜索、迁移安装 | `plugin-stores.md` |
| MCP 工具、工具清单缓存、按需连接 | `mcp.md` |
| AI 操作权限、批准/拒绝、授权范围、执行隔离、运行成本 | `security.md` |
| 内置浏览器、Chrome/指纹浏览器配置、任务画面、接管、Linux 显示 | `browser.md` |
| 发送栏 Skill/能力选择、插件三态、MCP schema 延迟加载 | `capability-loading.md` |
| SecretRef、Secret Broker、外部秘密 Provider | `secrets.md` |
| 长期记忆、MemPalace、全局/项目记忆 | `memory.md` |
| 任务、心跳、梦境、后台执行、结果反馈 | `tasks.md` |
| Pinory 和底层默认行为差异 | `compatibility.md` |

## 插件相关阅读顺序

插件主题容易拆散，按下面顺序读：

```text
plugin-management.md       插件主规则：级别、启用、配置、生命周期、依赖、OpenClaw 兼容
plugin-data-scopes.md      插件数据主规则：全局/项目作用域、默认读写、合并、删除和审计
plugin-stores.md           OpenClaw 商店、SkillHub / ClawHub 搜索和迁移安装
mcp.md                     MCP 声明、缓存、按需连接和关闭规则
secrets.md                 SecretRef 权限、用户确认、Broker 和 Provider 规则
```

任务主题直接读 `tasks.md`；记忆相关直接读 `memory.md`。不再保留单独的旧扩展指南、旧任务指南或单独后台服务文档。

## 扩展开发阅读顺序

1. [architecture.md](architecture.md)：宿主与业务扩展的边界。
2. [apps.md](apps.md) 或 [plugin-management.md](plugin-management.md)：目录、清单、配置和接入示例。
3. [plugin-data-scopes.md](plugin-data-scopes.md)、[directory-access.md](directory-access.md)、[security.md](security.md)：数据路径与授权约束。
4. [pi-runtime.md](pi-runtime.md)、[capability-loading.md](capability-loading.md)、[mcp.md](mcp.md)：Agent 工具、Skill 和运行环境。

任务 App 的使用和数据说明见 [tasks.md](tasks.md)，完整源码示例位于 `resources/apps/pinory-tasks/`。

## 文档原则

- 先描述 Pinory 对用户暴露的能力，再说明底层如何实现。
- 用户数据只看 `userdata` 和项目 `.pi`，程序内置资源只看 `resources`。
- 不把底层原始文档当作用户使用说明。
- 如果专题文档和旧说明冲突，以本目录下的专题文档为准。
- 涉及用户可见行为、会话流、媒体处理、模型能力、插件边界或部署约束的代码改动，必须同步维护 `docs/` 下对应专题文档。

## 当前核心约定

- Pinory 是多项目助手，不是多 agent。项目边界由 cwd 决定。
- 项目助手名称由 Pinory 管理，运行时追加身份提示，不写入项目规则文件。
- 插件目录存在不等于加载；只有 Pinory 启用清单里的插件才会加载。
- 会话总结标记必须显示在原始会话里发生总结的位置，不允许额外在底部补一条。
- 聊天、流式事件、分叉、编辑、总结、模型切换都走同一套当前会话运行通道。

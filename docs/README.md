# PiAgentUI 文档入口

本文档目录只描述 PiAgentUI 的能力边界。底层依赖能力已经按 PiAgentUI 的包装方式整理进各专题文档，不单独维护一套底层项目文档。

## 优先阅读顺序

遇到 PiAgentUI 相关问题，先从这里定位专题：

| 问题类型 | 阅读文档 |
|---|---|
| 整体架构、前后端关系、运行通道 | `architecture.md` |
| 目录、数据、资源、升级边界 | `directories.md` |
| 启动脚本、端口、绿色运行时 | `startup-runtime.md` |
| Linux / Docker 部署、容器数据目录 | `docker.md` |
| 项目助手、cwd、项目级配置 | `projects.md` |
| 会话、分叉、从这里编辑、总结标记、分页 | `sessions.md` |
| 发送消息、流式输出、工具事件、滚动体验 | `chat-flow.md` |
| 模型供应商、模型列表、思考等级、兼容项 | `models.md` |
| SYSTEM / AGENTS / APPEND_SYSTEM 合成规则 | `prompts.md` |
| skill / prompt / theme 资源层级 | `resources.md` |
| 插件加载、启用、依赖、数据目录 | `extensions.md` |
| OpenClaw 商店、SkillHub / ClawHub 搜索、迁移安装 | `plugin-stores.md` |
| 后台服务宿主、常驻监听、按需后台资源 | `background-services.md` |
| MCP 工具、工具清单缓存、按需连接 | `mcp.md` |
| 长期记忆、MemPalace、全局/项目记忆 | `memory.md` |
| 任务、心跳、梦境、后台执行、结果反馈 | `tasks.md` |
| PiAgentUI 和底层默认行为差异 | `compatibility.md` |

## 插件相关阅读顺序

插件主题容易拆散，按下面顺序读：

```text
extensions.md              插件运行边界、启用规则、配置合并、依赖、内置插件
plugin-management.md       插件管理器边界、系统/全局/项目插件、OpenClaw 兼容边界
plugin-stores.md           OpenClaw 商店、SkillHub / ClawHub 搜索和迁移安装
background-services.md     少数内置常驻服务的用户调用和注册规则
mcp.md                     MCP 声明、缓存、按需连接和关闭规则
```

任务主题直接读 `tasks.md`；记忆相关直接读 `memory.md`。不再保留单独的旧扩展指南或旧任务指南。

## 文档原则

- 先描述 PiAgentUI 对用户暴露的能力，再说明底层如何实现。
- 用户数据只看 `userdata` 和项目 `.pi`，程序内置资源只看 `resources`。
- 不把底层原始文档当作用户使用说明。
- 如果专题文档和旧说明冲突，以本目录下的专题文档为准。

## 当前核心约定

- PiAgentUI 是多项目助手，不是多 agent。项目边界由 cwd 决定。
- 项目助手名称由 PiAgentUI 管理，运行时追加身份提示，不写入项目规则文件。
- 插件目录存在不等于加载；只有 PiAgentUI 启用清单里的插件才会加载。
- 会话总结标记必须显示在原始会话里发生总结的位置，不允许额外在底部补一条。
- 聊天、流式事件、分叉、编辑、总结、模型切换都走同一套当前会话运行通道。

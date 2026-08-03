# Pi 运行时契约

PiAgentUI 直接复用 `@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-ai`。版本在 `package.json` 精确锁定，配套包和 `typebox` 必须保持同一版本族；升级后不保留旧 API 分支。

`pi-coding-agent` 的发布包自带 `npm-shrinkwrap.json`，因此 npm 会把它锁定的 `pi-ai`、`pi-agent-core`、`pi-tui` 和传递依赖安装在包内。PiAgentUI 自身又必须直接使用 `pi-ai` 的模型运行时、流接口和类型，所以同版本 `pi-ai` 会出现根级与包内两份。不要手工删除包内副本；只有上游取消该 shrinkwrap 边界或提供稳定重导出后才能安全合并。

## 当前集成

- 模型和认证统一通过异步 `ModelRuntime` 创建，继续读取 `.pi/auth.json` 和 `.pi/models.json`。不再直接创建或兼容旧 `AuthStorage` / `ModelRegistry.create()`。
- 内置系统插件同样必须使用 `ModelRuntime`；导入契约测试会实际加载插件模块，防止主程序已升级而按需插件仍引用 Pi 已移除的命名导出。
- 会话内模型查找统一使用 `AgentSession.modelRuntime.getModel(provider, modelId)`。0.83 不再暴露旧的 `AgentSession.modelRegistry`；新建会话、发送时绑定模型和显式切换模型必须共用当前会话的 `ModelRuntime`。
- 自定义 Responses 完整性校验包装 `agent.streamFunction`。显式上游错误和取消原样保留，缺失终止事件才转换为可重试错误。
- `agent_end` 是一次低层模型运行结束，不是用户请求完成。前端、短期计划和临时媒体只在 `agent_settled` 后收尾，确保自动重试、自动总结和排队续跑期间状态连续。
- 会话总结和分支摘要复用 Pi 的有限重试策略。界面消费总结重试事件，但最终状态只以 `compaction_end` 为准。
- 顶部统计使用 Pi 的 `getSessionStats()`，覆盖完整会话以及总结、分支摘要用量；不会为统计额外调用模型。
- 思考等级支持 `max`，模型管理界面保留 Pi 当前支持的 thinking format 和已有兼容字段。
- OpenAI 兼容模型使用当前 `sessionAffinityFormat` 契约；模型管理器可选择 OpenAI、无 `session_id` 的 OpenAI 兼容模式或 OpenRouter，不保留旧 `sendSessionIdHeader` 字段。

## 0.79.1 到 0.83.0 升级审计

| Pi 变化 | PiAgentUI 处理 |
| --- | --- |
| `ModelRuntime` 统一模型、认证和动态目录 | 已改用异步运行时；模型列表读取禁止启动期联网，保持按需加载 |
| `streamFunction` 取代旧流函数入口 | Responses 完整性校验已迁移，不保留旧入口分支 |
| `agent_settled` 区分低层运行与整轮完成 | 已用于流式收尾、本轮计划和临时媒体清理，避免重试、总结或跟进期间提前结束 |
| 总结和分支摘要有限重试 | 已接入重试状态，并增加瞬时 503 后成功的回归测试 |
| 完整会话、工具、总结和分支摘要用量统计 | 顶部统计改用同一次 `get_state` 返回的权威数据，不增加请求和 Token |
| `max` 与扩展 thinking format | 模型目录、RPC、设置保存和界面均已支持 |
| `sessionAffinityFormat` 取代 `sendSessionIdHeader` | 已提供通用模型级设置，默认不强制覆盖 Pi 判断 |
| 原始供应商终止原因、DNS/连接错误重试和 Responses 提前结束修复 | 直接继承；本地 guard 只补充缺失有效终止事件的完整性校验，不覆盖明确上游错误 |
| Bash 会话环境变量与 RPC 输出事件 | 内置 Bash 自动获得会话、模型和思考等级信息；PiAgentUI 不额外启动桥接进程 |
| 大会话只解析一次、模型目录刷新移出启动路径 | 直接继承；模型列表兜底关闭创建期联网，避免拖慢服务监听 |
| 动态工具加载和工具搜索 | 暂不全局自动开启；召回和代理协议未经验证时会漏工具或破坏请求 |
| 约束采样 | PiAgentUI 自有且 Schema 固定的工具使用 `strict: prefer`；模型必须显式启用“严格工具参数”，动态 MCP 工具不继承 |
| 供应商 OAuth、凭据导出、TUI 展示增强 | 底层能力继续保留；不在 Web UI 增加当前没有工作流需求的入口 |
| TypeBox 1.3.7 与更严格流终止错误 | 已统一依赖版本并覆盖核心、UI、类型和生产构建回归 |

## 新版入口取舍

| 能力 | 当前取舍 | 原因 |
| --- | --- | --- |
| 动态工具加载 / 工具搜索 | 未全局启用 | 首轮隐藏工具后必须依赖召回器；关键词召回会漏工具，非原生延迟协议还会改变缓存前缀。这是唯一因 Agent 能力损失风险而明确暂缓的优化。 |
| Constrained Sampling | 有限启用 | `turn_plan`、图片/视频/语音能力工具和延迟工具搜索使用 JSON Schema `prefer`。模型设置中的“严格工具参数”默认关闭，确认模型和代理均支持后才按 API 写入 `compat.supportsStrictMode=true`（OpenAI/Google）或 `compat.supportsStrictTools=true`（Anthropic）；Provider 默认写入 `false`，因此未启用时仍走普通工具调用。任意 MCP schema 不自动继承，不使用 `require` 或 Grammar。该功能主要减少工具参数错误，不直接减少 Schema Token。 |
| 启动期模型目录联网刷新 | 继续关闭 | 保持服务快速监听且不依赖外网。当前模型配置与手动拉取路径不受影响，代价只是启动时不自动发现远端新模型。 |
| Pi OAuth、凭据导出和完整 Provider 扩展入口 | 不复制到 Web UI | PiAgentUI 已有模型配置和 Secret Provider/Broker；再加一套控制面会造成状态分叉，不会提升现有 Agent 能力。 |
| TUI renderer、`outputPad` 和终端交互增强 | 不接入 | PiAgentUI 使用自己的 Web 信息流，这些接口只服务 Pi TUI。 |
| Prompt cache miss notice | 不显示为聊天消息 | 只增加可观测性和界面噪音，不减少 Token；现有用量统计已覆盖缓存读。 |

## 提示词与工具

核心工具提示应只保留调用条件和必要约束。PiAgentUI 的自定义 `SYSTEM.md` 模式不消费 `promptSnippet` 和 `promptGuidelines`；工具能力与参数放在 schema `description`，无法从 schema 推导的调用条件才由扩展通过 `before_agent_start` 注入一次。

Pi 支持动态工具加载，但 PiAgentUI 不自动隐藏现有工具。只有具备可靠工具目录和召回策略的扩展才可启用：

1. 保持一个小型 loader 工具始终激活。
2. 新工具只能增量激活，不能在同一步替换活动工具集。
3. 延迟工具依赖自身 `description`，不要附加会改变系统提示词的 `promptSnippet` 或 `promptGuidelines`。
4. 自定义代理只有验证支持对应原生协议后，才能声明 `supportsToolSearch` 或 `supportsToolReferences`。

简单关键词检索容易漏掉工具，会直接损失 Agent 能力，因此不能只为了降低 Token 默认启用。

## 升级检查

升级 Pi 时至少检查：

- `ModelRuntime`、`AgentSession` 和 `streamFunction` 的公开类型变化。
- `agent_end`、`agent_settled`、总结重试和排队消息的事件顺序。
- 模型目录的思考等级、上下文窗口、输出上限和兼容字段。
- 扩展使用的 TypeBox API 是否仍受支持。
- `pnpm run check`、核心测试、UI 测试和生产构建是否全部通过。

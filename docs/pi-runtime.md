# Pi 运行时契约

PiAgentUI 直接复用 `@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-ai`。版本在 `package.json` 精确锁定，配套包和 `typebox` 必须保持同一版本族；升级后不保留旧 API 分支。

## 当前集成

- 模型和认证统一通过异步 `ModelRuntime` 创建，继续读取 `.pi/auth.json` 和 `.pi/models.json`。不再直接创建或兼容旧 `AuthStorage` / `ModelRegistry.create()`。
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
| 约束采样、供应商 OAuth、凭据导出、TUI 展示增强 | 底层模型声明可直接受益；不在 Web UI 增加当前没有工作流需求的入口 |
| TypeBox 1.3.7 与更严格流终止错误 | 已统一依赖版本并覆盖核心、UI、类型和生产构建回归 |

## 提示词与工具

核心工具提示应只保留调用条件和必要约束。工具 `description`、`promptSnippet`、`promptGuidelines` 不得重复同一规则；参数说明只描述参数行为。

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
- `npm run check`、核心测试、UI 测试和生产构建是否全部通过。

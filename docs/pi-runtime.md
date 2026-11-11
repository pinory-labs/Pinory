# Pi 运行时契约

Pinory 直接复用 `@earendil-works/pi-coding-agent`、`pi-agent-core`、`pi-ai`、`pi-mcp`、`pi-codemode` 1.4.0，TypeBox 为 1.3.27。版本在 `package.json` 与 `pnpm-lock.yaml` 精确锁定；配套包升级必须一起验证，运行时不保留旧 Pi API 分支。

`pi-coding-agent` 的发布包自带 `npm-shrinkwrap.json`；直接用 npm 安装可能形成包内副本。Pinory 使用 pnpm 12.18.0 与 `nodeLinker: hoisted`，让配套依赖共享锁定的物理包并保持 Windows 发布所需的平坦目录。不要手工删除依赖文件；安装和发布均以冻结的 pnpm 锁文件为准。

## 当前集成

- 模型和认证统一通过异步 `ModelRuntime` 创建，继续读取 `.pi/auth.json` 和 `.pi/models.json`。不再直接创建或兼容旧 `AuthStorage` / `ModelRegistry.create()`。
- 内置系统插件同样必须使用 `ModelRuntime`；导入契约测试会实际加载插件模块，防止主程序已升级而按需插件仍引用 Pi 已移除的命名导出。
- 会话内模型查找统一使用 `AgentSession.modelRuntime.getModel(provider, modelId)`；新建会话、发送时绑定模型和显式切换模型共用当前会话的 `ModelRuntime`。
- `TranscriptContext` 在 system message 中携带系统提示和工具声明。模型测试与 Responses guard 按原生结构读取，不重建旧式上下文。
- `message_update` 沿用 AgentSession SDK 的 `message` / `assistantMessageEvent`；CLI RPC 的字段精简不改变这里的 SDK 订阅。Codemode 脚本的敏感内容在 SSE 边界投影脱敏。
- `cacheWarming` 固定关闭，防止空闲时新增模型请求。无工具模式同时关闭扩展、Skills 和上下文资源，不在后台注册脚本执行能力。
- context-errors、media-references、turn-plan 和按需目录 guard 使用动态原生导入，作为具名 `extensionFactories` 交给 Pi，减少小型宿主扩展的 Jiti 冷加载成本。插件、MCP 和功能模型扩展继续按启用清单从路径加载；无工具模式在加载这些模块前返回。
- 自定义 Responses 完整性校验包装 `agent.streamFunction`。显式上游错误和取消原样保留，缺失终止事件才转换为可重试错误。
- `agent_end` 是一次低层模型运行结束，不是用户请求完成。前端、短期计划和临时媒体只在 `agent_settled` 后收尾，确保自动重试、自动总结和排队续跑期间状态连续。
- App/插件发起的 Agent 工作直接读取 `agent_settled.aborted` 判断取消；工具完成使用原生可选 `durationMs`，不再重复计算最终耗时。前端运行中的计时用于实时展示。
- 会话总结和分支摘要复用 Pi 的有限重试策略。界面消费总结重试事件，但最终状态只以 `compaction_end` 为准。
- 顶部统计使用 Pi 的 `getSessionStats()`，覆盖完整会话以及总结、分支摘要用量；不会为统计额外调用模型。
- 思考等级支持 `max`，模型管理界面保留 Pi 当前支持的 thinking format 和已有兼容字段。
- OpenAI 兼容模型使用当前 `sessionAffinityFormat` 契约；模型管理器可选择 OpenAI、无 `session_id` 的 OpenAI 兼容模式或 OpenRouter，不保留旧 `sendSessionIdHeader` 字段。

## 原生能力与宿主职责

| Pi 变化 | Pinory 处理 |
| --- | --- |
| TranscriptContext、SDK 事件与模型测试 | 使用 system message 的工具和提示；延续 `agent_settled`、重试、总结与完整用量统计 |
| 原生图片模型 | 使用 `ImageModel` / `generateImages`；现有协议注册为 Provider operation；宿主保留任务账本、去重、落盘和原会话续跑 |
| chat / image / classifier 混合目录 | 保存聊天供应商不会覆盖非聊天目录；视频、音频和 Embedding 继续使用现有宿主执行器 |
| 统一 Bash | Windows 使用 Pinory runtime 中版本化的 Bash/MSYS 环境，Linux/macOS/容器使用目标环境的 POSIX shell；目录 guard 与嵌套工具调用生效 |
| exposure 与工具搜索 | 延迟 MCP 按原生 exposure 注册，声明 namespace、aliases 和 reachesTools；英文复用 Pi BM25 / stemming，中文与准确名称保留宿主召回 |
| Codemode | 项目显式开启；复用 Pi 执行器、通过 `ctx.executeTool` 调用工具；原生裸模型访问关闭 |
| Virtual models / classifier | `pinory.modelRouting` 可注册规则型 Virtual Model；默认关闭且零额外请求。Classifier 只有配置 `enabled: true` 才在虚拟模型路由中调用，每轮会增加一次分类请求，默认不启用 |
| 缓存预热 | 宿主固定 `off`；保留普通 Provider 缓存利用 |
| 独立 pi-mcp | 延迟连接仍由宿主管理；新版协议通过官方 SDK2 的隔离适配，详情见 `mcp.md` |

扩展通过 `before_agent_start.systemPromptOptions.sections` 提供稳定的系统提示段落。事件按 `messageType` 区分：`user` 有 `prompt`；`custom` 有 `message`，不得读取不存在的 `prompt`。扩展触发轮次在工具执行后也必须保留这些段落。

缓存路由、工具声明历史、模型切换和思考等级更新使用 Pi 原生实现，不另设缓存开关。`supportsMidConvoEffort` 等原生兼容元数据及用户显式配置在适配器注册后保留；不凭模型名给未知代理开启新请求格式。启动不联网刷新目录；手动获取官方 OpenRouter 模型时，用 Pi 的 Key 专属目录处理可用范围、区域窗口和价格，通用代理仍使用其 `/models`。

正常总结使用 Pi 的序列化、生成、瞬时错误重试和提交流程，不发送旧思考全文，不设置固定 8192 输出上限，也不根据 `reserveTokens` 另造输出上限。宿主只保留最终请求计数、价格输入预算、已超限的分块恢复、空白或未完成总结保护。手动总结和恢复总结不受聊天价格预算阻断，但仍受模型物理上下文限制；物理窗口不会抬高用户设置的价格预算。

请求计数使用 Pi 原生 `fetch` / `onPayload` 扩展接口，由宿主的 `provider-input-count.ts` 调用供应商 SDK。OpenAI / Anthropic 的计数沿用 Pi 实际生成请求的地址、认证及头部，不修改生成请求；Google 无法完整计数时继续估算。未设置输入预算时不增加计数，不加载计数 SDK。SDK 原已属于 Pi 的间接依赖，宿主直接调用后显式声明相同版本，不安装另一套版本。`pi-ai` 使用官方原包，不再打补丁。

目前保留一份 `pi-coding-agent` pnpm 补丁：提供预算内总结、已超限分块恢复、空白或未完成总结保护，以及宿主目录检查使用的路径解析公开导出和 grep 结果过滤入口。补丁是提交到 Git 的依赖差异源码，`pnpm-workspace.yaml` 与锁文件共同引用 `patches/` 中的文件；pnpm 在安装时应用，运行时只加载 `node_modules` 中的包。

Pi 1.4.0 的公开手动总结会先中止当前运行；自定义总结钩子在准备失败后不会触发；直接写入公开检查点不触发总结状态和扩展回调。原生 grep 的自定义文件读取接口也不能在匹配数量达到上限之前过滤文件。因此当前仍使用这一份补丁保留完整行为，不在宿主复制 Pi 的会话调度和搜索实现。升级时先核对原生能力，已由上游提供的改动应删除。修改补丁后必须通过 pnpm 冻结安装验证，不直接编辑已安装包作为发布来源。补丁文件、`pnpm-workspace.yaml` 配置和锁文件必须在同一次提交中保持一致；普通 Docker 和隔离运行环境的依赖构建都必须携带这两个输入文件。

`scripts/check-dependencies.mjs` 检查补丁存在性、规范化换行后的哈希、直接依赖声明与锁文件、实际安装版本和入口。开发启动与构建共用此检查；替换旧安装前先做 `--inputs-only` 检查，源码不完整时保留现有依赖。Windows 的 CRLF 与 Linux 的 LF 不会单独触发重新安装。

内置 App 通过宿主 API 调用 Agent，不应为此声明一套 Pi 内核依赖。运行依赖写在各包 `dependencies`；UI 源码构建依赖和仅用于类型检查的宿主 SDK 写在 `devDependencies`，不作为 App 的运行依赖分发。

根项目同样分开运行依赖与开发依赖：Vite、TypeScript、React 类型、Playwright 测试入口，以及已打包到前端资产中的 App Bridge、noVNC、Markdown 渲染器属于开发与构建依赖。当前 React、React DOM、MobX 等仍在根运行依赖清单，独立冻结生产安装按实际清单验证；不能据前端已打包就声称这些依赖已删除。Vue 及其类型检查器已不在根清单和锁文件。正式包使用 `--prod` 安装；浏览器自动准备保留真正使用的 `playwright-core`。内置渠道的 `qrcode-svg` 由根锁文件提供。`mammoth` 会引入 `jszip`，不能将这种间接依赖当作无用包删除。App 私有依赖仍由自己的包管理。

Codemode 使用 Pi 的进程内共享 Worker 限流，默认最多两个，排队最长 60 秒且可取消；名额在 Worker 实际退出后释放。宿主包装只提供权限、脱敏、工具并发门禁和用户等待处理。App/插件的业务 Worker、子进程与后台调度由宿主管理，是不同的资源生命周期，不能由 Codemode 限流替代。

工具最终参数校验、输出截断的调用与结果配对、空白工具结果规范化和普通瞬时错误重试使用 Pi。宿主流守卫继续覆盖空流、缺少结束事件、缺失或重复工具 ID、异常历史、缓存统计与诊断，不增加另一套重跑已完成工具的重试循环。

## 新版入口取舍

项目或全局第三方 `runtimeEntries` 的工厂、工具与回调在项目 Worker／隔离 Runner 中执行，可信代理只向原生 Pi 注册声明和转发已订阅回调；排序、聚合与工具循环继续由 Pi 执行。桥接不增加模型请求，也不转发逐 Token 事件。

当前 JSON 子集支持：`registerTool` 的可序列化声明与异步执行／更新／取消；`registerCommand` 的名称、说明与异步处理；`pi.on` 的 `session_start`、`session_info_changed`、`session_tree`、`session_compact`、`session_compact_failed`、`session_shutdown`、`before_agent_start`、`context`、`agent_start`、`agent_end`、`agent_settled`、`turn_start`、`turn_end`、`tool_call`、`tool_result`、`input`。每个订阅独立注册到 Pi，退订按原生返回函数撤销。`before_agent_start` 的段落修改按顺序回写原生 sections。

上下文仅提供当前执行 cwd、会话 ID／叶节点 ID／名称、安全模型元数据、活动／信任／用量快照，以及 `ui.notify`、`ui.setStatus` 和命令的 `waitForIdle`。`hasUI` 为 false；通知与状态操作在请求结束前完成，不保留过期回调权限。会话存储路径、模型凭据和完整注册表不传入 Worker。包含提示、消息或工具内容的事件，发送前通过现有 `sessions.history`／`agent-use` 权限检查；完整历史仍经公开 `sessions.list/read` 异步读取。

完整同步 SessionManager（分支／投影／存储路径）、Provider 注册和头部、会话控制、嵌套 `executeTool`、TUI／renderer 与流式事件尚未代理，调用明确失败，不回退 Core 执行第三方代码。可信内置集成保留自己的原生 Pi 能力，不将上述子集宣传为完整 ExtensionAPI。

| 能力 | 当前取舍 | 原因 |
| --- | --- | --- |
| 动态工具加载 / 工具搜索 | 已适配现有 deferred MCP | 只对配置为延迟的工具使用；准确引用可在首个请求前本地激活。搜索默认返回 3 个、最多 6 个，不启动 worker 或调用模型。现有 eager 工具不自动隐藏。 |
| Constrained Sampling | 有限启用 | `turn_plan`、图片/视频/语音能力工具和延迟工具搜索使用 JSON Schema `prefer`。模型设置中的“严格工具参数”默认关闭，确认模型和代理均支持后才按 API 写入 `compat.supportsStrictMode=true`（OpenAI/Google）或 `compat.supportsStrictTools=true`（Anthropic）；Provider 默认写入 `false`，因此未启用时仍走普通工具调用。任意 MCP schema 不自动继承，不使用 `require` 或 Grammar。该功能主要减少工具参数错误，不直接减少 Schema Token。 |
| 启动期模型目录联网刷新 | 继续关闭 | 保持服务快速监听且不依赖外网。当前模型配置与手动拉取路径不受影响，代价只是启动时不自动发现远端新模型。 |
| Codemode | 默认关闭 | 在项目 `.pi/settings.json` 中设置 `pinory.codemodeEnabled: true` 后加载。嵌套调用串行经过工具钩子、目录限制和秘密策略；脚本存储只接受小型 JSON，媒体返回路径。 |
| 功能模型的脚本入口 | 通过宿主工具 | `models` 脚本 API 不暴露，避免绕过默认模型、去重、任务账本和预算；可用 `tools.image_generate` 等受管入口。 |
| Pi OAuth、凭据导出和完整 Provider 扩展入口 | 不复制到 Web UI | Pinory 已有模型配置和 Secret Provider/Broker；再加一套控制面会造成状态分叉，不会提升现有 Agent 能力。 |
| TUI renderer、`outputPad` 和终端交互增强 | 不接入 | Pinory 使用自己的 Web 信息流，这些接口只服务 Pi TUI。 |
| Prompt cache miss notice | 不显示为聊天消息 | 只增加可观测性和界面噪音，不减少 Token；现有用量统计已覆盖缓存读。 |

## 会话资源回收

Core 的会话所有者持有第三方 Pi Worker 的退出责任，不依赖某个包的最后一个 `session_shutdown` 回调才能清理。原生 Pi 仍按自己的顺序运行回调；Core 不增加第二个事件调度器，也不将回调代码放回宿主执行。会话关闭先拒绝新的普通调用并取消仍在运行的调用，关闭回调使用独立的退出信号。

同一会话的所有包共用四秒协作退出期限，包括回调与协作 stop，不能逐包重新增加时间。到期取消关闭回调并回收所属执行资源；即使更早的原生订阅卡住、尚未调用包的退出回调，会话所有者仍清理这些 Worker。会话创建失败也清理已启动的包，一项失败不跳过其他包；重复关闭共用进行中的结果。实际进程退出由既有平台执行层完成。

声明在 Worker 与 Core 接收边界共用同一校验：工具、事件与命令分别最多 128 项，重复身份、非法事件、命令和不可传输声明明确失败。这个登记检查不涉及目录扫描或逐 Token 处理，也不改变扩展的业务数据归属。

## 可选模型路由

模型路由配置写在全局或项目 `.pi/settings.json` 的 `pinory.modelRouting`，不写入 Vite 配置。全局配置提供默认值，项目配置可以覆盖同名设置。`enabled` 默认为 `false`，关闭时不会注册虚拟模型，也不会增加启动工作或模型请求。

规则型 Virtual Model 只在请求前根据本地上下文选择已配置的物理模型，支持 `has_image`、`thinking_high`、`long_context` 和 `has_tools`。Pi 会继续在会话中显示虚拟模型选择，并在 assistant 消息中记录实际物理模型。

Classifier 路由是显式高成本选项：配置 `classifier.enabled: true` 后，每次由虚拟模型路由都会先调用一次分类模型，再选择 `trueTarget` 或 `falseTarget`。这会增加一次请求和 token，未启用时绝不会调用。配置示例见 `docs/model-routing.md`。

## 提示词与工具

核心工具提示应只保留调用条件和必要约束。Pinory 的自定义 `SYSTEM.md` 模式不消费 `promptSnippet` 和 `promptGuidelines`；工具能力与参数放在 schema `description`，无法从 schema 推导的调用条件才由扩展通过 `before_agent_start` 注入一次。

Pi 支持动态工具加载，但 Pinory 不自动隐藏现有工具。只有具备可靠工具目录和召回策略的扩展才可启用：

1. 保持一个小型 loader 工具始终激活。
2. 新工具只能增量激活，不能在同一步替换活动工具集。
3. 延迟工具依赖自身 `description`，不要附加会改变系统提示词的 `promptSnippet` 或 `promptGuidelines`。
4. 自定义代理只有验证支持对应原生协议后，才能声明 `supportsToolSearch` 或 `supportsToolReferences`。

延迟工具必须具备有效目录和召回策略；未经确认的自定义代理不声明原生远端搜索协议支持。具体行为见 `capability-loading.md`。

## 升级检查

升级 Pi 时至少检查：

- `ModelRuntime`、`AgentSession` 和 `streamFunction` 的公开类型变化。
- `agent_end`、`agent_settled`、总结重试和排队消息的事件顺序。
- 模型目录的思考等级、上下文窗口、输出上限和兼容字段。
- 扩展使用的 TypeBox API 是否仍受支持。
- `pnpm run check`、核心测试、UI 测试和生产构建是否全部通过。

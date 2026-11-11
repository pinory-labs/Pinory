# DeepSeek Harness 与 Pinory：竞争审计与应对建议

> 历史研究：本文保留 2026-11-07 的观察，不代表当前代码或竞品状态；后续实现与测试以正式合同和 verification/phase-1-status.md 为准。本次仅修复文档引用，不重新进行竞品调查。

**审计日期：2026-11-07**  
**对象：** DeepSeek 官方仓库 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，不是其他同名项目。官方发布列表在审计时最新为 2026-11-04 发布的 `dsh-v0.2.2-rc.1`（预发布版）。本稿同时参考官方 `master` 文档；`master` 文档可能包含尚未进入该 tag 的实现。  
**证据边界：** 本稿核对了官方 README、架构、Cordis Host/Client 插件开发合同、UI Slots、创造模式、插件管理、Web 部署、沙箱、安全说明、API Gateway、LiveShare，以及一个实际第三方全栈 UI 插件和 Pinory 当前仓库文档/代码；没有对两者运行同一组真实任务或进行渗透测试。DeepSeek 的官方资料取自 2026-11-04 的 `master` 提交 `fcc0ad4`，不等于逐项实测该 RC 发布包；第三方插件只证明架构可行，不证明普遍体验或生产成熟度。

## 结论先行

**核心修正：DeepSeek Harness 对 Pinory 的本地/工作台 App 已是直接、高强度竞争，不只是个人页面或潜在相邻竞争。** 它的 Client 插件可用 React 原生占据全局页、会话页、侧栏等位置；Host 插件可提供服务、工具和后端逻辑，两半可组成一个可持久安装的全栈插件。第三方 Infinite Canvas 已把画布 UI、持久状态、Agent 操作与宿主集成做在同一插件中。更要紧的是，它在聊天输入区绑定当前画布、在右侧展示同一画布，并让 Agent 操作绑定对象：这是**跨宿主区域的应用交互**，而非单张漂亮页面。插件叫“插件”不妨碍它承担 App 的产品形态。[10][12][19][20][21][22][23]

Pinory 并无“描述生成—安装—边看边改”的能力缺口：Agent 可以用现有 App 合同和 `manage_resource` 完成，本地发布也可由 Skill 编排；工作区也已经支持 App 与 Agent 并排、App/插件的右侧辅助面板。真正的技术分野是 **DeepSeek 的跨宿主区域原生 UI 组合** 与 **Pinory 的隔离 App 页面、独立包、业务 HTTP/后台和专属启动入口**。前者能把同一个业务状态原生编排到输入区、侧栏和全局页；后者可给第三方 App 独立完整界面及受限桥接。谁能让开发者更快做出可持续使用的 App，尚无同任务实测结论。Pinory 的云端 App 身份、托管数据面和生产级多用户运行仍未落地，不能用未来规划抵消今天的竞争。[20][21][22][23]

## 1. 对手到底是什么

官方 README 定义它为开源 Agent Harness；架构文档列出 Web、headless、SDK、ACP、桌面组合。通过 Cordis 插件、React Slots 和 Host/Client 组合，插件能扩展界面与后端。Typert API Gateway 提供生成的 Remote 方法、流式调用、资源访问控制。因此，判断它“只能聊天、不能扩展 UI 或后端”是错误的。它拥有走向 App 平台的技术路径。[1][2][3][10]

更直接的重叠是**一般创造模式与完整界面扩展合同**：插件管理页已有“让 Agent 创建插件”入口，进入 Creator 后由用户发送需求才开始制作；插件管理器支持包名、Git、压缩包和本地目录安装。[18][19] 官方 UI 插件开发资料明确允许 React/TSX 在会话、全局页和其它 Slots 渲染，官方 Host 插件资料允许 Node 侧注册服务和 Agent 工具；Agent 还可通过 `cordis_inspect_*` 发现当下可用的服务与 Slots。一个插件因此可以是工作台深度集成的完整应用，不应再把它缩成“只是生成简单页面”。[20][21][22] 实验性的“个性化页面”则会先建议，在用户确认后让 Creator 生成插件并安装到 profile，页面可以持久保留。[12] 自定义插件索引需用户自己添加索引 URL、官方不内置索引源；这仍不是已经验证的大规模业务 App 交易市场。[4]

还要区分两条扩展路线：DeepSeek 的动态 Cordis Host/Client Runner 可以做会话内现场试验，但动态定义只在进程内存在，刷新页面也不自动恢复 Client 半；个性化页面 Creator 则通过 Plugin Manager 安装持久化 bundle。不能因为前者易失就说“它做的页面都不能持久使用”；也不能因为后者能持久安装，就推断已有完整的多用户业务数据平台。[14][15][12]

官方还提供 Web 反向代理部署说明，以及实验性的 LiveShare：受邀 viewer 在授权范围内不仅可看，还可以按 `view` 或 `write` 模式驱动共享会话，按允许的开关 fork；它不是多租户业务 App 身份系统，但不能说它没有远程访问或多人协作。[5][6] 官方《安全》文档明确称其为未经过安全审计的开发者预览，不应当作可安全用于生产的系统。[13]

**竞争含义：** DeepSeek 已具备“Agent 编写可持久安装的全栈 UI 插件”这条 App 生产路径，第三方实例表明它不止能做演示页面。Pinory 的直接风险是用户在 DeepSeek 内完成原本会在 Pinory 开发和使用的本地 App；不能等到它发布名为“App 平台”的产品才承认竞争。[20][21][22][23]

## 2. 逐项对比：已实现与规划分开看

| 维度 | DeepSeek Harness：官方公开合同 | Pinory：当前可核实状态 | 对 Pinory 的判断 |
| --- | --- | --- | --- |
| 产品中心 | Coding Agent 与工作区；CLI、Web、桌面、SDK，多 Agent、工具、技能和插件 | Agent + 项目工作台 + App/插件/Skill/MCP；本地服务默认监听 `127.0.0.1` | 纯 Agent 工作台正面对抗不划算；这部分应是 Pinory 的基座 |
| 模型/工具 | 官方提供模型供应商、工具和插件的组合方式 | 基于 `@earendil-works/pi-coding-agent` 与多模型配置，已有工具、MCP、浏览器等 | “多模型”“能用工具”不是排他卖点；按任务成功率、成本和稳定性比较 |
| 扩展与界面 | Cordis Host/Client 可组合；React UI Slots 能承载全局页、会话页、侧栏、输入区与菜单，Agent 可制作持久安装的插件 | App 独立包、沙箱 MCP Apps UI、`serverApis`、`projectServices`、Node/跨语言 Host API；Agent 可创建、安装和迭代 | **本地 App 的直接竞争**；不能拿“插件”与“App”的名字区分能力，需按同任务交付与使用体验比较 |
| UI 与宿主耦合 | 原生 React 组件直接嵌入宿主 UI，可组合输入区、侧栏、会话与全局页；第三方 UI 代码也因此进入宿主信任边界 | 主 App 在隔离 iframe 内，桌面可与 Agent 并排；App/插件还可有右侧辅助面板，并有专属入口/PWA、布局上下文和 Agent UI 工具，但第三方 App 不直接改宿主 DOM | **两边都有边看边聊**；DeepSeek 额外强在同一 App 横跨宿主区域的原生组合；Pinory 更明确的是隔离、独立业务界面和直达使用 |
| 数据与业务后端 | Host 插件能实现服务、工具和自有持久数据；第三方 Infinite Canvas 已有实际全栈例子；官方资料未展示标准的任意 App 数据/身份/迁移合同 | App 有项目级 `.pi/data/app.<id>`、业务 HTTP、后台服务；尚非云端多用户数据库 | 不能说 DeepSeek 只能做前端；Pinory 的优势是已定义 App 数据与运行边界，但云端多用户差异尚未兑现 |
| 身份与多人 | Web 有部署入口/访问控制；LiveShare 可授予读、写和 fork，Gateway 可按 Peer 角色限制调用 | 本地单所有者登录与可撤销会话已落盘；面向 App 的云端稳定主体断言仍在规划 | 不应声称对手“无身份”；应以 App 级受众限定身份断言和业务映射形成产品合同 |
| 执行安全 | 官方有审批、沙箱、工具边界；沙箱文档明确网络隔离不在其当前保证范围内 | 项目隔离、Supervisor、来源权限和 Secret Broker 已有设计/实现；真实跨平台隔离验收未完成 | 两者都不能仅凭本地沙箱文档承诺不可信代码的公共多租户云 |
| 分发/市场 | 有实验性自定义插件索引，需手动添加索引源；npm/Git 安装可用 | App 独立打包/安装可用；面向开发者和终端用户的公开市场仍在规划 | 双方都未证明面向业务 App 的市场网络效应；Pinory 要做可试用、可部署、可迁移的数据 App 市场 |
| 部署与商业化 | 开源 MIT；官方有 CLI/Web/桌面发布，未见通用业务 App 计费合同 | 本地/私有能力已有基础；云端托管、数据平面、Pinory Billing 尚未落地 | 自托管 Agent 很难单独收费；Pinory 应优先收托管、运行、运维和专属实例费用 |
| 开源成熟度 | MIT 许可证明确；最新公开发布仍为 RC，官方明确开发者预览且未做安全审计 | 阶段一本地代码已有回归记录，但真实安装/NAS/跨平台验收未完成；仓库根目录暂无 LICENSE/COPYING | 对手有开源传播先发优势；两者都不能把生产级安全与多租户托管当成现成卖点 |

Pinory 当前状态的直接依据包括 [App 开发与接入](../apps.md)、[扩展架构](../extension-contract.md)、[数据作用域](../plugin-data-scopes.md)、[安全与执行隔离](../security.md)、[阶段一实施记录](verification/phase-1-status.md)和[用户系统与商业化架构规划](user-system-and-commercialization-architecture.md)。阶段一记录了 2026-11-05 本机回归通过，却明确写着旧服务真实升级、NAS、真实 Docker 与 Linux/macOS 尚待验收；后两份研究/实施记录不应替代正式产品可用性验收。

**按真实使用场景判断：** Pinory Agent 也已能按描述制作 App，并通过 `manage_resource` 预览/安装、打开界面、刷新或重载，在观看结果的同时继续修改；发布包构建与提交可以由 Skill 编排。DeepSeek 的 Creator 与 Host/Client 插件可以做同类本地应用，且 UI 能深入宿主会话和工作区。**两者在本地 App 能力上正面重叠，默认 UI 按钮不是核心差异。** 想做面向多个终端用户、可公网长期运行的业务系统，DeepSeek 插件作者可以自建后端与认证，Pinory 也可让 App 自管业务组织，但两者今天都不能凭现有公开合同直接当作已验收的通用托管平台。[20][21][22][23]

## 3. 核心审计：界面系统会抢走哪类 Pinory App

把“App”拆成三层才能正确评估：**可交互的界面、能持久运行的业务代码与数据、多用户部署合同**。DeepSeek 的 Client Slots + Host 插件已能覆盖前两层的许多场景；第三方 Infinite Canvas 是全栈而非静态页面的实证。它尚未公开统一的任意 App 多用户身份/数据/升级合同，但作者可以在自己的 Host 插件里定制实现；Pinory 则已有本地 App 合同，却同样未交付通用云托管。把 DeepSeek 定义为“只能造工作台小页面”会低估威胁；把它定义为“已是成熟业务 App 云平台”也超出证据。[20][21][22][23]

| 用户要做的 App | DeepSeek 界面系统的实际路径 | Pinory 当前路径 | 对 Pinory 的冲击 |
| --- | --- | --- | --- |
| Agent 与界面反复互动的本地创作工具、可视化、数据编辑器 | 原生 React Slots 跨输入区、会话、侧栏和全局页编排；Host 插件提供状态、工具/服务；Agent 可生成并安装 | Agent 生成独立 App 包，iframe 与 Agent 并排；App/插件可增设右侧辅助面板，利用宿主上下文、Agent UI 工具、业务 HTTP 与项目数据 | **极高**：同一用户任务正面重叠；DeepSeek 可将当前对象选择、聊天绑定和应用视图贯穿宿主多个区域，但性能和开发效率需实测 |
| 本地长期运行的完整业务 App | 可写 Host/Client 全栈插件，自管数据、后端、维护和部署；第三方已有实际例子 | 项目级自有数据、后台服务、跨语言 HTTP、独占入口/PWA、包安装更新事务 | **高**：两者都能交付；Pinory 的 App 边界更明确，但只有实测更稳、更省维护才算优势 |
| 面向终端用户的独立入口或移动界面 | Client 插件可以提供完整页面；目前所查官方资料未证明有逐 App 的直达安装/PWA 合同 | 可给 App 专属启动地址、独占模式、手机沉浸布局和添加到主屏幕入口 | **中高，但 Pinory 有先手**：入口合同已存在；还需真实设备与外部用户验收，不能仅凭清单判定更好用 |
| 多人使用、各自登录且共享云端业务数据的 App | Web 可部署，但 LiveShare 是共享宿主会话；插件需自建终端用户认证、数据库、迁移与运营 | 平台身份传递/托管数据面仍是规划；App 自管组织、角色和业务权限 | **当前中、可迅速升高**：两边都未提供现成的通用方案；Pinory 若迟迟不兑现平台合同，DeepSeek 作者可逐项自建 |
| 不可信第三方 App 大量安装 | 原生 Client 插件可深度嵌入宿主，权限和代码信任风险须处理；官方仍标开发者预览 | iframe 隔离宿主 DOM/凭据，后台仍须按真实运行边界隔离；跨平台验收未完成 | **Pinory 有潜在结构优势**，但不能把 iframe 说成整套多租户安全保证 |

**冲击的本质是宿主原生 UI 能把完整 App 融入用户正在工作的上下文。** Infinite Canvas 已给出具体样本：会话输入区可绑定画布，右侧面板或完整页面展示同一画布，Agent 工具默认操作当前绑定画布。这省掉了用户手动在聊天与 App 间说明“我现在操作哪个对象”的一部分摩擦。[23] Pinory 也能把 App 与 Agent 并排、用 UI 工具操作当前视图，不能把“并排看着做”算成 DeepSeek 独占优势；真正差别是任意第三方 App 能否占据宿主输入区、消息区和导航等多个原生位置。Pinory 的 iframe 提供完整独占界面、手机布局、PWA 安装和更清晰的第三方 UI 边界；这是一项交互与信任取舍，单靠补一个按钮消除不了。[10][20][21]

**实例边界：** Infinite Canvas 的说明把文档/项目设置保存在浏览器 `localStorage`、资产元数据保存在 IndexedDB、媒体文件保存在磁盘；Host 半更新需要重启一次 Harness。这足以证明全栈工作台 App 的可行性，却不能证明它已经解决多用户共享业务数据库、统一 App 身份或完全无中断更新。此样本证明“可做”，并未证明 DeepSeek 的每个 Agent 都能稳定自动生成同等质量的 App。[23]

DeepSeek 的 Agent 还能用 `cordis_inspect_*` 在实际进程里查询 Slots、服务与配置，再按官方 Skill 编写插件；这可能减少 Agent 猜 API 的错误。Pinory 的 App 合同、能力查询和安装验证脚本走另一条更隔离的路线。哪套体系在真实开发中更快、更可靠，**没有实测就不应宣称赢家**。[20][21][22]

## 4. Pinory 的壁垒要重新定义

**弱壁垒：** Agent 聊天、多模型适配、一般插件 SDK、Agent 现场造**完整本地 App**、单纯开源或闭源、身份字段、一个搜索/安装页。DeepSeek 已有 Agent 制作可持久安装的全栈插件路径，因此 Pinory 不能把“它只能做简单页面”当护城河。身份断言本身应使用标准合同，差异在可信交付与持续运营；两边连模型适配层都使用 `pi-ai` 系列依赖，不能宣称底层模型能力独家。[11][16][20][21][22][23]

**可能形成强壁垒的组合：** 同一个 App 能在本地开发、专属托管、客户私有环境中运行；开发者能带着数据、配置、身份映射和版本迁移；用户可在 Pinory 工作台内即改即看；外部团队能发现、试用、安装和继续维护这些 App；Pinory 实际承担隔离、备份、恢复、升级、成本控制和故障处理。网络效应必须由**持续在用的第三方 App 与复购**证明，不能用上架数量替代。

这意味着 Pinory 的核心竞争力更像“**开发者掌握业务与客户关系的 App 交付网络**”，而不是“比 DeepSeek Harness 更复杂的 Agent Harness”。平台账号只负责认证和 App 访问入口；App 自己管理组织、业务角色、数据权限和终端用户收费。Pinory 给 App 可验证、稳定、受众限定的身份，至少让 App 校验 `iss`、`sub`、`aud`、`app_id`、`installation_id`、有效期与签名；不同部署发行方下不应只凭裸 `sub` 合并用户。平台登录不等于 App 已付费。

## 5. 建议的策略调整

**先解决界面竞争的真实问题：** 在相同 Agent、模型、权限、任务预算下，比较 Pinory App 与 DeepSeek Host/Client 插件完成一个“有数据、可重启、Agent 可操作”的完整应用。重点测当前对象如何从界面传入会话、Agent 的操作如何在可见界面反馈，以及右侧辅助面板与主 App 如何保持一致。若 DeepSeek 的跨区域原生 UI 在这些任务中明显更快，先增强 Pinory **隔离 App 与宿主之间的上下文、选择与导航合同**；只有特定的可信宿主功能确实需要时，才增加有限原生扩展点。不要为了追 React Slots 把不可信 App 代码放进宿主 DOM，也不要为了补“创建按钮”重建 Pinory 已存在的 Agent/App 安装链路。[20][21][23]

### 5.1 对外定位收窄

推荐表述：**“在 AI 工作台里开发、预览并运行有数据的业务 App；同一 App 可本地、自托管或由 Pinory 托管，开发者保有业务规则和客户收费关系。”** 不用“开源 Agent 平台”“插件最多的 AI 客户端”作主要标题。初期客户继续聚焦能自己开发的技术型小团队、自动化交付团队和内部工具产品化团队；避免以 ERP 或某个行业成品作为默认承诺。

### 5.2 市场早做，但交易晚做

市场第一版就应允许公开发现、演示、安装、Fork、版本更新、权限声明和作者主页；重点展示**可运行的业务 App**，不是泛工具插件清单。先为每个 App 提供预览数据、运行要求、数据迁移说明与作者的外部购买入口。开发者自己处理付款、订单和 App 内权益；Pinory 对开发者收托管/运行费用。统一支付、退款、分账和抽成待需求与合规验证后作为可选服务接入。

### 5.3 不急着自建所有底层组件

第一批带云端数据的 App 可以通过标准连接合同接入现有 PostgreSQL/对象存储/队列；Pinory 负责 App 运行、环境配置、密钥、身份、预览/发布和备份编排。先证明开发者体验，再决定是否自营完整数据库服务。深度绑定自有数据库品牌不如把“跨环境 App 运行 + 数据迁移”做扎实。

### 5.4 不把 DeepSeek Harness 整体替换进 Pinory

Pinory 当前 Agent 基座和 App 合同已经存在。整体迁移到 Cordis 会重写权限、项目、会话和扩展生命周期，短期只会拖慢验证。做一个**隔离的同任务技术试验**：在相同模型、机器、工具权限和预算下，分别开发（1）可视化画布或数据表格，能由 Agent 操作当前界面；（2）带持久数据、后台任务、独占入口的本地 App；（3）第二个终端用户访问同一份云端业务数据并完成版本回退的受控样板。记录首次可用时间、创建/修复轮次、Token、首屏/交互延迟、重启后状态、权限失败、升级回退和陌生开发者接手结果。第三项若双方都无法完成，应记为缺口。只有 Agent 部分实测显著改善且迁移成本可控，才考虑引入组件或做可插拔 Agent 引擎适配。MIT 许可允许评估与复用，但仍需保留版权声明并审查依赖许可。[7]

### 5.5 尽快完成开源基础

Pinory 根目录目前未见自有 LICENSE/COPYING。应先定许可证、第三方依赖清单、商标和贡献规则，再公开推广开源版。开源 Core 要能离线独立使用；闭源部分可以是托管控制面、运营和可选 Billing，但“故意把核心运行合同做成残缺版”会让开发者更容易选择 MIT 的 DeepSeek Harness。

### 5.6 收费、成本与发布边界

前期不应开放无限免费云运行。先为本地/自托管提供可用 Core，对受控专属实例按预付的运行容量、数据存储与支持等级收费；模型调用采用用户自带凭据或有明确限额的计量。试用只能有时间、容量和并发上限。逐客户核算基础设施、模型补贴、支持与事故处理成本，只有经常性收入覆盖这些可变成本和可承受的服务时间，才扩大公共托管。App 开发者的终端用户付款仍由作者自己处理；后续 Pinory Billing 应是可选效率工具，不应以独占支付破坏迁移。

如果上线公开 App 目录或托管第三方代码，要先做作者身份、来源与权限声明、投诉/下架、滥用处置、可删除数据及备份恢复的最低运营流程。不同地区的个人信息、跨境传输、内容审核和支付责任需按实际部署地与收款角色核查；初期选择一个地区、受控作者和专属运行域，比同时开放全球匿名代码托管更可行。这里是产品范围建议，不是对任何地区法定义务已完成审查的结论。

一个具体的海外市场变量：美国国土安全部于 2026-10-20 在《联邦公报》公告命令，限制 DeepSeek 开发的 IT 产品与服务进入美国联邦民用机构采购，并要求从这些机构的 IT 中移除 DeepSeek 相关产品以及使用 DeepSeek 实现开发的第三方产品/服务。[17] 这**不是美国私人市场的普遍禁令**，也不表示 Pinory 自动具备美国政府采购资格；但若以后争取该市场，应独立保留代码、模型调用与依赖来源记录，不能因 MIT 许可就假定采用 DeepSeek 实现不会影响采购。该条款的具体适用需在进入相关采购前做专业审查。

## 6. 可执行的 90 天验证

| 时段 | 交付/验证 | 决策门槛 |
| --- | --- | --- |
| 0–30 天 | 完成本地/NAS/隔离真实安装验收与开源许可；用现有 App HTTP、后台服务、项目数据做一个可安装的数据 App；发布与 DeepSeek 相同任务的可复现实测 | 陌生开发者按文档可独立安装和改动 App；真实隔离与回滚可复现 |
| 31–60 天 | 在**单一受控专属部署样板**中实现 App 身份断言、预览/生产发布、数据库迁移与备份恢复；让 3 个不同开发者/团队基于同一合同尝试不同 App | 不需创始人代写业务逻辑；每个 App 的终端用户、数据和权限由 App 自己管理；一次恢复演练通过 |
| 61–90 天 | 推出最小 App Catalog：搜索、详情、演示、安装、Fork、版本与外部收费入口；对受控托管实例设置资源配额和预付费 | 目标至少 3 家付费试点、2 个非官方 App 被安装并继续使用；记录每家收入、云成本、模型补贴与支持时长，达不到成本门槛就不扩公共云 |

若 90 天后用户主要只用 Agent 聊天、第三方 App 作者没有供给，应该缩小托管市场投入，保留 Pinory 为高质量本地 App 宿主；若用户能连续做第二、第三个 App 并愿为运行付费，再投资共享市场和托管规模化。若 DeepSeek 官方推出同等 App 数据/身份/发布合同，应重新比较获客成本与留存，考虑兼容其插件生态，而不是拼功能清单。

## 7. 对既有商业计划书的影响

主方向不变，但应把“DeepSeek 只会做工作台插件、Pinory 才能做 App”的隐含前提彻底删除；**本地 App 已正面竞争，托管多用户合同仍有待验证的窗口**：

- 把 DeepSeek Harness 列为**本地 AI App 的直接竞品**，不再把它仅归入 Agent 工作台/插件市场，也不再把“Agent 能做完整界面”说成 Pinory 独占。
- 先兑现带数据业务 App 的闭环，再建设公共多租户云；专属/私有试点先收钱，公共云安全验收前不开放陌生代码。
- App Catalog 仍要早做，但用运行中的 App、可迁移数据、作者服务和安装后留存建立网络效应；平台抽成放到后期。
- 将开源许可、可复现实测、外部开发者独立成功率列为比“功能数量”更早的里程碑。

## 8. 多语言、架构延展性与市场潜力：进一步判断

### 8.1 它支持各种编程语言吗

要分清**Agent 编写的项目代码**、**Harness 原生插件代码**与**外部业务程序**。DeepSeek Harness 的 Agent 可以操作、编写并运行目标机器具备工具链的多种语言项目；Python SDK 也允许 Python 程序启动和调用 Harness。但 Python SDK 实际启动内置 `dsh` 进程，**并不意味着可用 Python 直接编写 Cordis Host 插件或 React UI 插件**。官方持久插件示例仍以 JavaScript/TypeScript、Node 与 React Slots 为主；接入由 Python、Go 等语言实现的 MCP 服务可以走 stdio 或 Streamable HTTP。这是跨语言互通，不是每种语言都有同等级的原生插件开发和运行环境管理合同。[2][20][21][22][24][25]

Pinory 同样允许 Agent 编写各类语言，但更关键的差别是 **App 业务后端**：当前已定义由宿主管理的 HTTP 进程合同、后端到宿主的 Host API、独立于页面的项目服务，以及版本化运行环境；Python、Go 后端均有示例，Node 可用 Worker 或独立进程。这让多语言代码更容易成为 Pinory App 的正式组成部分，而不仅是被 Agent 临时执行的一条命令。不过，官方文档也承认部分工作目录合同尚未统一；真实 Docker、NAS 和跨平台验收不完整，不能把“合同写了”当成“各种语言零摩擦交付”。见 [跨语言业务后端](../extension-backends.md)、[多语言运行环境](../runtime-environments.md)和[阶段一验收记录](verification/phase-1-status.md)。

### 8.2 两种架构各自合理在哪里

DeepSeek Harness 像一个**可重组的 AI 工作台**：模型、工具、会话、Agent 循环和界面区域都通过插件服务组合；替换某项能力往往无需改固定内核。对深度嵌入 Agent 工作流的插件，这种一致性和 UI 自由度很强。代价是插件更依赖宿主的服务与 Slot 合同，原生 Client 代码与宿主 UI 同处一个信任和兼容性边界；官方仍标记开发者预览并预告破坏性变更。这种架构适合快速形成工作台生态，但要承载大量不可信第三方业务 App，需要额外解决隔离、升级与独立用户入口。[1][2][10][21][26]

Pinory 像一个**以独立 App 为中心的 AI 运行平台**：App 的完整业务界面、后端进程、数据和生命周期有独立合同，界面隔离在 iframe，后台通过明确的传输和 Host API 接入。这支持独立 AI 操作系统的产品方向，托管只是可选部署形态。MCP Apps、业务 HTTP、Host API、Runner、运行时和权限的协调应由平台承担；以 AI 为主要开发者时，不能直接把内部层数换算成人的学习负担。更合适的指标是 AI 能否按规范独立完成开发、安装、验证和维护，以及修复轮次、成本与运行可靠性。文档不能消除缺失的运行能力或合同不一致，也不能从设计推断 Pinory 已比 DeepSeek 更稳定、更便宜或上限更高。见 [扩展合同](../extension-contract.md)、[App 开发与接入](../apps.md)、[跨语言业务后端](../extension-backends.md)，以及下节的具体边界。

### 8.3 市场潜力与胜负条件

我的判断是：**DeepSeek Harness 更容易赢“开发者的默认 AI 工作台”，Pinory 更有机会赢“开发完成后仍要交给别人长期使用的 App”**。前者的开源、品牌、通用 Agent 能力和原生 UI 插件能迅速聚集开发者；如果其插件市场与托管合同继续完善，它也能沿着同一条路径进入 App 交付市场。后者若兑现可独立访问的 App、受众限定身份、可迁移数据和稳定运行，可以对托管、专属实例和运维收费，也能让开发者先用自己的支付系统面对终端用户。**这只是增长路径判断，不是已验证的市场份额或收入预测。**[1][4][10][20][21]

Pinory 不能仅凭“多语言”“iframe”“MCP”或“将来做商城”形成壁垒。短期最关键的两个可证伪问题是：陌生开发者能否在 Pinory 中更省事地做出并持续维护一个有数据的 App；终端用户能否不进入开发工作台就稳定使用它。若两个问题都成立，再把本地开发、受控托管、私有部署和市场分发连接起来，Pinory 才能建立不容易被复制的开发者供给与用户留存。若只完成第一步，DeepSeek 的原生界面生态对 Pinory 的冲击会持续升高。

## 9. 独立 AI 操作系统方向下的技术边界审计

本节依据 2026-11-07 当前工作区代码作静态审计，区分“浏览器原理上可运行”“当前 Pinory 允许”“有真实框架兼容性验收”。本轮未运行 Flutter、Qt、原生桌面应用或 SSR 框架的兼容性试验。

### 9.1 深度集成的收益与代价必须一起看

DeepSeek 的原生 Client 模块依赖宿主 React 模块表、Slots 的 props/options、主题、资源清理和 locale 服务；官方还明确不应替换根节点或往 `document.body` 放第二套应用。[21] 这能提高工作台交互的一致性，但相应的界面集成代码也更专属，离开宿主时要替换这些连接，宿主升级时要维护兼容。这是其优势的另一面，不应只评价“集成更深，所以更强”。

Pinory 的 App 界面不必使用宿主的 Vue 或组件树；对于业务代码和界面已独立、可构建为 Web 成品的项目，更有机会保留原技术栈，仅加打包、桥接与授权适配。但“简单修改”不是对任意现有软件的承诺：依赖顶层页面、特定 Cookie、SSR 路由、Service Worker、原生窗口或设备 SDK 的项目仍可能需要较大改动。DeepSeek 插件也可以连接独立服务；并非所有业务代码都必须为其重写。

### 9.2 后端开放，不代表呈现方式已经开放

| 维度 | 当前证据与边界 | 对延展性的判断 |
| --- | --- | --- |
| 业务后端语言 | [HTTP 进程合同](../extension-backends.md)对能在目标平台运行并提供 HTTP 的程序开放；[环境合同](../runtime-environments.md)允许开放的语言标识与自定义分发；HTTP Host API 只覆盖已发布集合 | 方向开放，但目标系统、运行依赖、构建资产及权限仍须适配；不是每种语言都已有完整工具链或同等辅助接口 |
| Web 前端框架 | 页面通过自身 HTML/JS/CSS 资产加载，不要求导入宿主 Vue；可用各框架的浏览器发布产物 | 不强绑单一前端框架；仍受打包路径、运行时假设和页面策略影响 |
| 界面运行类型 | [`AppRuntimeDeclaration`](../../app/shared/apps.ts)仅接受 `web`；[清单校验](../../app/core/apps/manifest.ts)要求 HTML 入口，并拒绝 `renderer` 字段；`AppHost.vue`（历史文件；当前实现见[ReactAppHost](../../app/ui/react/ReactAppHost.tsx)）使用 iframe `srcdoc` 和 `PostMessageTransport` | 当前是 Web 呈现体系，尚不存在可直接接入原生窗口或其它显示后端的通用适配层 |
| App 内部布局 | 独立页面拥有自己的 DOM/CSS 或绘图区域；宿主提供尺寸、安全区和生命周期 | 可自由做多栏、画布和编辑器，不必采用宿主布局；受宿主分配的视口约束 |
| 跨 App / 宿主布局 | 页面不能改宿主 DOM，也不能把自己的 DOM 弹层直接画出 iframe 边界 | 全局菜单、多窗口、跨 App 拖放和跨视图联动应由窗口管理和数据交接合同提供，不能靠提高 z-index 解决 |

“HTML 入口”是浏览器装载入口，不等于业务只能用 HTML 或 JavaScript 写。Flutter/Dart、Qt/C++ 等有 Web/Wasm 发布路线；但必须使用相应 Web 构建，并面对框架模块、浏览器和设备能力限制。Qt 官方明确 WebAssembly 版支持的模块和特性比其它平台少。[27][28] Windows 原生 WPF/WinUI、SwiftUI 或普通 PyQt 窗口不能把现成二进制直接装进 iframe；换成后端运行，也不会自动把原生界面显示给远程浏览器用户。

### 9.3 当前安全策略会进一步缩小 Web 兼容范围

1. **Wasm 执行尚未放行。** [`renderAppResource`](../../app/shared/app-resource.ts)产生的 `script-src` 没有 `wasm-unsafe-eval`，也没有 `unsafe-eval`；静态资源路由的 CSP 同样未放行。按 CSP 规则，执行 Wasm 会受阻。[29] 已能服务 `.wasm` 文件，不代表浏览器能编译和实例化它。因此不能把依赖 Wasm 的 Flutter Web、Qt WebAssembly 等写成已支持框架。
2. **Worker 需单独验证。** 当前页面 CSP 未声明 `worker-src`；浏览器会回退到 `script-src` 等规则，不能自动允许常见的 `blob:` Worker。[30] 再叠加不透明源，不能泛称所有 Worker 方案均可用，也不能泛称 Worker 一律不可用。
3. **不透明源影响现有 Web 项目迁入。** 当前 iframe 没有 `allow-same-origin`，浏览器存储、Cookie 和部分 API 不能照常假定可用。[31] 依赖这些能力的现有 App 需要平台提供明确的存储、身份或部署适配；不能只接一层 JS SDK 就保证兼容。
4. **多线程 Wasm 有额外要求。** 共享内存需要安全上下文和跨源隔离；Flutter 官方也明确多线程渲染需要相应部署响应头。[27][32] 当前 srcdoc、沙箱、权限策略和资源服务必须整体评估，不能仅加两个 HTTP 头就宣布支持。

这些是当前代码加浏览器规则得出的限制或兼容性风险，不是对每个框架逐项运行后的失败结论。修复方向应是明确并验证按需能力，而不是全局取消沙箱或开放任意脚本执行。

### 9.4 以 AI 为开发者，规范应当能执行和验证

“AI 按规范写，人只提需求”是可行的产品方向；这会降低人对内部实现的学习负担。规范还必须对应真实、稳定的运行行为：同一能力的清单 Schema、SDK、HTTP 描述、文档和示例一致；缺失能力返回可识别原因；路径、启动、取消、重载和保存语义不因入口变化而漂移；AI 能独立验证界面、工具和持久数据。文档越丰富但运行合同越不一致，AI 越容易反复修补。指标应是外部 AI 从空目录到可交付 App 的成功率、修复轮次和维护成本，不是让人背更多 API。

### 9.5 建议保留的架构方向与实施顺序

把 App 身份、后台执行、数据、授权、生命周期和 Agent 的语义操作保持独立；Web iframe 是当前视图实现，不应成为所有 App 的永久定义。现有 UI 工具已区分业务操作与可见页面操作，这是可延续的基础；未来其它视图若接入，需要适配同一身份和调用语义，不能要求 Agent 只认 DOM 选择器。

优先补全 Web 能力声明与检测，选择少量真实样板验证：一种独立 SPA、一种 Wasm/Canvas 应用、一种带后台服务的 App；记录首次运行、重启、更新和多视图行为。随后按真实需求加入多视图、受控菜单、拖放和窗口布局合同，保持 App 内部界面自由。不要现在为所有技术栈分别建设空适配器。

出现明确原生需求时，再做原生伴随程序或其它显示方式的具体适配。原生进程桥能提供业务和设备能力，不能自动提供可嵌入界面；独立窗口需客户端组件和窗口生命周期适配；远程显示需额外处理图像传输、输入、延迟、重连、资源成本与可访问性。桌面专属能力应明确部署要求，不能同时承诺浏览器、手机和 NAS 上无差别运行。

因此，对 Pinory 的当前评价应是：**后端语言边界较开放，Web 前端框架选择较自由，但显示运行方式仍限于 Web，部分浏览器能力还被现行策略收窄。独立 AI 操作系统的方向可以成立，条件是把这些限制作为可演进的能力边界管理，而不宣称今天已无技术栈限制。**

## 资料来源

**DeepSeek 官方：** [仓库与 README][1]、[架构][2]、[API Gateway][3]、[自定义插件索引][4]、[Web 公网部署][5]、[LiveShare][6]、[MIT 许可证][7]、[沙箱][8]、[发布记录][9]、[Web UI Slots][10]、[模型供应商][11]、[个性化页面 Creator][12]、[安全说明][13]、[动态 Host Runner][14]、[动态 Client Runner][15]、[pi-ai 适配包][16]、[创造模式入口][18]、[插件管理器][19]、[Agent 插件开发说明][20]、[Client UI 插件开发][21]、[Host 插件开发][22]。**第三方实证：** [Infinite Canvas 项目说明][23]，只作为“可以做完整 App”的能力证据。**政策原文：** [美国《联邦公报》公告][17]。

[1]: https://github.com/deepseek-ai/deepseek-harness
[2]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/architecture.zh.md
[3]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/api-gateway.zh.md
[4]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/user/guide/plugin-market.zh.md
[5]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/user/guide/public-deployments.zh.md
[6]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/subsystems/liveshare.zh.md
[7]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/LICENSE
[8]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/subsystems/sandbox.zh.md
[9]: https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.2-rc.1
[10]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/subsystems/slots.zh.md
[11]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/user/guide/providers.zh.md
[12]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/experimental/creation-recommendations/README.zh.md
[13]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/SAFETY.zh.md
[14]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/extensions/cordis-host-runner/README.zh.md
[15]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/extensions/cordis-client-runner/README.zh.md
[16]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/llm/llm-pi-ai/package.json
[17]: https://www.govinfo.gov/content/pkg/FR-2026-10-20/html/2026-21447.htm
[18]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/ui-agent-preset/README.zh.md
[19]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/client/ui-plugin-manager/README.zh.md
[20]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/preset/agent-preset/skills/cordis-plugin-development/SKILL.md
[21]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/preset/agent-preset/skills/cordis-plugin-development/references/ui-plugin.md
[22]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/preset/agent-preset/skills/cordis-plugin-development/references/host-plugin.md
[23]: https://github.com/NINKCH/dsh-infinite_canvas/blob/d24020d47e7b74a200069256defae8eb3c397ec1/README.md
[24]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/user/guide/python-sdk.zh.md
[25]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/preset/agent-preset/skills/cordis-plugin-development/references/mcp-bundle.md
[26]: https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/preset/agent-preset/skills/cordis-plugin-development/references/practices.md
[27]: https://docs.flutter.dev/platform-integration/web/wasm
[28]: https://doc.qt.io/qt-6/wasm.html
[29]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src
[30]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/worker-src
[31]: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe
[32]: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer

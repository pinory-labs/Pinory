# 阶段一实现与验证状态

更新日期：2026-11-12。此页替代阶段一反复追加的计划、实施日记和零散修复报告；当前代码合同归入正式文档，验证及发行保留项统一进入[下一步开发方案](../next-development-plan.md)。商业开发顺序见[商业平台路线](../commercial-platform-development-roadmap.md)。

本页同时保留历史记录与2026-11-11本轮实施结果，不能将两者混作同一次验收。本轮完整回归退出码为 0：1803 项通过、0 失败、28 项因测试环境条件跳过；另显式启用 Docker 的7个集成文件补验10通过、0失败、1项可选外部App跳过，不与完整套件相加计覆盖量。真实 Docker 下的同实例共享、外部 WebDAV/SMB、撤权、空闲回收及真实文件 App 浏览器另有专项通过。未重启在用 Windows Pinory或修改业务文件；一次测试误写控制库元数据的情况已在[实施与验证报告](next-development-2026-11-11.md)披露。阶段一仍有完整安装切换、最终发行及未覆盖平台/长期曲线等验收门槛，不能据此标为全部发行验收完成。

最终还修正SDK测试夹具关闭项目却遗留私有卷的问题；使用真实Docker重新验证1通过、0失败、0跳过，并核对临时容器、卷和项目目录均已回收。该补验不与完整套件相加，详见[清理补验](next-development-2026-11-11.md#sdk临时项目清理补验)。

## 2026-11-12 收尾裁定

按当前约定范围，阶段一功能开发可以收尾。此前的 React 宿主、项目内多 Agent、统一路径、扩展接口和文件来源已交付；随后补充的权限、浏览器生命周期、统一进程管理和七项 Core 职责边界修正也已有实现和对应验证。真实安装切换与最终发行按用户此前确认单独保留；不再将商业账号、模型供应/积分/套餐、商城或跨 Pinory 账号协调列为阶段一编码待办。这里的开发收尾不表示全部平台、长期负载和发行验收均已通过。

| 本次核对 | 证据与边界 |
| --- | --- |
| Core 职责边界及全量基线 | [11月12日修正报告](core-boundaries-refactor-2026-11-12.md)：1,948 项单元通过、0 失败、6 项默认跳过；其中五项容器条件用例随后显式启用通过，剩余 FIFO 不适用于 Windows。17 项受影响集成场景分次取得通过结果；这是该轮结果，不能写成收尾 UI 调整后再次执行全量。 |
| 进程与扩展生命周期 | [统一进程管理](core-process-management-2026-11-12.md)、[App/浏览器生命周期](browser-profile-lifecycle-2026-11-12.md)及[浏览器系统审查](browser-system-audit-2026-11-12.md)：Windows、本机 Linux、Docker 的实际进程采样/停止、Profile 保留、闲置回收与回收竞争均有对应记录。真实五分钟验证与加速夹具明确分列。 |
| App 导航与浏览器画面 | [Agent 打开/关闭 App](agent-app-ui-2026-11-12.md)及[浏览器可靠性](browser-app-reliability-2026-11-12.md)：生产 React 工作区和实际 Linux 显示流有通过记录；另见[运行环境准备与失败诊断](runtime-preparation-and-browser-diagnostics-2026-11-12.md)、[工具流停滞排查](model-tool-stream-2026-11-12.md)。不把临时服务验收当成在用旧进程已经加载修复。 |
| 收尾交互修正 | 用户手动展开的“思考与执行”不再因工具切换或结算自动收起；Agent 圆片鼠标停留 150ms、连续滑动展开间隔 160ms、每项位移 72px、位置/宽度动画 420ms，仍然点击才选中。过程显示验证分别覆盖手动展开和自动折叠，导航通过真实生产组件的桌面鼠标与手机触摸模拟，4 项导航布局测试通过。 |
| 审批与分工呈现 | 审批整条点击或使用 Enter/Space 展开与收起，不提交允许/拒绝。分工按用户最新要求放到对应执行记录内原位展开，删除顶部状态条、项目合作列表和左栏工作会话入口；单分工不重复显示 Agent/任务说明，内部调度指令不铺开展示。来源主会话统一拥有分工记录，删除先停止、清理再归档；失败保留主会话供重试，普通分叉与业务文件保留。最终 TypeScript、109 项相关测试及真实 Core/Pi→React 临时生产流程通过。 |

过程和导航的临时环境证据保存在 `E:/pinory-validation/20261112/process-disclosure/{manual,automatic}.json` 与 `E:/pinory-validation/20261112/agent-navigation/report.json`。此前 `conversation-notices/report.json` 记录了审批整条点击，分工顶部横条截图已被最新交互替代，不再代表当前产品。最新分工证据见下方。它们是本机验证产物，不替代可移植发行包或真机证据。临时导航脚本 `E:/pinory-validation/20261112/agent-navigation/verify.mjs` 的删除曾被自动审批策略拒绝，仍保留；未改换工具绕过。

### 分工执行记录与删除补验

实际运行 `verify-process-presentation.mjs --cooperation --work-tools`，使用临时项目、临时生产构建、生产 React 和真实 Pi 循环。一次父请求派发，子工作会话读取文件并续答，父会话再续答，合计 4 次本地脚本模型请求、付费 0 次；展开、手动刷新、主题切换、桌面/手机宽度切换和整页重载均未增加模型请求。没有顶部合作条、项目合作列表或详情弹窗；工作工具的参数和结果在对应行展开，内部调度指令不显示。真实 DELETE 主会话后任务列表为空、原工作会话读取返回 404。

本轮 TypeScript 通过；合作控制器、工具呈现、项目分工、会话删除/暂存、消息合并、工作区能力与 RPC 生命周期共 8 个测试文件，109 项通过、0 失败、0 跳过。覆盖多个展开记录互不串线、收起/隐藏/切换后的取消读取、完成后停止刷新、运行中取消再删除、失败重试、普通分叉与业务原件保留。未重跑更早的全量测试，不与 1,948 项历史结果相加。

报告和日志位于 `E:/pinory-validation/20261112/collaboration-inline/{report.json,targeted.log,typecheck.log,run.log}`，截图为同目录的 `cooperation-{1200,390}.png` 和 `cooperation-{1200,390}-night.png`。1200px/390px 的日间与夜间均通过，没有页面横向溢出。临时项目、服务、浏览器和构建由夹具退出清理；未重启在用服务或改动真实业务数据。构建仍有既存的大 chunk 提示，不视为构建失败。

以上 109 项与 4 次请求属于先前的内联呈现/删除验收，当时 `dispatch` 仍等待整批。随后已完成下方的异步改造，这些历史结果不能替代新的异步验收。

### 异步分工与 Pi 原生能力复用补验

先核对本机锁定的 `@earendil-works/pi-coding-agent` 1.4.0 文档、声明、SDK实现和官方 subagent 示例：示例在工具内等待每任务 CLI 子进程，并未提供派发后主 Agent 立即继续的合同。本轮复用 Pi 独立会话、原生工具循环、`turn_end`、`agent_before_settle`、边界消息提交和会话恢复，Pinory 仅保留项目身份、权限上限、任务登记和共享执行名额。没有另建模型执行循环、完成轮询或持久通知队列。

`dispatch` 现在验证并登记后立即返回；显式 `wait` 等待既有执行，主 Agent 也可继续独立步骤后由 Pi 在结算边界接收未领取结果并续答。收据随工具结果/隐藏结果消息持久化；重复 key、显式等待、重连和恢复不重复执行或重复交付。操作信号覆盖 Pi 低层工具循环结束后的结算等待，用户停止能取消所属分工；派发 HTTP 请求结束不误取消已接受工作。等待让出模型执行名额，分工完成销毁执行实例。正式合同见[合作](../../collaboration.md#扩展合同)。

本轮 13 个受影响测试文件 182 项通过、0 失败/跳过；包括原生 Pi 下主 Agent 先完成独立工具、显式等待/自动结算、稳定 system 前缀、重复派发不重领、重新打开不重放，以及结算等待中取消。独立执行真实 Pi 运行时集成场景 1 项通过（明确按名称选取本机场景，未以其代表本轮 Docker验收）。TypeScript 与文档检查通过；文档检查包含45项 Host API 方法。没有重跑全仓历史全量。

临时生产 Core → Pi → React 验收：子工作仍被夹具阻塞时，父会话已完成另一文件读取；中途整页重连未重复派发，最终只有一次结果接续。4次父请求+2次子请求，共6次本地脚本模型请求、付费0次。展开、刷新、切换主题/屏幕及完成后重新打开不增加模型请求；删除来源会话后任务清空且子会话404。桌面1200px/手机390px、日间/夜间截图无横向溢出。另一次生产场景在结算等待时点击真实“停止生成”，子任务取消，删除清理成功；只有停止前的4次本地请求，没有完成唤醒或重放。

证据：`E:/pinory-validation/20261112/collaboration-async/{report.json,cancel-report.json,affected.log,native.log,final-native.log,runtime-integration.log,typecheck.log,docs.log,production.log,cancel.log}`；截图在同目录 `cooperation-{1200,390}.png` 与 `cooperation-{1200,390}-night.png`。初次界面测试暴露正在运行的分工提前折叠，已修复并重验；其后一次因C盘满导致Chrome临时配置创建失败，改用E盘测试TEMP后通过。临时服务/浏览器/项目/构建已由夹具清理，在用Pinory未重启、业务数据未改。构建保留既存的大chunk提示。

仍需单独完成：真实安装/NAS切换及最终发行；缺少明确版本/场景记录的平台真机复验；有代表性的长期 CPU/RSS/句柄/连接曲线和商业容量压测。用户已反馈 macOS、Safari/手机暂未发现问题，保留为用户反馈，不冒充本轮工程验收。SFTP/网盘、新商业平台和跨 Pinory 账号协调属于后续扩展范围。指纹内核 Canvas 伪装的已知崩溃风险仍按浏览器合同保留提示，默认真实值，不宣称第三方内核缺陷已修复。

## 当前已实现能力

| 领域 | 已有实现与正式入口 | 不能据此宣称的能力 |
| --- | --- | --- |
| 本地基础（原P0—P9） | 安装所有者与登录、SQLite控制元数据、稳定项目ID、授权与项目资源预算，见[安全](../../security.md)、[项目](../../projects.md)、[Docker](../../docker.md) | 商业账号、支付、套餐账本或多实例统一控制面已经交付 |
| App运行（原P10） | 能力合同1.1、框架无关Host API、Web/Wasm/Dedicated Worker与跨语言样例，见[App平台](../../app-platform.md)、[后端](../../extension-backends.md)和[公开接口](../../extension-api.md) | 所有Pi扩展钩子已跨边界代理、所有语言均可调用全部Node方法 |
| React宿主（原P11） | 生产宿主及内置App界面迁移、主题日/夜模式及三层查找，见[App](../../apps.md)和[配置面板](../../configuration-panels.md) | 所有第三方App必须用React、已经完成所有浏览器和真实安装验收 |
| 多Agent与工作会话 | 项目内Agent、默认模型与扩展配置、同项目派发、独立工作会话，见[Agent](../../agents.md)、[合作](../../collaboration.md) | 跨项目Agent协同或需要手动勾选成员才可工作 |
| 路径与执行 | 项目相对路径、活动项目惰性进程、Docker隔离与资源原位更新，见[路径合同](../../project-paths.md) | Docker是产品唯一形态、各平台任意原生扩展均已验收 |
| 当前共享 | 同实例来源、邀请、账号目录、外部WebDAV/SMB连接及rclone/FUSE原生Worker视图，见[文件来源](../../file-sources.md)；真实故障恢复、闲置读取、撤权和浏览器结果按[本轮报告](next-development-2026-11-11.md)登记 | SFTP/网盘连接、跨Pinory账号协调或两个完整实例端到端已交付；跨Pinory依用户确认归入下一阶段P2-A |
| 记忆与信息流 | 项目/Agent/本机记忆范围、真实增量显示、合作按需查看、有效用量独立汇总，见[记忆](../../memory.md)、[会话](../../sessions.md) | 供应商所有响应都有缓存字段、长期内存和缓存表现已经证明 |

正常运行路径中的旧单Agent迁移和旧路径回退已移除。NAS数据如需调整按用户安排手工处理；不增加旧格式运行兼容层。当前NAS迁移、真实安装与线上已加载版本本次没有复查。

## 历史验收记录

以下测试组有重叠，不可相加作为总覆盖量。证据保留在本目录assets中；日志保留原日期、路径和失败，不修改为本轮结果。

| 历史检查 | 实际记录 | 保留证据 |
| --- | --- | --- |
| 全套测试 | 普通组1704通过、5跳过、1次Docker清理超时；集成组34通过、17跳过。原全量退出码为1，不能写成全绿；单个失败场景复测通过 | [全量日志](assets/runtime-audit-2026-11-10/full-tests-final.log)、[Docker单例复测](assets/runtime-audit-2026-11-10/kernel-docker-rerun.log) |
| 领域与数据接口 | MCP计划、Tasks、身份、桥接、前缀/用量的针对性56项通过；后续合作、共享与Host API领域56项通过，不能混为同一全量回归 | [前次领域日志](assets/runtime-audit-2026-11-10/targeted-tests-final.log)、[后续领域日志](assets/runtime-audit-2026-11-10/current-domain-final.log) |
| 浏览器信息流 | 临时环境中实际Pi到React的增量、刷新期间工具过程、合作与工作会话流程通过 | [流式报告](assets/runtime-audit-2026-11-10/current-chat-stream.json)、[过程报告](assets/runtime-audit-2026-11-10/current-process.json)、[合作报告](assets/runtime-audit-2026-11-10/current-cooperation.json) |
| 记忆及缓存统计UI | Chromium临时发行环境7项通过；缺失缓存字段仅明细计数，不否定其他有效统计 | [记忆与统计报告](assets/runtime-audit-2026-11-10/current-memory-settings.json) |
| 应用重载与原件共享 | Tasks、文件App的真实读取和重复重载；接收项目保存后核对来源原件变化；删除链修正后的最终流程通过 | [最终文件流程日志](assets/runtime-audit-2026-11-10/reload-files-after-deletion-fix.log)、[最终临时项目清理](assets/runtime-audit-2026-11-10/reload/project-isolated-cleanup.json) |
| 空闲回收 | 实际等待六分钟，五分钟后Worker和业务子进程退出，重新打开及重载成功 | [空闲重开日志](assets/runtime-audit-2026-11-10/reload-idle-final.log)、[进程记录](assets/runtime-audit-2026-11-10/idle-process-retirement.json) |
| 取消、删除与回收 | 删除/取消22项普通测试与1项HTTP集成通过；目录缓存竞争、去重/淘汰测试通过 | [取消日志](assets/runtime-audit-2026-11-10/deletion-cancellation-tests.log)、[目录缓存日志](assets/runtime-audit-2026-11-10/file-cache.log) |
| 类型与构建 | 历史typecheck及临时发行构建通过；仍有大于500kB的chunk警告。全工作区diff检查受既有CRLF/空白影响未通过 | [类型日志](assets/runtime-audit-2026-11-10/current-typecheck.log)、[UI构建记录](assets/ui-interaction-2026-11-10/build-result.json) |
| UI响应式与账户页 | 桌面/手机尺寸Chromium记录，属于历史响应式证据，不是Safari或手机真机 | [账户页记录](assets/account-settings-2026-11-09/report.json)、[导航记录](assets/ui-interaction-2026-11-10/navigation/agent-navigation-result.json)、[布局记录](assets/ui-interaction-2026-11-10/workspace/result.json) |

失败与清理也保留：首次夹具未等待目录状态导致超时，修正后复测成功，见[夹具竞争记录](assets/runtime-audit-2026-11-10/launcher-fixture-race.json)。历史测试容器归属核对及临时目录清理限制见[容器记录](assets/runtime-audit-2026-11-10/orphan-test-container.json)、[清理记录](assets/runtime-audit-2026-11-10/cleanup.json)。这些不是本次新执行的机器清理。

### 缓存与模型中转

早期live-cache-newapi.json、live-cache-deepseek.json的夹具未验证实际模型，原供应商比较结论无效，不纳入有效证据；原始文件因下述清理限制暂留。修正后核对了Pi模型、请求模型和目标地址：

- GPT直连与DeepSeek各三次请求HTTP 200，第二、三次各有3328缓存Token。
- 三次合计比例约62.4%/62.1%，包含第一次冷缓存，不能代表长期会话应达到的比例，也不能证明所有变更不影响缓存。
- NewAPI原转发未删除usage，但使用response.read(16384)存在缓冲风险；历史授权操作已将GPT接回直接上游并停止转发。本次未再改网关或在用服务。
- 缺失字段不填成0；有效数据继续聚合，明细列出缺失请求数。延迟、缓存和Token开销是分别验证的指标。

证据：[GPT转发前](assets/runtime-audit-2026-11-10/live-cache-gpt-relay-before.json)、[GPT停止转发后](assets/runtime-audit-2026-11-10/live-cache-gpt-direct-stopped.json)、[DeepSeek核实模型后](assets/runtime-audit-2026-11-10/live-cache-deepseek-verified.json)。

## 运行与隔离选型记录

当前产品方向是基于Linux的AI系统，Docker只是现有严格隔离实现。继续支持Windows/macOS/Linux宿主，优先复用操作系统的权限、进程、资源与协议能力。历史沙箱方案比较不是重新实施另一套沙箱的任务。

2026-11-08 Windows原型比较：Core内Worker约262ms，项目进程内Worker约447ms，每活动项目进程约98MB。选择后者是为了项目原生cwd确定性，**并非性能更好**；没有300/1000活动项目容量证明。活动项目才惰性创建进程，最后一个模块释放后结束，不为每个登记项目常驻。后续后台Worker也按项目归属，原实验里跨项目池的做法不再代表当前合同。

历史原型脚本仍在tests/verification/compare-worker-topologies.mjs，可按临时环境重跑；原型报告曾放在E:/pinory-phase1-assets，本次未复查外部目录，不把它当可携带证据。另保留[相对路径跨Windows/Docker原型](assets/project-path-model-proof-2026-11-09.json)：这只证明标准文件API及模式切换的可行性，不是生产授权/Runner验收或I/O性能测量。

目前本机App模块空闲五分钟、插件一分钟，最多保留八个空闲模块；项目容器空闲三十分钟停止。模块占用含视图、调用、流和后台任务；不要通过无限保温掩盖冷启动。释放重试、租约收口、长期资源曲线仍需继续核对。Linux原生cgroup辅助代码存在不等于已完成三平台严格执行器验收；不将它描述为Docker的已交付替代品。

## 验证保留项与发行门槛

| 类别 | 剩余工作及验收边界 |
| --- | --- |
| Core合同与系统复用 | 当前公开合同及职责边界修正已有验证；Pi未支持钩子和新增来源协议按正式能力列表明确拒绝，后续新增能力单独开发，不静默退回Core执行第三方代码 |
| 文件来源与共享 | 同实例及外部WebDAV/SMB生产通路、原生Worker视图、动态接入/撤销、真实传输停顿、文件App和断开交接已有本轮实测；SFTP/网盘驱动未实现。跨Pinory账号协调与两个完整实例端到端归下一阶段P2-A，不再作为本轮前置任务 |
| 资源与性能 | 大量登记项目/来源不逐个扫描或常驻；CPU/RSS/句柄/连接/磁盘曲线；远程系统调用阻塞不能靠Promise超时假称已取消 |
| 现有体验复核 | 已有对应专项回归；过程展开、圆片节奏、审批整条点击及分工内联补验见上方收尾裁定。继续反馈的缺陷按维护处理，历史截图不作为最新产品预览 |
| 平台矩阵 | WSL原生ext4的Linux Node22独立成品已验证；macOS独立宿主、真正Safari/手机、Linux发行安装与NAS长期测试仍需相应记录。用户反馈未发现问题单独记录，不写成工程验收 |
| 安装和发行 | 独立Windows生产依赖树已在真实Node22/24复验，Linux重新冻结安装也通过；完整成品包、真实安装切换和最终发行验证仍需完成，本次不对NAS现状作推断 |

具体依赖、验证门槛与完成条件只维护在[下一步开发方案](../next-development-plan.md)，本页不复制另一套任务队列。阶段一功能开发按上方裁定收尾；暂缓的真机/真实切换项不妨碍独立商业后台开发，但不能据此宣称完整发行。安全、身份、数据或计费阻断须关闭后上线。

## 文档归并记录

| 原研究文档组 | 归并去向 |
| --- | --- |
| phase-1-open-source-development-plan、phase-1-app-runtime-and-ai-development-plan | 当前合同分归安全/项目/App/接口/路径等正式文档；实现和历史测试在本页；剩余项进入下一步方案 |
| phase-1-react-ui-redesign-plan、phase-1-react-ui-redesign-implementation | 当前界面/主题合同保留正式App与配置文档；历史证据精选保留；迭代日记删除 |
| project-runtime-path-contract、project-path-unified-design/implementation | 当前合同归入project-paths.md；历史原型与限制归本页；未来事项归下一步方案 |
| project-multi-agent-design/implementation、app-reload-and-public-rules | 当前Agent/合作/提示词合同归正式文档；重复实施日记删除 |
| extension-data-interface-inventory | 当前清单归extension-api.md |
| extension-host-interface-architecture、extension-interface-development-plan | 未完成合同收口归下一步方案N2，不冒充已有公共包 |
| file-sharing-and-sources-design、file-sharing-development-plan | 未完成来源/协议/交互方案归下一步方案N3，现有行为留正式合同 |
| os-runtime-reuse-audit、worker-topology-experiment、sandbox-comparison | 当前平台边界归architecture/project-paths等正式文档；历史选择与限制归本页；继续验证归下一步方案N1 |
| runtime-sharing-memory-audit、seven-workspace-fixes、stage-1-follow-up、ui-interaction-and-work-sessions | 有效结果与未执行项归本页，正式行为归领域文档，重复日志日记删除 |
| release-packaging | 发布操作归releasing.md，过期一次性操作移除 |

研究目录保留商业草案、产品商业架构、下一步Core方案、商业开发路线和独立竞品研究；不保留重定向空壳。有效证据与代表截图已归位verification/assets，重复调试产物的删除受下述限制；不能据此宣称所有原始垃圾已经清空。测试新输出放verification/assets，不再写回research。


## 编码前的文档整理与清理记录

以下是本轮编码前的文档整理记录。后续源码与运行验证另见本轮实施报告，不能将这里的“未运行”误读为当前没有执行测试。

2026-11-11已将23份被替代的研究文档删除，1份路径原型报告迁入验证资料；研究文档合并后保留5份。已实现合同整理到正式architecture、project-paths、extension-api与releasing文档，原有领域文档同步修正。商业草案正文和观点保留，只修复迁移后的一处链接；根README不修改。

当时历史有效资料已从research移入verification/assets，但删除重复截图/日志的命令被自动审批拒绝：首次批量清理及第二次74个精确文件路径清理都只返回blocked by policy，未提供更具体原因，未绕过限制。以下是当时记录的原始位置，不作为当前待删清单：

- F:/Pinory/docs/research/assets/：app-reload、multi-agent、seven-fixes的旧证据，共74个文件。
- F:/Pinory/docs/verification/assets/runtime-audit-2026-11-10/：包含明确无效的早期缓存报告和部分重复调试记录，未执行筛选删除。

后续整理已将整个docs/verification归入docs/research/verification，并核对两个旧目录均不再存在。当前有效证据在本目录assets内；本轮实际清理及受阻的精确路径以[最新实施报告](next-development-2026-11-11.md)为准，不按历史路径删除现存证据目录。

本次实际验证为文档链接/锚点、JSON示例、公开方法清单与校验脚本语法；不运行模型请求、真实服务或业务升级。check-docs原先仅解析HTTP文件内case，漏掉已统一分发表的实现；现同时核对两个实现来源，未改生产接口或授权。


### 文档整理时的校验结果

- check-docs.mjs通过：55份Markdown、412个本地链接、43个JSON示例、43项Host API方法；不是运行时集成测试。
- 7个脚本通过node --check：文档检查器和6个仅调整证据输出位置的验证脚本。
- 新文档引用的10个关键源码/发布脚本路径均存在；没有指向已删除研究文档的活动链接。
- 相关文档和工具范围的git diff --check在cr-at-eol规则下通过，Git仍提示LF/CRLF转换；不宣称整个脏工作区已通过审计。
- 根README的SHA-256与本次初始值一致；商业草案逆向恢复唯一迁移链接后的SHA-256也与初始值一致，确认正文未改。
- 本次未启动服务、模型、容器或业务升级；删除23份研究文档，迁移1份原型报告，剩余5份研究Markdown。74份旧产物及部分已归档冗余产物仍受清理限制。

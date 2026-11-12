# 项目内 Agent 合作与文件共享

一个项目是一个 AI 系统。项目内 Agent 共用项目文件、扩展和执行环境，身份、偏好与会话分别管理，见 [多 Agent](agents.md)。内建合作只调度同项目 Agent；跨项目仅提供文件共享。

## 合作范围

发起者提供目标、参与 Agent、分工和交付要求。`resources` 是可选文件位置提示，不是副本或新授权。所有参与者本来就能访问授权项目，无需专门协作目录。项目位置用 `reports/result.csv`，`./` 输入等价；共享原件用 `pinory-share://<share-id>/...`。不递归扫描分工目录，不创建临时跨项目共享。

用户直接用自然语言让 Agent 分工，Skill 也可指定参与 Agent；聊天顶栏和输入框不设手动添加合作入口。只有一位 Agent 也能另开临时工作会话，使用该 Agent 自己的配置，不创建临时 Agent 身份。`collaborate.list` 返回 `currentAgent` 和其他可用成员。`dispatch` 接受分工后立即返回，主 Agent 可继续独立步骤；没有独立工作时用 `wait` 等待结果，不能循环查询。不传 `taskId` 时由分工建立任务；分工省略 `agentId` 时使用当前 Agent。后续查看、取消和读取产物才使用返回的任务 ID。旧的 `request` 仅建记录、不执行，现已移除。

分工显示在发起它的那次「思考与执行」中，与工具执行记录并列，以图标、Agent、任务摘要和状态表示。点击原位展开处理过程；单个分工直接显示过程，多个分工各自展开。任务参数与原始返回折叠在「原始调用」中。顶栏、输入框和左栏均不设合作列表或工作会话入口，不展示整个项目的任务中心。

展开只读取已有原生 Pi 工作会话，不切换 Agent、不恢复执行、不调用模型，也不把工作过程复制进主会话上下文。默认呈现实际思考、工具和回复，不铺开发给工作会话的内部调度说明。多个已展开记录分别持有各自的数据，切换会话会取消旧读取。当前会话没有分工就不查询；有未结束分工或来源 Agent 仍在执行时，使用一个五秒刷新器，只读当前会话的摘要及已展开的未结束详情，收起后停止读取该详情。页面隐藏、卸载或全部结束时停止刷新；「需要处理」也不持续轮询。手动刷新只读取历史，不重新提交任务。

参与者使用自己的模型、规则及扩展选择，在独立 Pi 工作会话处理，不占用用户聊天。不再设置独立的只读／处理分工开关；目标 Agent 使用自己的有效能力，同时继承来源及父调用已有的权限上限。扩展不能借目标 Agent 扩大项目配置、网络或凭据权限，不能嵌套派发。

## 扩展合同

Node、Worker 和进程 Host API 使用同一合同。处理者必须是本项目已登记、未归档的 Agent。后台 `host.agent.list()` 可列出成员，不授予创建或删除的管理权。

```ts
const task = await client.startCollaboration({
  messageId: crypto.randomUUID(),
  instruction: "核对报价并保留修改依据",
  agents: [{ agentId: reviewerId }],
});
const accepted = await client.dispatchCollaboration(task.id, [{
  key: "check-prices", agentId: reviewerId,
  instruction: "核对报价并记录差异", resources: ["quote.md"],
}]);
// 此处可继续独立工作；只有依赖分工结果时才等待。
const result = await client.waitCollaboration(accepted.taskId);
```

成员合同为 `{agents:[{agentId}]}`；分工为 `{key,agentId,instruction,dependsOn?,continueBranchId?,resources?}`。后台方法是 `collaboration.start/read/dispatch/wait/cancel`，参数不能更换项目身份。不再提供 `selectCollaboration`、选择授权回执或 `purpose`。App／插件仍检查有效来源与 Agent 调用权限；后台调用仍需后台启用设置。前端 SDK 和后端 Host API 的明确成员合同不使用工具端的省略参数简写。

同 key 重交复用已接受分工，内容变化报错。追加用新 key。`dependsOn` 成功后才继续；独立成员并行，同一成员串行并复用任务工作会话。`continueBranchId` 只能续接本任务已完成的合法工作会话。`dispatch` 先验证并登记分工，返回 `{taskId,status,branches:[{branchId,key,agentId,status}]}`，不等待模型完成。任务自己的取消控制器管理已接受工作；派发请求断开不会误停任务。`wait(taskId,branchIds?)` 只等待调用时已存在的指定分工（省略时为当时的全部分工），返回有界结果摘要；不轮询、不调用模型，取消等待不等于取消分工。`read` 读取完整状态。

Agent 的接续复用 Pi 1.4.0 原生 `turn_end`、`agent_before_settle` 和边界 `custom_message`：工具结果记录已接受/已领取的分工 ID。主 Agent 可先继续其他工具；准备结束本轮时，对尚未领取的分工统一等待，交给 Pi 提交隐藏的有界结果消息并继续原生模型循环。结果到达前不循环调用模型查询。显式 `wait` 或读取已结束摘要已经领取的结果不再次自动交付；一次接续的结果正文约 6,000 估算 Token，完整工作过程仍只在详情按需读取。稳定系统提示词和工具定义不随任务改变。

主会话停止或关闭执行实例会取消仍在运行的所属分工；单纯关闭 App 视图、切换会话或前端重连不取消。恢复会话只重建当前原生分支上的领取状态，收据绑定原来源会话，普通分叉不接管原会话任务。宿主重启后未知执行标为需处理，不重放。投递与收据由 Pi 的同一条持久化消息承载，不再另建通知队列；这不承诺进程崩溃时外部文件操作与模型调用具备跨系统的恰好一次事务。独立 App 任务由扩展用 `read/wait/cancel` 管理，不注入无关用户会话。

## 并发、成本和回收

前台、扩展 Agent 工作和合作共用全局 4、每项目 2 个名额，等待队列最多 128 项。协调者等待分工时让出名额，返回前重新取得。模型等待期间不持文件锁或数据库事务。Agent 不各建容器，不延长原有扩展保温及空闲回收。

每批最多 8 个分工，任务最多 24 步，依赖无环。每项目最多 256 项记录、64 项未结束任务。达到记录上限时，按统一删除流程回收最早已完成或已停止的任务，包括其工作会话、索引和产物；未完成任务保留。单产物最多 1 MiB，项目产物预算 128 MiB。不设置合作专用的固定请求数和 Token 总额；模型上下文、订阅额度及宿主运行资源约束继续生效。

一次等待/自动接续的结果正文合计约 6,000 估算 Token（ID、状态、用量等结构字段另计），摘要、产物和文件均分页。续接复用 Pi 原生会话、稳定工具定义及来源身份；缓存命中由供应商决定。分别记录输入、输出、缓存读写、请求数和费用，不增加额外总结模型。

任务、产物和工作会话索引在 `.pi/pinory/agent-state.sqlite`，会话在 `.pi/agents/<agent-id>/sessions/`。数据库按需打开和空闲释放，不扫描全部项目。重启将执行结果未知的分工标待处理，不重放副作用。不自动搬迁旧单 Agent 会话或导入旧跨项目任务；旧部署离线手动处理。

执行复用 Pi SDK 独立会话，不采用官方子 Agent 示例的每任务独立 CLI 进程和每次重新发现配置。工作结束就销毁 Pi 执行实例、取消监听并释放执行名额；保留的是磁盘记录，不是常驻线程。分工记录归发起它的主会话所有。删除主会话（包括会话列表的按天清理）先停止来源执行并阻止该来源新建分工，取消并等待其分工退出，核对工作会话的 `pinory.collaboration` 所有权后移入各 Agent 会话暂存，再删除任务登记、工作会话索引和产物，最后归档主会话。普通分叉、其他会话、独立 App 任务、业务原件和长期共享保留，不把删除分工理解为回滚文件修改。

删除出错保留主会话及未完成删除的任务登记，允许重试；此前已成功清理的记录不会恢复，这不是跨文件和数据库的原子事务。会话暂存沿用七天规则，在后续删除时惰性清理，不增加全项目扫描或后台清理定时器。目前没有回收站恢复界面，手动移回 JSONL 也不会重建已删除的任务索引或产物。

独立 App 任务仍可通过获准的 Host API 管理。宿主管理接口保留 `POST /api/workspace/tasks` 的 `remove/cleanup`，清理仅匹配指定项目、Agent 中超过保留天数的已结束任务，逐项报告错误；不向扩展开放宿主管理权，也不为这些接口添加项目合作列表。

## 独立文件共享

共享管理通过通用后端 `host.files.sources()`；Node、Worker 和 HTTP 使用同一领域规则，任何 App/插件均可申请 `file-sharing`（内核 `fs.share`）权限。文件 App 自己实现「管理共享位置…」表单、来源分组树和接收交互，Core 不持有文件管理页面状态，也不按 App 名称提供特权。旧 `/api/file-sources` 和前端 `manageSharedFiles()` 已删除，不保留别名。

请求提供 `list/recipients/browse/save/remove/accept/decline/reinvite`。列表与接收者按 `cursor/limit` 分页；修改、撤销和接收带 `id/revision`。创建传项目相对原件位置及 `{id,access:"read"|"edit"}` 接收者。个人本机接收者为 `project:<id>`，只列当前用户所属项目；云端/企业必须由可信账号目录返回 `account:<id>` 并解析实际绑定项目，不能退回枚举全部项目。账号目录未接入时返回空列表或明确拒绝创建，不泄漏宿主项目清单。

来源管理先检查 `file-sharing`，浏览和创建还检查原件位置的普通文件读取权。这些规则由同一个 Core 授权入口执行，扩展经 Agent 查询 `list/recipients/browse` 也不能绕过；扩展经 Agent 修改共享授权仍直接拒绝，必须使用自身获准的公共接口。直接项目 Agent 的主动管理不依赖文件 App。

新邀请为 `pending`，接收后 `accepted` 才进入可用来源和真实文件授权；拒绝/断开变为 `declined` 并停止后续访问。来源方可以重新邀请，重新接受前没有文件权限。接收方响应不包含其他接收者名单。更新一项只事务更新该共享，不装载重写来源项目的所有共享。扩展来源不能通过调用 Agent 绕过权限；直接 Agent 与扩展使用同一管理服务。设置中的「权限」只管理能力，不承担文件 App 业务表单。

共享发起方指定原件、参与项目及只读/编辑用途。接收项目 Agent 和扩展在授权内访问同一原件，不复制。单文件不开放邻居；不能把 `.pi`、`.git` 内部位置作为分享来源；目录范围内的文件按既有项目与扩展配置权限执行，宿主控制数据不属于可分享项目资源。撤销阻止后续操作，不能撤回已读内容或已完成修改。Core 动态解析文件引用，无需整盘挂载或重建项目容器。

```ts
const original = await host.files.request({ action: "read", path: "quote.md" });
if ("version" in original) {
  await host.files.request({ action: "commit", path: "quote.md",
    text: "更新后的正文", expectedVersion: original.version });
}
```

宿主接口提供版本检查、短锁和原子替换。新文件重名失败，已有文件提交带最新 `expectedVersion`。原生 fs、Shell 和外部程序不遵守宿主短锁，需自行协调；数据库用事务。逻辑共享不会自动成为任意语言的进程挂载，通过 `files.request()` 操作，不能由 `files.path` 转原生目录绕过授权。

接口支持 `locations/inspect/stat/list/search/read/readBinary/commit/mkdir/move/delete`。`stat` 只读取一个已授权条目的元数据，不枚举父目录；创建或移动后的结果不依赖目标恰好位于目录第一页。`list/search` 的已筛选条目自带本次 `canWrite/canDelete` 提示，消费者不需要重复查询同一批权限；旧提示不能授权未来操作。JSON 读取/提交上限 15 MiB，移动/删除一次最多 100 项，递归预检最多 50,000 项。跨卷移动拒绝并保留原件。HTTP 单次 JSON 仍限 4 MiB。二进制创建另走 `files.upload({path,body,contentLength?,signal?})` 或 HTTP `POST /v1/files/upload?path=...`，使用背压及同目录临时文件，成功后原子创建且不覆盖已有文件；取消、超限、失败清理临时文件。它不是无条件的大文件下载/覆盖接口。

本地上传默认不限；可信部署 Provider 可限制实际单次上传字节数、指定项目总容量。总容量必须由原生文件系统配额适配器覆盖原生程序、Shell 和受管写入；缺少适配器明确失败，不能通过遍历项目求和或只限制上传冒充总容量。扩展和项目设置不能改此策略，没有本地配置 UI。

来源列表只枚举授权元数据，不逐一连接或探测目录。目录浏览延续真实原生目录句柄，使用绑定调用者、来源、路径和过滤选项的不透明游标；不重扫前缀、不做全目录排序，页内排序不代表全目录有序。游标轮换、过期或权限撤销后必须从首屏重新读取，不能解析或持久保存。Core 的受管浏览使用有界系统执行线程；文件 App 自己的原生目录分页在 App 内完成，不为普通本地枚举增加 Core RPC。二者都不是完整远端故障隔离承诺。来源登记变化通过通用 `pinory/notifications/file-sources-changed` 事件通知当前项目已打开 App，SDK 的可选 `fileSourcesChanged` 回调由 App 决定如何更新视图，不与普通文件内容刷新混为一谈。

同 Pinory 原件既支持受管接口，也支持绑定 Worker 惰性取得 WebDAV/FUSE 原生来源视图。只读由系统执行，撤权停止持有来源的真实执行所有者。外部 WebDAV/SMB 连接已接入；SFTP、网盘连接及跨 Pinory 账号协调未提供。`file-source-contract.ts` 的未注册 Provider 类型不是可用入口。具体路径、故障与回收合同见[文件来源](file-sources.md)。

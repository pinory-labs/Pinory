# 项目内 Agent 合作与文件共享

一个项目是一个 AI 系统。项目内 Agent 共用项目文件、扩展和执行环境，身份、偏好与会话分别管理，见 [多 Agent](agents.md)。内建合作只调度同项目 Agent；跨项目仅提供文件共享。

## 合作范围

发起者提供目标、参与 Agent、分工和交付要求。`resources` 是可选文件位置提示，不是副本或新授权。所有参与者本来就能访问授权项目，无需专门协作目录。项目位置用 `reports/result.csv`，`./` 输入等价；共享原件用 `pinory-share://<share-id>/...`。不递归扫描分工目录，不创建临时跨项目共享。

用户直接用自然语言让 Agent 分工，Skill 也可指定参与 Agent；聊天顶栏和输入框不设手动添加合作入口。只有一位 Agent 也能另开临时工作会话，使用该 Agent 自己的配置，不创建临时 Agent 身份。`collaborate.list` 返回 `currentAgent` 和其他可用成员。`dispatch` 一次完成任务创建与执行，不传 `taskId` 时由分工建立任务；分工省略 `agentId` 时使用当前 Agent。后续查看、取消和读取产物才使用返回的任务 ID。旧的 `request` 仅建记录、不执行，现已移除。

输入框上方仅在存在未结束任务时显示一条分工状态，结束后收起，不在会话顶部长驻已结束任务。点击可查看分工、错误和结果；「查看工作过程」按需读取原生 Pi 工作会话，不切换 Agent、不恢复执行、不调用模型。有工作记录时，左栏会话列表底部显示「工作会话」入口，即使来源会话已删除仍可查看、管理。列表按当前 Agent 或项目内全部查看，初次最多 64 项，按需加载至 256 项。切换、进度、读取、取消和重连不重新提交任务或调用模型。

参与者使用自己的模型、规则及扩展选择，在独立 Pi 工作会话处理，不占用用户聊天。不再设置独立的只读／处理分工开关；目标 Agent 使用自己的有效能力，同时继承来源及父调用已有的权限上限。扩展不能借目标 Agent 扩大项目配置、网络或凭据权限，不能嵌套派发。

## 扩展合同

Node、Worker 和进程 Host API 使用同一合同。处理者必须是本项目已登记、未归档的 Agent。后台 `host.agent.list()` 可列出成员，不授予创建或删除的管理权。

```ts
const task = await client.startCollaboration({
  messageId: crypto.randomUUID(),
  instruction: "核对报价并保留修改依据",
  agents: [{ agentId: reviewerId }],
});
await client.dispatchCollaboration(task.id, [{
  key: "check-prices", agentId: reviewerId,
  instruction: "核对报价并记录差异", resources: ["quote.md"],
}]);
```

成员合同为 `{agents:[{agentId}]}`；分工为 `{key,agentId,instruction,dependsOn?,continueBranchId?,resources?}`。后台方法是 `collaboration.start/read/dispatch/cancel`，参数不能更换项目身份。不再提供 `selectCollaboration`、选择授权回执或 `purpose`。App／插件仍检查有效来源与 Agent 调用权限；后台调用仍需后台启用设置。前端 SDK 和后端 Host API 的明确成员合同不使用工具端的省略参数简写。

同 key 重交复用已接受分工，内容变化报错。追加用新 key。`dependsOn` 成功后才继续；独立成员并行，同一成员串行并复用任务工作会话。`continueBranchId` 只能续接本任务已完成的合法工作会话。`dispatch` 返回状态和本批结果摘要，完整状态由 `read` 获取。

## 并发、成本和回收

前台、扩展 Agent 工作和合作共用全局 4、每项目 2 个名额，等待队列最多 128 项。协调者等待分工时让出名额，返回前重新取得。模型等待期间不持文件锁或数据库事务。Agent 不各建容器，不延长原有扩展保温及空闲回收。

每批最多 8 个分工，任务最多 24 步，依赖无环。每项目最多 256 项记录、64 项未结束任务。达到记录上限时，按统一删除流程回收最早已完成或已停止的任务，包括其工作会话、索引和产物；未完成任务保留。单产物最多 1 MiB，项目产物预算 128 MiB。不设置合作专用的固定请求数和 Token 总额；模型上下文、订阅额度及宿主运行资源约束继续生效。

整批回传约 6,000 估算 Token，摘要、产物和文件均分页。续接复用 Pi 原生会话、稳定工具定义及来源身份；缓存命中由供应商决定。分别记录输入、输出、缓存读写、请求数和费用，不增加额外总结模型。

任务、产物和工作会话索引在 `.pi/pinory/agent-state.sqlite`，会话在 `.pi/agents/<agent-id>/sessions/`。数据库按需打开和空闲释放，不扫描全部项目。重启将执行结果未知的分工标待处理，不重放副作用。不自动搬迁旧单 Agent 会话或导入旧跨项目任务；旧部署离线手动处理。

工作结束就销毁 Pi 执行实例、取消监听并释放执行名额；保留的是磁盘记录，不是常驻线程。详情底部可以手动删除整项任务及其工作会话，先停止并等待分工退出，核对 `pinory.collaboration` 所有权后移入各 Agent 会话暂存，再删除登记、工作会话索引和产物。用户聊天、业务原件和长期共享保留，失败保留登记供重试。

列表底部「按天清理已结束记录…」输入天数后确认，默认 30 天。按任务最后结束／更新的时间筛选，范围跟随「当前 Agent／项目内全部」；只清理 `completed/failed/cancelled`，保留进行中和 `needs_attention`。它复用手动删除流程，出错逐项报告、保留未能删除的记录。暂存文件继续按既有规则，在后续删除时清除进入暂存超过七天的文件；不增加全项目扫描或后台清理定时器。宿主管理接口为 `POST /api/workspace/tasks`，`{projectId,action:"cleanup",days,agentId?}`，不向扩展开放宿主管理权。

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

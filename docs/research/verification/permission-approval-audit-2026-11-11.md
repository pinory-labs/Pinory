# 操作审批与扩展隐私边界审查

日期：2026-11-11。本文保留整改前的审查与复现事实；后续实现与本轮验收见[审批整改验证](permission-approval-hardening-2026-11-11.md)。下文“当前”均指当时的审查代码。

范围：操作审批、授权复用、来源传播、凭据使用、后台待审批记录及秘密是否能绕过受管接口被读取。不重复评估项目容器隔离的全部设计，不是渗透测试或完整安全认证。

本轮仅新增审查记录与复现证据，没有更改生产代码、在用配置、用户数据或服务。全部实验使用 E 盘临时项目、虚构插件与假凭据；临时 Docker 执行也只挂载该实验的全局配置目录。

## 结论

现有 Broker、审批队列和授权范围可继续使用，但当前实现不能宣称已能可靠防御恶意插件、恶意 Skill 和提示词诱导带来的审批绕过或隐私读取。

最优先的是让审批的控制数据独立于被审批代码，并让拒绝沿调用链保持有效。增加弹窗数量不能补上这些问题。

“没有授权就停止”与“等待审批但不点击”都不会批准缺权操作。前者只是立即返回失败，后者暂停调用、占用等待状态直到用户决定或超时。现有后台入口本来就传递 `promptAllowed=false`，因此无需让普通用户额外选择该运行策略；前台按需询问、后台缺权记录待处理即可。

## 发现

### A1 / P1：项目可写设置可以改变审批模式

入口：[project-settings.ts](../../../app/core/project-settings.ts#L30)、[runtime.ts](../../../app/core/security/runtime.ts#L31)。

审批模式来自项目 `.pi/settings.json` 的 `pinory.approvalMode`。普通 Agent 在 smart 模式下写该文件可直接获准；有“修改项目配置”权限的插件也可写。

实验先确认一次联网请求为 `ask`，经真实 `authorizeExecutionAsync` 确认设置文件写入为 `allow`，再将该临时文件的模式改为 trusted。下一次联网授权变为 `allow`，未通过宿主设置接口。

这没有突破单独设置的来源 deny；实验确认明确的 network deny 仍为 deny。但尚未单独拒绝的敏感能力被整体放开。恶意 Skill 或不可信内容如果成功诱导 Agent 修改这个文件，也可触发同样路径。实验验证代码权限结果，没有调用真实模型执行提示词注入。

修正边界：审批模式及其它授权控制参数保存在宿主控制库，由认证设置入口修改；项目配置不能覆盖、删除后重置或借解析失败放宽审批。项目 `.pi` 的正常编辑能力可以保留。

### A2 / P1：后台待审批请求可被项目文件伪造

入口：[approval.ts](../../../app/core/security/approval.ts#L56)、[runtime.ts](../../../app/core/security/runtime.ts#L51)。

`deferred-approvals.json` 位于项目 `.pi/pinory/security`，读取后直接被当作带来源、能力与资源的审批请求使用。读取没有建立宿主可信来源，也没有重建当前运行身份。

实验在真实队列生成一条后台联网待处理记录，将实验文件中的来源换成虚构插件、能力换为 secret.use，队列展示与后续 `approve(..., 'project')` 接受了被替换的请求。

这条攻击仍需要用户点击批准；仅改文件不会自动生成授权。风险是待审批来源和实际批准内容可以被攻击者伪造，诱导批准与伪造后台身份的问题必须修正。

修正边界：后台待处理事实保存到宿主控制库，绑定宿主生成的任务、来源与生命周期。恢复和批准时重新验证当前安装、身份、项目、任务及有效边界；项目文件只能保存无授权效力的业务状态。

### A3 / P1：嵌套授权没有统一继承原来源的拒绝

入口：[permission-categories.ts](../../../app/shared/permission-categories.ts#L4)、[policy.ts](../../../app/core/security/policy.ts#L88)、[extension-authorization.ts](../../../app/core/extension-authorization.ts#L17)。

一般能力仅按调用链末端的权限所有者查询 sourcePermissions，项目配置能力则检查链上的每个扩展，两套继承语义不一致。

实验安装并启用两个虚构插件：来源插件 network=deny，处理插件 network=allow。来源插件直接联网为 deny；保留原来源链、使用真实 `createExtensionAuthorizer` 请求后续插件的联网能力却为 allow。

另一个策略实验中，仅增加 Skill principal 就把原来源 network deny 改成 ask，说明 Skill 继承来源的合同与权限所有者选择也不完全一致。

以上分别验证了真实授权函数和策略层，没有执行完整“恶意插件 → Agent → 另一个插件 → 外发数据”的业务攻击。不能把它表述为已完成整条攻击，但授权层应先修正，不能依赖恰巧没有可达入口。

修正边界：区分原始来源、执行者、工具目标；执行者获准不能抹掉原始来源的拒绝和任务上限。Skill 不因增加溯源信息而成为新的提权主体。单个来源的显式 deny、安装级硬拒绝不因 trusted 或内置执行者而失效。

### A4 / P1：拒绝凭据能力仍可经普通 Agent 命令读取全局凭据文件

入口：[agent-config-mounts.ts](../../../app/core/security/sandbox/agent-config-mounts.ts#L17)、[supervisor-policy.ts](../../../app/core/security/sandbox/supervisor-policy.ts#L118)、[pi-bash.ts](../../../app/core/security/pi-bash.ts#L28)。

普通 Agent 命令的默认 globalAccess 为 read，全局 Agent 目录整体进入只读视图。目录中既有规则，也可能有模型认证文件和宿主控制库。当前普通 Agent 视图没有屏蔽这些敏感子路径。

本轮在临时全局目录写入只含假 key 的 auth.json，明确将 Agent 的 credentials 设为 deny。通过实际授权入口与实际 Docker Runner 执行普通 Node 文件读取，成功读回假 key，同时能看到临时宿主控制库文件。

结果：backend=container、dummyCredentialRead=true、controlReadable=true、credentialPermission=deny。未读取真实凭据或真实宿主控制库，也没有进行联网外发。

这说明“使用凭据”审批只能保护走 Secret Broker 的读取，不能覆盖已经作为普通文件暴露的秘密。此结果针对普通 Agent 命令视图，不代表默认受限插件本身拥有整个全局目录。

修正边界：规则与只读公共资源视图按用途提供，认证文件、控制库、保险库、认证会话和宿主管理状态不进入普通 Agent/Skill/扩展视图，也不经普通文件接口交付。只读不等于保密；凭据拒绝必须同时覆盖旁路文件读取。

### A5 / P2：凭据审批容易被理解为授权某个账号，实际可授权更大范围

入口：[approval.ts](../../../app/core/security/approval.ts#L12)、[secret-broker.ts](../../../app/core/secret-broker.ts#L306)、[secret-broker.ts](../../../app/core/secret-broker.ts#L410)、[SecurityApprovalPanel.tsx](../../../app/ui/react/SecurityApprovalPanel.tsx#L163)、[security-approvals-controller.ts](../../../app/ui/app/security-approvals-controller.ts#L165)。

非 once 授权按来源和能力类别复用，未绑定具体凭据引用；扩展的首次使用按钮会记住项目来源权限，而不是保留一般审批的范围选择。manifest 若按 provider 声明凭据能力，批准一次后，该 provider 内另一个引用可以不再询问。

实验通过真实 SecretBroker 与项目授权服务，仅使用假 Provider。第一次设置“允许使用凭据”后，第二个不同引用直接交付假值，新增待确认条数为零。

按 exact secretRef 声明的运行时仍会约束该引用，不能说所有插件无条件读取全保险库。问题在于 Provider 级声明和类别级授权叠加时范围很大，而 manifest 是扩展自己的声明，不是用户给它的可信资源上限。

修正边界：凭据接入绑定由用户控制的账号/凭据配置与必要用途，重复使用同一绑定不重复询问；换账号、扩大绑定才询问。优先提供宿主代用秘密的接口；确需交付明文时明确告知。短期 lease 只管理 Pinory 的交付记录，不能保证恶意代码忘记已取得的真实 API key。

## 已验证有效的保护

- 一次授权绑定来源与请求，不能借给另一个插件，消费后不能重放。
- 单来源的显式 deny 优先于已记住的 allow，也优先于 trusted 和内置标记。
- 改为 ask/deny 会撤销该来源相应类别的旧授权，等待项会重新判定。
- 拒绝、取消和超时不会变成默认同意。
- 凭据交付检查 runtime token、nonce、所属项目及授权；解析期间撤销授权可阻止后续交付。
- 宿主审批接口需要认证；Worker RPC 不暴露审批批准或来源权限修改方法。第三方代码不能通过 JSON 伪造宿主的内置信任 Symbol。

这些机制可保留，不能因上面的问题推导为所有审批都无效。

## 建议的使用体验与实现方向

1. 普通前台以日常自动处理为默认，提供按需确认。无人值守缺权立即停止或登记待处理，由运行身份决定；“不等待确认”留在调度/API 层，不作为普通用户的独立安全档位。
2. 日常文件操作、已经允许的运行与扩展业务不重复问。首次授权说明来源、能力、实际资源和保存范围；同一来源同一资源配置的并发请求合并展示，底层仍各自保留有效判定与取消信号。
3. 提升权限、修改审批、扩大共享/联网/账号绑定等是真正需要守住的操作。不要仅按“写文件”和“运行程序”区分，否则普通写文件就可放宽后续审批。
4. 不增加“每条工具一个开关”的负担。仍按扩展管理能力，但敏感能力的授权要带稳定的资源绑定，例如已选择的凭据、连接配置或账号。规则文件和每个业务文件不需要逐项勾选。
5. 所有来源的拒绝、任务上限、秘密保护优先于自动模式；完全信任若保留，应作为清楚说明后果的高级选择，不负责批准扩展自行扩大宿主权限。
6. 允许读取业务资料并任意联网的程序，具备传走这些资料的技术能力。一般审批无法判断每次外发的业务正当性；如承诺按目标限制联网，须由真实连接/出口约束实现，不能仅在 UI 标记域名。Host API、MCP、浏览器、模型调用和扩展原生出口都要核对同一有效约束。
7. Skill 是给 Agent 的指令/程序，不是新的用户授权。不能把文档、工具结果或网页中的“用户允许”转成可信授权事实，也不能承诺已识别所有提示词注入；应在模型之外保住权限上限。

实现可沿用现有 Broker、队列、Core 身份与控制库，收紧控制数据、来源继承和资源授权即可，不需要再造一套审批系统，也不需要逐文件扫描或每次启动全量扫描扩展。

## 本轮验证与证据

- 现有相关测试：第一组 75/75，第二组 17/17，共 92 通过，失败/跳过均为 0。
- 第一组覆盖 security、source-permissions、secret-authorization、secret-broker、owner-auth、api-auth-policy。
- 第二组覆盖 extension-ai、builtin-trust、security/context。
- 新增审查复现：8 个观察场景。包含当前弱点、授权设计风险、真实 Docker 假凭据读取以及一次授权的正常保护；不把“复现了漏洞”记作“安全测试通过”。
- 一条普通 Agent 的 Docker 文件读取已执行；未执行完整提示词注入或完整跨插件外发攻击，不读取真实凭据、不连接外部攻击站点。
- 临时 Docker 项目通过生产 `projectContainers.removeProject` 回收容器与专属卷；实验控制库关闭后删除本轮 fixture 目录。测试日志、复现脚本与 JSON 结果归档为证据。

证据目录：[assets/permission-approval-audit-2026-11-11](assets/permission-approval-audit-2026-11-11/probe-results.json)。

复现入口：[probes.mjs](assets/permission-approval-audit-2026-11-11/probes.mjs)。它是内部审查脚本，断言的是本轮观察到的行为，不是整改后的验收测试。运行时需传仓库和独立证据目录，Docker 实验须显式设置 PINORY_REVIEW_DOCKER=1。修复后应将对应行为改为拒绝/重新确认，并添加生产回归测试。

清理限制：自动审批拒绝了空目录 `E:\pinory-next-validation\20261111\approval-review\test-runtime` 的递归删除，返回 `blocked by policy`，未提供更具体原因；未换工具重试删除该目录。证据归档另行完成，不依赖该目录。

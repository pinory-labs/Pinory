# AI 操作权限与执行隔离

本页是 Pinory 权限系统的统一规则，适用于 Agent、App、插件、Skill、MCP、浏览器和后台服务。权限在宿主管理的执行入口生效，不为具体应用制定例外。

App、插件和 Skill 共用宿主的项目路径边界；扩展清单不再自设一般目录权限。本页同时说明路径边界、运行位置和操作确认。

跨语言业务进程与 Node 后台共用这些规则。进程必须在选择的 Runner 内启动；反向 Host API 使用实例专用凭据和宿主签发的请求上下文，不能用请求参数冒充项目、扩展或调用链。隔离和当前权限不能因更换语言而降级，详见[后端执行合同](extension-backends.md)。

## 先这样用

点击侧栏底部第一项 **设置**，在展开的菜单选择 **权限与文件**。权限设置属于宿主；任务从任务 App 打开。确认「当前项目」是你要操作的项目，权限按项目保存；默认打开方式是全局设置。

升级代码后，正在运行的后端需要正常重启一次加载新接口和执行程序。之后保存隔离环境配置不需要再重启。

如果是自己的项目、希望先看懂审批：

1. 「运行位置」选 **这台电脑**。
2. 「什么时候确认」选 **修改文件、运行命令等先确认**。
3. 点页面底部的 **保存设置**，保存当前项目权限及本页修改的文件关联。
4. 让 AI 运行简单命令，例如 `node --version`。AI 会暂停这条操作。
5. 聊天输入框上方出现一条「等待确认」提示。点 **查看**，核对来源、目标和为何确认；允许范围保持 **仅这一次**，点 **允许**。
6. 原命令继续执行，AI 收到真实结果；不用重新发送任务。

普通文件读取不打断你。修改文件、运行命令、启动插件和调用外部工具等会要求确认。点「拒绝」或默认 30 秒内未处理，这次操作停止，AI 收到拒绝或超时结果。调用者可指定人工等待时间，`null` 表示等待到响应或取消。超时后需要重新发起操作。

习惯后可改成 **日常操作自动通过**，减少日常开发打断。希望所有操作都不审批时选择 **完全信任（无需任何审批）**。这两种模式的含义不同，见下表。

## 两个设置分别管什么

「运行位置」决定命令和工作进程在哪里执行；「什么时候确认」决定运行前是否需要你批准。批准不会安装隔离环境，也不会扩大目录边界。

| 运行位置 | 实际效果 | 适合的情况 |
| --- | --- | --- |
| 这台电脑 | 使用本机已有程序。做权限检查、环境过滤、超时和进程清理；Windows 使用 Job Object 管理进程树。没有完整的文件和网络隔离。 | 自己信任的项目、插件和日常开发 |
| 隔离环境 | 命令和工作进程必须经过已配置的 Docker/Podman、Linux bubblewrap 或 macOS sandbox-exec。找不到或无法启动时拒绝执行，不回退到本机。 | 需要限制命令、工作进程访问电脑文件或网络；需先配置环境 |

| 什么时候确认 | 实际效果 |
| --- | --- |
| 日常操作自动通过 | 普通文件读写、命令、MCP 连接/调用、已启用插件服务的启动与 Codemode 自动通过；后台有副作用操作、凭据等仍要求授权。使用固定策略判断，不额外调用模型审核。两种运行位置均遵循此规则。 |
| 修改文件、运行命令等先确认 | 普通读取放行；文件写入、命令、外部工具连接/调用、扩展运行等先等待批准。匹配此来源、能力类别和范围的已保存权限时直接通过。 |
| 不等待确认，缺少授权就停止 | 规则允许或匹配已有授权的操作继续。原本需要批准但无授权的操作立即拒绝，不创建待审批项。适合无人值守任务，不能用它绕过限制。 |
| 完全信任（无需任何审批） | 所有受控能力直接通过操作授权，不弹审批，不受审批策略中的拒绝规则或危险命令判断阻挡。目录边界、隔离环境、连接身份、扩展启用状态、Secret Broker 身份和保险库锁定仍生效。 |

隔离环境决定执行边界，审批模式决定哪些操作要问你，两者独立。隔离环境下选择「日常操作自动通过」，普通操作也不会进入审批队列；找不到隔离后端仍然拒绝执行，不回退本机。smart 下已启用扩展服务的启动不额外确认，但它随后运行的后台命令、业务文件写入、网络和凭据操作仍独立授权；Worker 不能自行声明这项启动豁免。本扩展合法声明的自有配置和数据读写无需逐次审批，系统数据仍只读。

凭据使用也遵循本页的来源、类别、范围与审批模式；保险库解锁是获取密钥的独立过程，不属于操作审批。完全信任不会自动解锁保险库，锁定时通过通用弹窗或凭据设置解锁后继续。详见 [secrets.md](secrets.md)。保存项目设置后，后续调用和正在等待的审批立即重新判断；切到完全信任可恢复等待中的操作，切到不等待确认会停止仍缺少授权的操作。

## 项目路径边界

项目访问范围是宿主对 AI、命令、App、插件和 Skill 的一般业务文件设置的路径边界。它与运行位置、操作确认是三个独立概念：批准一次操作不能扩大路径边界，运行在本机也不等于拥有整个磁盘访问权。

受控调用的最终业务目录是以下范围的交集：

```text
当前项目的访问范围
  ∩ 父调用约束
  ∩ isolated-strict 等运行隔离边界
```

权限页中的“项目外可访问”不额外收窄路径；“仅当前项目”把一般业务文件限制在当前项目及其子目录。交集为空时直接拒绝访问。文件 App 当前浏览目录、聊天输入框引用的文件目录和用户选择的浏览器 `File` 是操作目标，不会自行扩大宿主边界。

扩展清单不声明一般业务目录权限。旧包残留的 `directoryAccess` 字段会被忽略；App、插件和 Skill 的项目文件操作都按宿主的访问范围和操作确认处理。扩展私有数据目录由宿主按身份和 `dataScopes` 分配，具体路径、数据层和隔离挂载见 [扩展数据作用域](plugin-data-scopes.md)。

已启用的同进程 Node 扩展可以直接调用文件、网络和子进程 API，宿主的路径检查不会拦截任意直接系统调用。需要强制约束整个扩展时，必须使用隔离 Runner；`isolated-strict` 会在启动前显式挂载宿主批准的项目工作区和扩展私有数据，无法完成挂载就拒绝执行，不回退到本机。

凭据确认界面读取当前项目实际的待审批请求，支持 App、插件和宿主服务，不依赖插件列表里是否声明了凭据消费者。

## 来源、目标、能力与边界

持久授权的匹配条件是 **真实来源 + 能力类别 + 授权范围**。具体目标、命令参数、网站、下载对象、工具参数和业务文本记录在请求与审计中，供用户理解本次操作，不作为类别授权的身份。

- **来源**：真正使用受控能力的 App、插件、Skill 或渠道；没有扩展来源时归为宿主 `Pinory / Agent`。App 和插件即使包 ID 相同也拥有不同身份。中间 MCP server、子进程、版本、代码指纹和传输方式不是新的授权来源。调用链保留它们用于追溯。
- **目标**：被操作的文件、网站、扩展包、工具或凭据。宿主启动已启用扩展的服务时，来源是宿主，目标是扩展；批准宿主的“运行应用与插件”后，换一个扩展目标可复用权限。扩展随后请求命令、网络、文件或凭据能力时，来源是该扩展，不能借用宿主或其他扩展的权限。
- **范围**：这一次、这段对话、这个任务或这个项目。任务 ID 和会话 ID 只在选择对应范围时限制授权，不会把项目授权变成逐任务授权。
- **边界**：每次调用仍重新计算目录、继承约束、运行环境和资源上限。改变执行限制不会制造新的审批身份，也不能用已有类别授权扩大父调用的限制。

类别集中定义在 `app/shared/permission-categories.ts`，内核和界面共用，不允许 App 自己定义专用审批算法：

| 用户授权的类别 | 受控能力 |
| --- | --- |
| 读取文件 | `fs.read` |
| 修改文件 | `fs.write` |
| 运行命令与代码 | `process.exec`、`process.shell`、`process.spawn`、`process.signal`、`codemode.run` |
| 访问网络 | `net.connect` |
| 提供网络服务 | `net.listen` |
| 使用浏览器 | `browser.control` |
| 使用外部工具 | `mcp.connect`、`mcp.invoke` |
| 运行应用与插件 | `plugin.load`、`app.load` |
| 安装与更新扩展 | `extension.install` |
| 使用凭据 | `secret.use` |
| 安排与执行任务 | `task.schedule`、`task.run` |
| 修改系统 | `system.modify` |
| 访问设备 | `device.access` |

例如，同来源的浏览器授权可覆盖不同网站；MCP 连接与调用属于同一外部工具类别；命令与 Codemode 属于同一执行类别。浏览器权限不自动授予凭据使用，扩展运行权限也不自动授予扩展内部的受控能力。普通模式下显式拒绝策略和危险命令判断仍可拒绝操作；完全信任跳过这些操作授权判断。上述类别描述宿主能力，不要求可信 Node 扩展把每个直接系统调用改为宿主 API。

## 允许范围有什么区别

| 允许范围 | 记住多久 |
| --- | --- |
| 仅这一次 | 绑定当前请求、能力、操作、资源及调用链，批准后消费；两个相同的并发请求也各自独立 |
| 这段对话记住 | 同项目、同对话内，此来源的同类能力不再询问；保存在内存，服务重启后失效 |
| 这个任务记住 | 同项目、同任务内，此来源的同类能力不再询问；保存在内存，服务重启后失效 |
| 这个项目记住 | 此来源在当前项目的同类能力保存到磁盘；跨对话、任务和重启复用，直到撤销 |

允许范围通过请求底部的选择框切换，默认仅这一次；任务选项只在请求带有任务身份时出现，对话选项同理。选择记住后，改变命令参数、目标路径、网站、MCP 工具参数或业务内容不会再次审批；换来源、类别或超出授权范围则重新判断。每个等待中的调用保留自己的超时、取消和执行快照；记住一类权限后，其他匹配的等待调用分别重新判断并恢复。

审批、解锁和扩展输入共用通用人工等待机制。等待期间原工具调用保持 pending，依赖它的后续工具与模型轮次不提前执行；宿主管理的执行预算暂停，人工响应期限继续计时。批准或提交后恢复原调用，拒绝、取消或到期结束当前调用。停止会话、取消工具、停用或卸载来源时回收等待；其他会话不受影响。扩展通过 `interaction.request`、Provider 的 `secrets.unlock` 或授权调用的 `waitTimeoutMs` 指定期限，省略均为 30 秒，`null` 表示不限时等待；扩展内部计时器也应配合，不能绕过宿主等待继续执行。见 [扩展契约](extension-contract.md#等待用户与私密输入)。

调用若确实要求精确限制，可通过宿主策略明确指定目标模式；这属于显式策略，不是普通“记住权限”的默认行为。系统不会把已有精确授权自动扩大为类别授权。

聊天默认只显示一条紧凑提示及待确认数量，展开后一次只显示一个请求；多个请求通过选择框切换，处理后自动显示下一项，也可随时收起。来源显示具体插件名称，缺少名称时显示插件 ID；插件服务目标显示插件及服务名称。特殊请求显示实际策略原因，说明自动模式下为何仍需要授权。其他对话和后台任务请求标明所属，切换项目后只显示新项目的请求。自动通过的操作不入队、不显示审批提示。

权限页的「已保存的权限」按来源分组，一个来源下相同类别的授权合并显示，保留对话、任务与显式目标限制的详情。点类别旁的 **撤销** 会批量撤销这一行包含的授权。内置浏览器会取消使用该授权的未完成调用，并使观看连接失效；扩展停用/卸载也取消它的待审批与浏览器调用。其他已经启动的进程仍应通过对应停止入口结束。已完成的操作不会回滚。凭据解析和交付前会重新验证授权，已结束的 lease 另见凭据文档。完全信任模式下撤销授权不会触发审批；要恢复审批需修改模式。

## 隔离环境需要什么

权限页的「配置隔离环境」提供实际步骤。打开页面只读取一次配置；点击「保存环境并检测」才查询引擎、检查本地镜像并运行一条无网络、只读根、非 root 的测试命令。检测通过说明当时能运行；后续执行仍会检查。

- **Windows**：本机模式自动使用 Job Object。强隔离需 Docker/Podman 和可信镜像；仅有 Job Object 不隔离文件或网络。`windows-sandbox` 原生后端当前不可用。
- **Linux**：可选 Docker/Podman，或安装 bubblewrap (`bwrap`)；cgroup v2 用于内存/进程数上限，需要可写控制组。单独的 `unshare` namespace 后端不具备完整文件边界，不作为严格模式的兜底。
- **macOS**：可选 Docker/Podman，或系统提供的 `/usr/bin/sandbox-exec`。平台执行能力以实际可用性为准，需要在对应系统验收。

通常这样配置：

1. Windows/macOS 安装并启动 Docker Desktop，Windows 使用 Linux 容器；Linux 安装 Docker Engine。使用 Podman 时需启动对应引擎。
2. 在 Pinory 安装目录打开终端，运行：

```powershell
docker build -f docker/security-runner.Dockerfile -t pinory-security-runner:local .
```

3. 「设置 → 权限 → 配置隔离环境」里，容器程序选 Docker，镜像名称填 `pinory-security-runner:local`，点 **保存环境并检测**。
4. 检测通过后，把运行位置改成「严格隔离环境」，点页面底部 **保存设置**。环境配置与项目权限分别保存；本页的文件关联修改也由底部按钮提交。

环境配置保存到宿主 `security-runner.json`，新执行立即读取，无需为了保存配置重新启动。首次安装 Docker/Podman 改变 PATH 后，需要用新终端正常启动 Pinory。部署仍可用 `PINORY_CONTAINER_RUNTIME`、`PINORY_CONTAINER_IMAGE` 覆盖界面设置；界面会显示覆盖并锁定相应字段。

镜像需已经存在，Runner 使用 `--pull=never`。Runner 默认非 root（`65532:65532`），工作区必须允许该用户读写；可通过 `PINORY_CONTAINER_USER` 配置数字 UID/GID，但不要为解决权限问题直接取消隔离。

容器使用只读根文件系统、工作区显式挂载、`cap-drop=ALL`、`no-new-privileges`、PID 限制，可附加内存限制。网络默认关闭，只有有效约束显式允许才开通；代理网络边界当前未配置时直接拒绝。自有数据仅挂载本扩展声明的目录，项目、全局可写，系统只读；无法完成挂载则拒绝执行，不回退本机。普通项目工作区中的 `.pi` 与其他项目文件遵循同一目录权限，不额外设为只读。不会自动挂载整个全局 `.pi`、Docker socket 或宿主机用户目录。

容器与 Linux 原生沙箱中可执行程序和路径不同于 Windows；这不是把任意 Windows 程序搬进 Linux 容器的兼容层。Linux/macOS 后端的正确性不能由 Windows 上的测试替代。bubblewrap 当前没有单独配置自定义 seccomp 过滤器；Docker/Podman 的默认安全策略也不应描述成 Pinory 自建的 seccomp 实现。

## 给维护 AI 的实现入口

```text
真实操作 -> authorizeExecutionAsync / CapabilityBroker
         -> allow / deny / ask
         -> ask: ApprovalQueue 等待（off 则立即拒绝）
         -> 允许: 原调用继续，命令携带同一授权快照进入 ExecutionRunner
         -> 审计记录
```

| 文件 | 责任 |
| --- | --- |
| `app/core/execution-policy.ts` | 调用上下文与目录约束解析、项目策略、异步授权和完整快照 |
| `app/core/security/policy.ts` | 硬拒绝、规则、授权匹配及限制合并；实时检查，不缓存允许结果 |
| `app/core/security/broker.ts` | 管理 grant、一次授权消费、持久授权、脱敏审计 |
| `app/shared/permission-categories.ts` | 统一模式、类别映射、来源身份与类别名称 |
| `app/core/security/approval.ts` | 每调用独立等待、创建一次或类别授权、批准/拒绝、30 秒默认人工期限（可指定或不限时）、取消及重新判断；不发模型请求 |
| `app/core/security/runtime.ts` | 项目级 Broker/队列复用，统一生成项目策略；设置变化时同步策略并重新判断等待项 |
| `app/core/security/secret-authorization.ts` / `app/core/secret-broker.ts` | 凭据接入同一项目授权记录；runtime、nonce、任务、Provider 和短期 lease 的秘密交付边界 |
| `app/core/security/runner.ts` / `windows-job.ts` | 命令与工作进程执行、平台边界、资源限制、超时/清理 |
| `app/core/pi-extensions/directory-guard/index.ts` | 文件工具的异步审批与可选路径限制；Bash 由专用 operations 授权 |
| `app/core/security/pi-bash.ts` / `app/core/rpc-manager.ts` | Pi/RPC 命令执行入口 |
| `app/core/mcp-client.ts` / `mcp-network-worker.ts` | MCP 连接、调用、stdio/HTTP/SSE 执行通道 |
| `app/core/governed-codemode.ts` / `app/server/extension-service-worker.ts` | Codemode 与插件 Worker 的授权入口 |
| `app/core/extension-host-api.ts` / `app/server/extension-server-api.ts` / `app/server/plugin-supervisor.ts` | 扩展 API 传播身份与约束；受控宿主能力授权实际操作；启动授权只用于真实服务启动 |
| `app/ui/app/security-approvals.ts` | 应用唯一审批轮询器；聊天与设置共享状态、切项目/登出/隐藏页清理 |
| `app/ui/components/SecurityApprovalPanel.vue` / `app/ui/app/permission-groups.ts` | 聊天批准/拒绝；按来源和类别展示、批量撤销项目授权 |
| `app/core/apps/` / `app/server/app-api.ts` / `app/ui/components/AppHost.vue` | App 会话绑定、MCP Apps UI 传输、宿主能力交互、受限 iframe 和连接失效通知；受控调用使用相同来源模型 |
| `runner-config.ts` / `runner-probe.ts` / `SecurityRunnerSettings.vue` | 本机隔离配置持久化、部署覆盖、显式实际运行检测 |
| `app/core/security/windows-job/supervisor.c` / `scripts/build-windows-job.mjs` | Windows 原生管理程序源码与跨架构构建 |

文件工具由宿主执行路径检查与授权，并非把每次文件访问放进 OS 沙箱。可信本机 Worker 只提供模块生命周期，不是 OS 沙箱；严格 Runner 保护其启动的扩展处理器、命令和工作进程，Runner 不可用时直接拒绝执行。严格项目不会把项目层或全局层的 `runtimeEntries` 重新加入宿主 Pi 进程；这类原生入口需要改为包内 MCP/JSON/HTTP，或在可信本机配置下运行。安装包内随 Pinory 发布、不可由项目或全局目录覆盖的系统入口属于宿主信任代码，仍按系统组件加载；它不改变第三方扩展的严格边界。

已启用插件和 App 的 JSON/HTTP 业务请求检查身份、项目、可用性和执行环境，不重复申请 `plugin.load/app.load`。可信本机配置下，扩展在本地 Worker 直接实现文件、网络等业务，不强制逐次调用授权 SDK；使用 Pinory 的受控命令、MCP 或浏览器能力时，对应入口检查实际操作。严格隔离配置下，包内 JSON、HTTP、MCP handler 和项目服务先通过运行授权，再由受管 Runner 启动；Core 不先导入包代码，也不在 Runner 不可用时回退到宿主进程。设置面板 RPC 启动受管进程时检查 `process.exec`。这些规则对所有扩展一致。

配置值：`pinory.executionProfile` 为 `trusted-local` / `isolated-strict`，`pinory.approvalMode` 为 `smart` / `manual` / `off` / `trusted`，`pinory.approvalTimeoutMs` 为审批等待时间（界面提供 30 秒、1/2/5 分钟），位于项目 `.pi/settings.json`。`trusted-local` 是本机执行位置，只有 `approvalMode: "trusted"` 表示完全信任；两者不能混为一谈。审批超时只取消当前等待中的操作，不撤销已经保存的项目授权。

接口：

- `GET /api/security/runner-status`：本机配置、环境变量覆盖、程序存在状态；只在打开权限页时读取。
- `POST /api/security/runner-config`：保存本机配置 `{ runtime: "auto" | "docker" | "podman", image }`。
- `POST /api/security/runner-check`：实际检测容器引擎、镜像和最小隔离执行；不接收用户命令。
- `GET /api/security/approvals?projectId=…`：当前项目待审批摘要。
- `POST /api/security/approvals/:id`：`{ projectId, action: "approve" | "deny", scope: "once" | "session" | "task" | "project" }`。
- `GET /api/security/grants?projectId=…`：当前授权。
- `DELETE /api/security/grants/:id?projectId=…`：撤销后续匹配授权。
- `POST /api/security/grants/revoke`：`{ projectId, ids: string[] }`，批量撤销当前项目授权；最多 1000 个 ID，重复 ID 只处理一次。

`hostStateDir` 为 Pinory 的宿主状态目录（默认 `userdata/.pi/pinory`；实际以 `app/core/paths.ts` 为准）。本机隔离配置为 `security-runner.json`。项目授权存为 `security/projects/<project-path-sha256前24位>.grants.json`，审计存为同目录的 `.audit.jsonl`；执行日志为 `audit/execution.jsonl`。仅项目、本机和永久授权落盘；一次、对话和任务授权留内存。审计文件不注入模型上下文。

## 运行成本与优化边界

文件的默认打开方式只记录格式与 App 的关联，存于全局 `settings.json` 的 `fileAssociations`。全局设置位置不代表文件访问范围：每次打开、读取、保存仍使用当前项目策略和实际来源 / 目标 App 身份检查。来源 App 请求打开文件时先以来源身份校验读取；目标打开前再次以目标身份校验。聊天中用户主动下载属于宿主操作，不能据此让第三方 API 冒充宿主。

服务器路径接受项目相对路径和本服务器绝对路径；项目范围模式及严格隔离仍可拒绝项目外文件，完全信任和内置身份不绕过范围限制。文件 API 拒绝符号链接 / Windows 目录联接和设备、备用数据流路径，用户可改用获准的真实路径。文件 App 的 HTTP 和 MCP 处理器都调用注入的宿主授权接口；这不是 App 自己另设目录权限。

保存需要读取时的版本。宿主先在同目录暂存、同步数据，再比较原版本并替换原件；新文件采用排他创建，不静默覆盖已有文件。并发版本不符、授权失败、写入失败时保留草稿和原文件。版本检查防止常规并发覆盖，不是跨进程文件锁，外部程序在最后核对与替换之间写入仍存在很短的竞态窗口；硬链接文件不直接替换，应明确另存为。临时文件和最终文件属于同一授权目录。

共享文件变更可用 `extensions.notifyDataChanged({ sharedFiles: true })` 通知同项目打开的 App 重新读取，通知不带文件内容、不授予访问权限。接收方重新读取时仍需授权并保护未保存草稿；跨项目共享文件及外部程序写入不承诺即时推送。通知复用已有页面连接，不保活后台 MCP、不启动 Agent。

审批内核只保留项目策略、grant 和正在等待的 Promise/计时器，没有新增常驻审批进程。模型发起工具调用后，批准直接恢复原调用，因此审批本身新增模型请求为 **0**，直接 token 消耗为 **0**；拒绝、超时或执行失败后 AI 自行重试、解释错误产生的 token 属于间接成本。

聊天和权限页共享一个审批队列轮询器：可见页面无活动约 4 秒一次，聊天运行或有待确认操作时约 1.2 秒一次。关闭设置后聊天仍能接收审批；隐藏页面、未登录时停止，切项目清理旧响应。项目授权列表只在权限页打开、处理/撤销和手动刷新时查询；不会每轮查询。不将审批卡片放入模型上下文。

Windows x64/ARM64 分发 WinAPI 原生 supervisor，运行前校验 SHA-256。每个受管理进程仍使用独立 Job；先 suspended 创建、加入 Job、报告真实 PID，再恢复执行。管理进程没有 .NET 内存与首次编译成本。缺失受支持架构的分发程序时，源码开发环境仍有 PowerShell/.NET 兼容后备；原生程序校验或 Job 创建失败必须拒绝，不切换为普通进程。ARM64 为交叉构建，实际运行仍需 ARM64 Windows 验证。

构建命令：`node scripts/build-windows-job.mjs <Zig 0.15.2 路径>`，同时生成两个架构的程序和 `windows-job-artifacts.ts` 中的哈希；修改 C 源码后必须重新构建。执行 `node tests/verification/verify-windows-job.mjs` 校验源码、程序哈希及 PE 架构；加 `--compiled` 校验后端构建复制的程序。最终用户不需要安装编译器。发布包只带 `build/security/windows-job/` 中的原生程序，源码和构建脚本留在代码仓库。

容器成本取决于 Docker/Podman daemon、虚拟机和任务；Windows 应用当前 PATH 中缺少容器程序。浏览器升级另通过 WSL Docker 验证了 Linux 容器与实际画面，该测试不代表 Windows Runner 可直接调用 WSL。测量范围见 `reports/browser-core-service-implementation-2026-10-06.md`。原生管理程序的实测对照见 `reports/security-performance-optimized-2026-10-06.json`。

同步审计仍可能受磁盘、杀毒扫描或大量工具调用影响。当前避免重复创建日志目录、重复构建读取用策略及临时授权落盘，但保留实时安全检查。审计轮转、授权索引可以继续优化；异步写日志需先解决退出丢失、顺序和背压，不能直接把安全判断缓存起来。

测量脚本：`node --expose-gc --experimental-strip-types tests/benchmarks/benchmark-security-permissions.mjs`。数据和解释见本轮性能报告；结果仅代表该机器与该样本，不是完整应用内存或跨平台吞吐率承诺。

扩展后台工作每次派发都使用登记项目的身份、有效开关和权限；全局安装不授予跨项目权限。账号绑定只确定消息归属，不代替目录、网络或模型授权。共享执行器只用于边界兼容的包，严格隔离不因共享而放宽。取消后等待实际执行边界退出再释放数据锁，详见[后台工作](extension-background.md)。

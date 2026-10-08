# AI 操作权限与执行隔离

本页描述当前实现、使用方式和实际隔离边界。

目录访问的统一规则见 [目录权限模型](directory-access.md)。App、插件和 Skill 共用同一套路径边界；本页的运行位置和操作确认是另外两项设置。

## 先这样用

点击侧栏底部第一项 **设置**，在展开的菜单选择 **权限**。权限设置属于宿主；任务从任务 App 打开。确认「当前项目」是你要操作的项目，设置按项目保存。

升级代码后，正在运行的后端需要正常重启一次加载新接口和执行程序。之后保存隔离环境配置不需要再重启。

如果是自己的项目、希望先看懂审批：

1. 「运行位置」选 **这台电脑（适合自己的项目）**。
2. 「哪些操作先问你」选 **修改文件、运行命令等先确认**。
3. 点页面顶部的 **保存权限设置**，只保存当前项目。
4. 让 AI 运行简单命令，例如 `node --version`。AI 会暂停这条操作。
5. 聊天输入框上方出现一条「等待确认」提示。点 **查看**，核对来源、目标和为何确认；允许范围保持 **仅这一次**，点 **允许**。
6. 原命令继续执行，AI 收到真实结果；不用重新发送任务。

普通文件读取不打断你。修改文件、运行命令、启动插件和调用外部工具等会要求确认。点「拒绝」或默认约 60 秒内未处理，这次操作停止，AI 收到拒绝或超时结果。超时后需要重新发起操作。

习惯后可改成 **日常操作自动通过**，减少日常开发打断。后台执行、写入和凭据使用仍有独立的授权要求。

## 两个设置分别管什么

「运行位置」决定命令和工作进程在哪里执行；「哪些操作先问你」决定运行前是否需要你批准。批准不会安装隔离环境，也不能绕过硬性禁止项。

| 运行位置 | 实际效果 | 适合的情况 |
| --- | --- | --- |
| 这台电脑 | 使用本机已有程序。做权限检查、环境过滤、超时和进程清理；Windows 使用 Job Object 管理进程树。没有完整的文件和网络隔离。 | 自己信任的项目、插件和日常开发 |
| 隔离环境 | 命令和工作进程必须经过已配置的 Docker/Podman、Linux bubblewrap 或 macOS sandbox-exec。找不到或无法启动时拒绝执行，不回退到本机。 | 需要限制命令、工作进程访问电脑文件或网络；需先配置环境 |

| 哪些操作先问你 | 实际效果 |
| --- | --- |
| 日常操作自动通过 | 普通文件读写、命令、MCP 连接/调用、已启用插件服务的启动与 Codemode 自动通过；后台有副作用操作、凭据等仍要求授权。使用固定策略判断，不额外调用模型审核。两种运行位置均遵循此规则。 |
| 修改文件、运行命令等先确认 | 普通读取放行；文件写入、命令、外部工具连接/调用、插件运行等先等待批准。匹配已授权的相同操作可直接通过。 |
| 不等待确认，缺少授权就停止 | 规则允许或匹配已有授权的操作继续。原本需要批准但无授权的操作立即拒绝，不创建待审批项。适合无人值守任务，不能用它绕过限制。 |

隔离环境决定执行边界，审批模式决定哪些操作要问你，两者独立。隔离环境下选择「日常操作自动通过」，普通操作也不会进入审批队列；找不到隔离后端仍然拒绝执行，不回退本机。smart 下已启用插件服务的启动不额外确认，但它随后运行的后台命令、写入、网络和凭据操作仍独立授权；插件 Worker 不能自行声明这项启动豁免。

凭据保险库的解锁、站点与 SecretRef 确认由 Secret Broker 管理，详见 [secrets.md](secrets.md)；本页的审批设置不关闭那些检查。项目目录限制是另外的路径规则：手动审批无需开启目录限制也会生效；审批不能突破已经配置的项目路径限制。

## 允许范围有什么区别

| 允许范围 | 记住多久 |
| --- | --- |
| 仅这一次 | 只放行正在等待的操作，随后消费掉授权 |
| 这段对话记住 | 同一对话内相同操作不再询问；保存在内存，服务重启后失效 |
| 这个任务记住 | 同一任务内相同操作不再询问；保存在内存，服务重启后失效 |
| 这个项目记住 | 同一项目的相同操作保存到磁盘，服务重启后仍有效，直到撤销 |

允许范围通过请求底部的选择框切换，默认仅这一次；任务选项只在请求带有任务身份时出现，对话选项同理。匹配会检查能力、操作、完整资源和调用来源。命令参数、目标路径、MCP 工具参数或来源改变，通常需要重新批准。

任务执行或安排请求（`task.run` / `task.schedule`，目标类型为 `task`）选择「这个项目记住」时，批准同项目、同来源、同操作和执行限制下的所有任务，不绑定某一个任务 ID、标题或文本。新增任务、修改任务内容或改用另一聊天不会重复询问这项权限；跨项目、换来源或改变执行限制需要重新批准。「仅这一次」「这个任务记住」仍限定当前请求或任务。任务执行授权不代替其内部文件、网络、命令或凭据的授权，也不能突破目录和隔离边界。这是通用任务资源的授权规则，所有 App 和插件共用，宿主不识别具体任务应用。

聊天默认只显示一条紧凑提示及待确认数量，展开后一次只显示一个请求；多个请求通过选择框切换，处理后自动显示下一项，也可随时收起。来源显示具体插件名称，缺少名称时显示插件 ID；插件服务目标显示插件及服务名称。特殊请求显示实际策略原因，说明自动模式下为何仍需要授权。其他对话和后台任务请求标明所属，切换项目后只显示新项目的请求。自动通过的操作不入队、不显示审批提示。

在折叠的「已经允许的操作」中点 **撤销** 可撤销匹配授权。内置浏览器会取消使用该授权的未完成调用，并使观看连接失效；插件停用/卸载也取消它的待审批与浏览器调用。其他已经启动的进程仍应通过对应停止入口结束。已完成的网站写入不会回滚。Secret lease 的撤销规则另见凭据文档。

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
4. 检测通过后，把运行位置改成「隔离环境」，点页面顶部 **保存权限设置**。两次保存分别对应本机环境和当前项目权限。

环境配置保存到宿主 `security-runner.json`，新执行立即读取，无需为了保存配置重新启动。首次安装 Docker/Podman 改变 PATH 后，需要用新终端正常启动 Pinory。部署仍可用 `PINORY_CONTAINER_RUNTIME`、`PINORY_CONTAINER_IMAGE` 覆盖界面设置；界面会显示覆盖并锁定相应字段。

镜像需已经存在，Runner 使用 `--pull=never`。Runner 默认非 root（`65532:65532`），工作区必须允许该用户读写；可通过 `PINORY_CONTAINER_USER` 配置数字 UID/GID，但不要为解决权限问题直接取消隔离。

容器使用只读根文件系统、工作区显式挂载、`cap-drop=ALL`、`no-new-privileges`、PID 限制，可附加内存限制。网络默认关闭，只有有效约束显式允许才开通；代理网络边界当前未配置时直接拒绝。项目 `.pi` 配置挂为只读，`.pi/data` 保持可写。不会自动挂载 Docker socket 或宿主机用户目录。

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
| `app/core/security/approval.ts` | 去重、等待、批准/拒绝、60 秒默认超时、取消；不发模型请求 |
| `app/core/security/runtime.ts` | 项目级 Broker/队列复用；读取队列不得重置策略 |
| `app/core/security/runner.ts` / `windows-job.ts` | 命令与工作进程执行、平台边界、资源限制、超时/清理 |
| `app/core/pi-extensions/directory-guard/index.ts` | 文件工具的异步审批与可选路径限制；Bash 由专用 operations 授权 |
| `app/core/security/pi-bash.ts` / `app/core/rpc-manager.ts` | Pi/RPC 命令执行入口 |
| `app/core/mcp-client.ts` / `mcp-network-worker.ts` | MCP 连接、调用、stdio/HTTP/SSE 执行通道 |
| `app/core/governed-codemode.ts` / `app/server/extension-service-worker.ts` | Codemode 与插件 Worker 的授权入口 |
| `app/core/extension-host-api.ts` / `app/server/extension-server-api.ts` / `app/server/plugin-supervisor.ts` | 扩展 API 传播身份与约束；受控宿主能力授权实际操作；启动授权只用于真实服务启动 |
| `app/ui/app/security-approvals.ts` | 应用唯一审批轮询器；聊天与设置共享状态、切项目/登出/隐藏页清理 |
| `app/ui/components/SecurityApprovalPanel.vue` | 聊天直接批准、拒绝和项目授权管理 |
| `app/core/apps/` / `app/server/app-api.ts` / `app/ui/components/AppHost.vue` | App 连接、自有结构化状态、受限 iframe、并发提交和失效通知；外部 capabilities 拒绝，Agent 调用入口尚未接入 |
| `runner-config.ts` / `runner-probe.ts` / `SecurityRunnerSettings.vue` | 本机隔离配置持久化、部署覆盖、显式实际运行检测 |
| `native/windows-job.c` / `scripts/build-windows-job.mjs` | Windows 原生管理程序源码与跨架构构建 |

文件工具由宿主执行路径检查与授权，并非把每次文件访问放进 OS 沙箱。严格 Runner 保护其启动的命令和工作进程，不应据此宣称所有同进程第三方插件都已成为不可逃逸沙箱。

已启用插件和 App 的 JSON/HTTP 业务请求检查身份、项目、可用性和执行环境，不重复申请 `plugin.load/app.load`。扩展在可信 Node 环境直接实现文件、网络等业务，不强制逐次调用授权 SDK；使用 Pinory 的受控命令、MCP 或浏览器能力时，对应入口检查实际操作。设置面板 RPC 启动受管进程时检查 `process.exec`。这些规则对所有扩展一致。

配置值：`pinory.executionProfile` 为 `trusted-local` / `isolated-strict`，`pinory.approvalMode` 为 `smart` / `manual` / `off`，位于项目 `.pi/settings.json`。UI 的中文名称变更不要求迁移数据。

接口：

- `GET /api/security/runner-status`：本机配置、环境变量覆盖、程序存在状态；只在打开权限页时读取。
- `POST /api/security/runner-config`：保存本机配置 `{ runtime: "auto" | "docker" | "podman", image }`。
- `POST /api/security/runner-check`：实际检测容器引擎、镜像和最小隔离执行；不接收用户命令。
- `GET /api/security/approvals?projectId=…`：当前项目待审批摘要。
- `POST /api/security/approvals/:id`：`{ projectId, action: "approve" | "deny", scope: "once" | "session" | "task" | "project" }`。
- `GET /api/security/grants?projectId=…`：当前授权。
- `DELETE /api/security/grants/:id?projectId=…`：撤销后续匹配授权。

`hostStateDir` 为 Pinory 的宿主状态目录（默认 `userdata/.pi/pinory`；实际以 `app/core/paths.ts` 为准）。本机隔离配置为 `security-runner.json`。项目授权存为 `security/projects/<project-path-sha256前24位>.grants.json`，审计存为同目录的 `.audit.jsonl`；执行日志为 `audit/execution.jsonl`。仅项目、本机和永久授权落盘；一次、对话和任务授权留内存。审计文件不注入模型上下文。

## 运行成本与优化边界

审批内核只保留项目策略、grant 和正在等待的 Promise/计时器，没有新增常驻审批进程。模型发起工具调用后，批准直接恢复原调用，因此审批本身新增模型请求为 **0**，直接 token 消耗为 **0**；拒绝、超时或执行失败后 AI 自行重试、解释错误产生的 token 属于间接成本。

聊天和权限页共享一个审批队列轮询器：可见页面无活动约 4 秒一次，聊天运行或有待确认操作时约 1.2 秒一次。关闭设置后聊天仍能接收审批；隐藏页面、未登录时停止，切项目清理旧响应。项目授权列表只在权限页打开、处理/撤销和手动刷新时查询；不会每轮查询。不将审批卡片放入模型上下文。

Windows x64/ARM64 分发 WinAPI 原生 supervisor，运行前校验 SHA-256。每个受管理进程仍使用独立 Job；先 suspended 创建、加入 Job、报告真实 PID，再恢复执行。管理进程没有 .NET 内存与首次编译成本。缺失受支持架构的分发程序时，源码开发环境仍有 PowerShell/.NET 兼容后备；原生程序校验或 Job 创建失败必须拒绝，不切换为普通进程。ARM64 为交叉构建，实际运行仍需 ARM64 Windows 验证。

构建命令：`node scripts/build-windows-job.mjs <Zig 0.15.2 路径>`，同时生成两个架构的程序和 `windows-job-artifacts.ts` 中的哈希；修改 C 源码后必须重新构建。最终用户不需要安装编译器。发布包带原生程序、源码、Dockerfile 和构建脚本。

容器成本取决于 Docker/Podman daemon、虚拟机和任务；Windows 应用当前 PATH 中缺少容器程序。浏览器升级另通过 WSL Docker 验证了 Linux 容器与实际画面，该测试不代表 Windows Runner 可直接调用 WSL。测量范围见 `reports/browser-core-service-implementation-2026-10-06.md`。原生管理程序的实测对照见 `reports/security-performance-optimized-2026-10-06.json`。

同步审计仍可能受磁盘、杀毒扫描或大量工具调用影响。当前避免重复创建日志目录、重复构建读取用策略及临时授权落盘，但保留实时安全检查。审计轮转、授权索引可以继续优化；异步写日志需先解决退出丢失、顺序和背压，不能直接把安全判断缓存起来。

测量脚本：`node --expose-gc --experimental-strip-types scripts/benchmark-security-permissions.mjs`。数据和解释见本轮性能报告；结果仅代表该机器与该样本，不是完整应用内存或跨平台吞吐率承诺。

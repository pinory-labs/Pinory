# Pinory 项目执行隔离方案调研

实施更新（2026-10-30）：项目采用“项目隔离 / 本机完整访问”两种模式，Windows 使用 WSL 2 Docker Engine，同项目同边界环境复用。本文保留当时的候选调研，不作为当前配置说明；现行合同见 [沙箱接入](../sandbox-adapters.md) 和 [安全规则](../security.md)。

调研日期：2026-10-27。范围：当前工作区源码、项目官方文档、GitHub README 和许可证。本文是方案调研，没有安装候选运行时，也没有进行 Pinory 性能基准测试。平台支持描述以本次访问的官方主分支为准，正式选型仍需锁定发布版本验收。

**建议：保留统一 Runner 和多后端结构，先解决活跃进程、浏览器与容器生命周期的开销。Linux/NAS 优先评估现有 bubblewrap 路线；Windows 保留 Docker/Podman，同时试验 Microsandbox；需要更强隔离时评估 Gondolin/BoxLite 等 microVM。集中式 Linux 沙箱服务将 CubeSandbox 与 OpenSandbox、E2B 一起列入重点候选，并根据隔离需求比较 gVisor。**

这里按 Pinory 当前的本地部署、便携运行、Linux/NAS 部署，以及 Node/Python、Shell、插件、MCP、浏览器和虚拟桌面需求评估。尚未把“公网运行互不信任的多租户代码”当成当前产品的默认要求。

## 当前实现：每个项目复用一个常驻 Docker 环境

本节描述当前工作区，包含尚未提交的改动；不是对已部署服务的运行状态声明。

| 核对项 | 源码证据 | 对开销的影响 |
| --- | --- | --- |
| 已有多个隔离后端 | `F:\Pinory\app\core\security\runner.ts:20`、`:374`、`:395` | 已支持容器、Linux bubblewrap、macOS sandbox-exec；Windows 原生 sandbox 后端尚不可用。无需先推翻 Runner。 |
| 严格模式目前优先容器 | `F:\Pinory\app\core\security\runner.ts:569` | 已配置容器程序和镜像时先选容器，其次才是可用的 Linux/macOS 后端。后续可研究显式的后端偏好。 |
| 项目容器按项目范围复用 | `F:\Pinory\app\core\security\sandbox\project-containers.ts`、`docker.ts` | 同项目 Agent、App、插件、Skill、MCP 和浏览器共用唯一的常驻容器，后续任务通过 `docker exec` 复用。边界变化排空已提交任务后替换该容器，不并存第二个可写容器。 |
| 扩展服务共用项目环境 | `F:\Pinory\app\core\security\runner.ts`、`worker-client.ts` | Agent、App、插件、Skill、MCP 和浏览器都经由统一 Runner。短任务使用任务租约；常驻 Worker 使用服务租约，空闲连接不占用任务名额。 |
| 浏览器是普通 App | `F:\Pinory\app\builtin-apps\browser\service.ts` | 浏览器复用同项目容器。Profile、CDP 会话和数据由浏览器 App 管理；边界切换等待当前浏览器操作结束，再回收旧容器和 Worker。 |
| 安装级运行组件可以共享 | `F:\Pinory\app\core\security\worker-client.ts:17`、`F:\Pinory\docs\runtime-environments.md` | 代码、解释器、浏览器二进制的只读共享，与各项目的可写数据可以分开。 |
| Docker 部署与项目执行隔离不同 | `F:\Pinory\docker-compose.yml:1`、`F:\Pinory\docs\security.md` | Compose 启动 Pinory 服务，不能据此认定每个项目都有一个独立沙箱。严格执行后端仍需单独可用。 |

Docker 镜像的只读层可以被多个容器共享，不是开十个项目就复制十份完整镜像。Linux 容器共享宿主 Linux 内核；Windows/macOS 的 Linux 容器通常运行在共享 Linux VM 中，也不是每个普通容器各启动一台 VM。[Docker 存储机制](https://docs.docker.com/engine/storage/drivers/)

需要分别测量的成本是：引擎/共享 VM 的固定成本、每个执行单元的运行时与业务进程、短命令反复启动、各项目可写依赖和数据，以及浏览器/桌面会话。镜像里装了 Chromium/Xfce 会影响镜像大小，但未启动的程序不会自动占用一份运行内存。

## 方案比较

“低/中/高”表示架构层面的相对成本判断，不是同一硬件上的实测排名。安全边界取决于具体挂载、权限、网络和资源策略，不能仅由项目名称保证。

| 方案与 GitHub | 隔离机制、部署条件 | 开销与接入成本 | 对 Pinory 的判断 |
| --- | --- | --- | --- |
| **现有 Docker/Podman**：[Moby](https://github.com/moby/moby)、[Podman](https://github.com/containers/podman) | Linux namespaces/cgroups 等；普通容器共享 Linux 内核。Windows/macOS 跑 Linux 容器通常需要 VM。 | Linux 增量成本低；桌面固定成本需单算。现有适配成本最低。 | **继续保留。** 先优化短命令和 Worker 生命周期。换成 Podman 可能改变守护进程管理方式，但不会消除 Windows/macOS 的 Linux VM 成本。 |
| **bubblewrap + cgroup + 必要的 seccomp**：[bubblewrap](https://github.com/containers/bubblewrap) | Linux 进程级隔离，不需要每项目镜像或独立客体内核。 | 增量成本低；Pinory 已有适配。资源限额需要可写/委派的 cgroup。 | **Linux/NAS 的优先验证项。** 需要完善和验收策略；NAS 内核、user namespace、AppArmor 和外层容器限制可能影响可用性。 |
| **NsJail**：[google/nsjail](https://github.com/google/nsjail) | Linux namespaces、cgroups、rlimits、seccomp-BPF。 | 低；策略与 rootfs/挂载配置比简单包装命令更复杂。 | 适合更受控的代码执行服务。作为增强 Linux 后端的备选；当前不必为了节省开销先替换已有 bubblewrap。 |
| **Anthropic sandbox-runtime / srt**：[仓库](https://github.com/anthropic-experimental/sandbox-runtime) | Linux 用 bubblewrap，macOS 用 sandbox-exec；Windows Alpha 用专用账户、受限令牌、ACL、WFP。提供代理网络过滤。 | 本机进程级，成本低；Node 库/CLI 接口容易研究。Windows 安装会改变机器账户、ACL 和 WFP 状态。 | **优先研究策略和代理设计。** Windows 尚不适合作为 Pinory 严格隔离的默认后端，原因见下文。 |
| **gVisor / runsc**：[google/gvisor](https://github.com/google/gvisor) | 用户态实现 Linux 系统接口，可接入 OCI/Docker/Kubernetes。Linux；可选平台中 Systrap 不依赖 KVM。 | 比普通容器多一层，系统调用、文件及网络 I/O 可能增加开销；CPU 计算本身不应简单类推。 | **面向 Linux 服务端增强隔离。** 保留容器生态，但目标主要是更强边界，不能把它当成必然更省资源的 Docker 替代品。 |
| **Microsandbox**：[当前仓库](https://github.com/superradcompany/microsandbox) | 本地 microVM，OCI 镜像、命令/卷、快照、fork；官方列出 Linux KVM、Apple Silicon macOS、Windows WHP。 | 比进程级方案多客体内核；提供 TypeScript 等 SDK。当前仍为 Beta。 | **Windows 降低 Docker Desktop 依赖的重点试验候选。** WHP、文件挂载、取消/回收、浏览器和版本稳定性都需要实机验证；不是可直接承诺的无依赖便携方案。 |
| **Gondolin**：[earendil-works/gondolin](https://github.com/earendil-works/gondolin) | 本地 Linux microVM；默认 QEMU，可选实验性 krun。JS 可控制网络、凭据替换和 VFS。官方提供 macOS/Linux 路线。 | 客体内核及 QEMU/运行组件有成本；TypeScript 接口与 Pinory 接近。 | **与当前技术栈很贴近。** 已有 Pi 扩展与 Chromium 示例，适合做强隔离 PoC；本次没有确认可用的原生 Windows 支持。 |
| **BoxLite**：[boxlite-ai/boxlite](https://github.com/boxlite-ai/boxlite) | 可嵌入库的硬件虚拟化沙箱、OCI 镜像；Linux KVM、Apple Silicon macOS；Windows 为 WSL2 + KVM 路线。 | 可不运行独立后台服务，但客体内核仍有成本；有 Node SDK。 | **嵌入式 microVM 备选。** 比完整云平台更贴近本地产品；Windows 依旧有 WSL2/KVM 环境门槛。 |
| **Firecracker / Kata Containers**：[Firecracker](https://github.com/firecracker-microvm/firecracker)、[Kata](https://github.com/kata-containers/kata-containers) | 前者是 Linux KVM microVM VMM；后者把轻量 VM 接入容器生态，可采用不同 hypervisor。 | 有客体系统成本；自己维护镜像、磁盘、网络和生命周期的工程成本高。 | **未来多租户强隔离。** 不建议当前仅为节省几个本地项目的开销直接自建这一层。 |
| **CubeSandbox**：[TencentCloud/CubeSandbox](https://github.com/TencentCloud/CubeSandbox) | RustVMM/KVM 独立内核 microVM；模板恢复、CoW、自动暂停/恢复，支持单机和集群。主路线为 Linux x86_64/ARM64，Windows 文档为 WSL2/嵌套虚拟化开发环境。 | 平台固定成本需单算；裸机部署要求 root、Docker、至少 8 GB RAM/50 GB 空闲磁盘，官方存储路线使用 XFS reflink。有 Node/TypeScript SDK。 | **集中式 Linux 执行服务的重点候选，与 E2B/OpenSandbox 同组比较。** 降低闲置沙箱和重复初始化成本的机制贴合本项目；不适合作为默认 Windows 便携依赖。官方“<5 MB”不能当完整实例成本，详见补充评估。 |
| **OpenSandbox**：[当前仓库](https://github.com/opensandbox-group/OpenSandbox) | 自托管沙箱平台，统一执行/文件/生命周期 API；本地 Docker，集群 Kubernetes，Fast Sandbox 文档还提供 Firecracker 路线。 | 额外控制面；成本取决于底层运行时及池化策略。 | **规模化服务的候选。** 平台能减少沙箱管理开发量，但装上平台并不自动降低底层隔离成本。 |
| **E2B Runtime / Embed**：[Runtime](https://github.com/e2b-dev/runtime)、[Embed](https://github.com/e2b-dev/runtime/tree/main/embed) | Firecracker 沙箱，支持快照恢复、暂停、fork；Embed 可在有 KVM 的 Linux 主机上自托管完整栈。 | 平台包含 API、编排、存储等组件，固定成本高于简单 Runner。 | **自托管服务端候选。** 当前已有单机部署，不应再笼统说“只能用云”或“只能复杂云部署”；仍不适合作为默认便携桌面依赖。 |
| **NVIDIA OpenShell**：[NVIDIA/OpenShell](https://github.com/NVIDIA/OpenShell) | Agent 执行环境与策略、网络、凭据网关；官方列 Linux、Apple Silicon macOS、实验性 Windows WSL2，需容器或虚拟化基础。 | 有网关与平台组件，底层部署方式影响成本。 | **值得参考策略和凭据代理设计。** Pinory 已有权限与 Secret Broker，整体引入会有重叠，当前节省资源的优先级较低。 |
| **Kubernetes Agent Sandbox**：[kubernetes-sigs/agent-sandbox](https://github.com/kubernetes-sigs/agent-sandbox) | Sandbox CRD/controller、warm pool 等编排；通过 RuntimeClass 使用 gVisor/Kata 等底层隔离。 | 需要 Kubernetes，固定成本和运维成本高。 | **已有 K8s 时再选。** 它是编排器，不是新的轻量隔离内核；不适合为桌面/NAS 单独引入集群。 |
| **Wasm/WASI**：[Wasmtime](https://github.com/bytecodealliance/wasmtime) | WebAssembly 模块与显式宿主能力边界；可跨平台。 | 小模块启动与资源密度有优势，但需要适配业务与接口。 | **适合受限插件/计算任务。** 不能完整替代当前通用 Shell、任意 npm/pip 原生依赖、Chromium/Xfce 运行环境。 |

Windows 原生应用还有另外三类选择，不能与“在 Windows 宿主上运行 Linux 沙箱”混为一谈：

| 方案 | 对 Pinory 的意义 |
| --- | --- |
| [AppContainer/LPAC](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) + Job Object + Broker | Windows 原生文件、网络、进程边界的构建基础，可研究为运行 Windows 程序的长期路线；需要自行实现 ACL、能力、IPC、兼容性及回收，工程成本高。已有 Job Object 只覆盖其中一部分。 |
| [Sandboxie Plus](https://github.com/sandboxie-plus/Sandboxie) | 开源的 Windows 应用隔离方案，提供文件/注册表隔离、网络策略等；依赖驱动和服务，分发与目标机器安装成本需要评估。适合单独比较 Windows 应用隔离，不是通用跨平台 Runner 的直接替换。具体功能还需核对所选版本与分发条件。 |
| [Windows Sandbox](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/) | 基于硬件虚拟化的独立 Windows 桌面环境，适合临时测试 Windows 程序；与当前按命令、插件和浏览器服务运行的模型不太匹配，不推荐作为每项目默认后端。 |

Linux 容器、Microsandbox/Gondolin/BoxLite 的 Linux guest 都不能直接执行任意 Windows `.exe` 或获得宿主 Windows 桌面自动化能力。如果这一点是刚性需求，应单独验收 Windows 原生隔离路线。

## 托管服务与容易混淆的名称

| 产品 | 当前官方信息 | 适用性 |
| --- | --- | --- |
| [E2B Cloud](https://e2b.dev/) | 托管沙箱；底层 Runtime 也开源。 | 想免运维、允许把代码/项目数据放到外部服务时考虑。 |
| [Modal Sandboxes](https://modal.com/docs/guide/sandbox) | 托管执行环境；安全文档表述为使用 gVisor 或 microVM 等隔离机制。 | 云端弹性执行/GPU 等需求可考虑；不能当作本地开源替代品。 |
| [Vercel Sandbox](https://vercel.com/docs/vercel-sandbox) | 官方说明为 Firecracker microVM，提供执行、网络和持久化相关接口。 | 云端 Agent/开发平台候选；本地文件访问需要上传、同步或挂载方案。 |
| [Fly.io Sprites](https://sprites.dev/) | 持久 Linux 环境、休眠唤醒、磁盘 checkpoint 等。 | 适合长期云开发环境；需区分磁盘快照与进程内存恢复。 |
| [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/architecture/) | 当前官方架构是 microVM；每个沙箱还可有自己的 Docker daemon，区别于 Pinory 目前的普通 `docker run`。 | 适合需要在沙箱内运行 Docker 的 Agent。官方也指出其 VM + daemon 的资源成本更高，不是本次“更轻量”的首选。 |
| [Daytona](https://github.com/daytonaio/daytona) | 仓库首页公告：自 **2026 年 6 月**起核心开发转入私有代码库，原仓库不再接收更新、修复或发布；旧版本仍按原许可证开放。 | 可以继续作为商业服务比较，**不再推荐以该旧仓库作为新的长期开源自托管基础**。不能把今天的云服务能力直接归到冻结的旧开源实现。 |

云服务把本机的计算开销转成远端资源费用、数据传输和网络延迟。当前没有对各家的价格、地区可达性、存储/出口费用进行统一报价，不据此宣称哪家最便宜。

## 几个会改变选型的细节

**1. srt 有 Windows 支持，但目前不足以直接承接严格隔离承诺。**

本次官方主分支明确标为 Windows Alpha，安装需要一次提权，创建本机专用账户并写入 WFP/ACL。其文档的 Known limitations 还明确列出：特定令牌变换可能绕过出站过滤、系统服务代发流量不按同样方式受限、部分 Schannel 客户端不工作，以及多用户机器/跨会话的授权限制。默认读取策略也不是“只允许当前项目”，必须单独配置。Windows 安装还可能授予用户 profile 读取权，需要与 Pinory 的目录合同逐项核对。这些是本次官方文档声明的具体限制，而不是对所有原生隔离方案的泛化判断。[平台与限制](https://github.com/anthropic-experimental/sandbox-runtime#platform-support)

**2. Microsandbox 的“Windows WHP”值得验证，但不能从 README 推导出生产可用。**

它当前声明支持 Windows WHP，且有 TypeScript SDK。相比 Windows 上依赖 Linux VM 的容器引擎，这是一条值得验证的集成路径。但其 README 同时写明 Beta。宿主需要开启相应虚拟化能力，不能把“本地 SDK”理解为所有 Windows 机器都能免配置运行。其官网“100 ms 内启动”的脚注限定为 M1 上的 guest boot，不是 Windows 上启动 Node/Python/浏览器后的端到端就绪时间。

**3. Gondolin 与 Pi 的现成接口降低了试验成本。**

仓库有 [Pi 扩展示例](https://github.com/earendil-works/gondolin/blob/main/host/examples/pi-gondolin.ts)，将工具放入 VM、项目挂到 `/workspace`；还有 [Chromium 示例](https://github.com/earendil-works/gondolin/blob/main/host/examples/browser-use.ts)。Pinory 当前也使用 `@earendil-works/pi-*` 包，因此它比一个泛用 VMM 更适合作为集成试验起点。不过示例不能证明它已经符合 Pinory 的 Host API、数据层、取消、桌面接管与凭据合同，仍需适配。

**4. Linux 原生隔离能减少组件，但部署条件决定能否落地。**

bubblewrap 不自带完整安全策略；Pinory 已做系统目录只读、工作区显式挂载和网络 namespace，但当前没有单独配置自定义 seccomp，`network: proxy` 也会明确拒绝。内存/PID 限制依赖 cgroup v2 的实际可写条件。在 NAS 的外层 Docker 里使用这些机制，还受宿主内核、外层 seccomp/AppArmor、user namespace 与 cgroup 委派约束。应做能力探测和针对目标 NAS 的验收，不能为了跑通而一律开 `privileged`。

**5. 更换底层后端不能消除业务负载。**

打开的 Chromium 页面、Node Worker、Python 进程、远程桌面会话仍然消耗资源。microVM 还会增加客体内核等成本。gVisor 的[性能文档](https://gvisor.dev/docs/architecture_guide/performance/)也区分 CPU、系统调用、网络和文件 I/O，不能用一个统一百分比描述全部工作负载。

**6. 不同来源的“毫秒启动/几 MB 开销”不能直接横向排名。**

[Firecracker 官网](https://firecracker-microvm.github.io/)的 `<125 ms` 和 `<5 MiB` 是其特定启动/虚拟化开销口径，不是完整 Pinory 项目内存。Microsandbox 的数字是特定 M1 guest boot；OpenSandbox 还有自身基准的 P50/P99；快照恢复、镜像已缓存和冷下载也属于不同条件。本报告不把这些数字当作本项目实测或容量承诺。

## CubeSandbox 补充评估

用户补充项目后于同日核验。核对的 master 提交为 `f520217c89aa08b5b47aa6a6eb8df4438b991691`（2026-10-26）；GitHub 最新正式发布为 [v0.7.3](https://github.com/TencentCloud/CubeSandbox/releases/tag/v0.7.3)（2026-10-12）。它已公开 API、调度、节点、VMM、存储、网络和 SDK 等核心目录，不只是一个调用腾讯云服务的 SDK。主项目采用 Apache-2.0，第三方组件依其各自许可证。

**纳入比较，而且在“集中式 Linux 沙箱服务”这一组提高关注优先级。** 这里的优先级来自功能和部署模型匹配度，不代表已经测得比 E2B/OpenSandbox 更快、更省或更安全。

| 维度 | 本次核实 | 对 Pinory 的意义 |
| --- | --- | --- |
| 隔离 | RustVMM + KVM，每沙箱独立 Linux 内核；另有 seccomp、eBPF 网络与 L7 策略组件。 | 属于硬件虚拟化路线，可与服务端 microVM 平台比较；仍需核对实际挂载、网络和身份合同。 |
| 创建与复用 | 从预先启动并快照的模板恢复，CubeCoW 复用 rootfs/内存卷；支持 clone、rollback。 | 可减少重复安装和启动成本；保留模板/组件共享与项目数据隔离的分工。 |
| 闲置资源 | lifecycle 文档声明暂停会持久化状态并物理回收沙箱 CPU/内存，后续请求可触发恢复。 | 与多个项目间歇使用的场景贴合；平台自身、存储和缓存仍有成本。默认未配置统一闲置 TTL，不能装上就假定会自动回收。 |
| 暂停后的容量 | 默认 `paused_resource_release_ratio = 0`，暂停沙箱仍计入调度配额；提高比例会增加恢复时因容量不足而被拒绝的可能。 | 物理释放内存与释放可调度配额是两件事；不能仅看“暂停”状态估算还能创建多少项目。 |
| TypeScript 与协议 | 官方 `@cubesandbox/sdk`，Node ≥18；支持命令、流式输出、文件、PTY、生命周期、卷等。有 E2B 兼容接口和专有扩展。 | 与 Pinory 的 Node 技术栈可以衔接；现有 Runner 的 stdio、Host API、取消和权限仍需适配。Volume 等兼容范围有限，不能假定所有 E2B SDK API 均可原样替换。 |
| 工作区 | Host Mount 可将 Cubelet 所在 Linux 节点的目录以只读/可写方式挂入 VM；Volume 用于独立持久存储。 | Linux 同机部署有机会复用现有项目目录。远程节点不会自动看到 `F:\Pinory`；需另设计同步/共享存储。Host Mount 不在 VM 快照内，原始宿主挂载还会将恢复绑定到原节点。 |
| 浏览器与后台服务 | 官方有浏览器 Agent 案例，提供沙箱服务端口路由；不等于已经实现 Pinory 的浏览器显示与接管合同。 | Chromium、浏览器 profile、VNC/WebSocket 和常驻 MCP 均应实测。文档明确沙箱主动建立的出站 socket 会在暂停时断开，需要应用重连。 |
| 部署门槛 | 裸机指南：Linux x86_64 或 ARM64、有 `/dev/kvm`、root、Docker、RAM ≥8 GB、可用磁盘 ≥50 GB。Quick Start 体验规格为 ≥4 核/8 GB/50 GB；数据路径要求 XFS reflink。 | 偏向专用 Linux 主机或合适的 NAS；不是一个 npm 包就能给 Windows 增加独立内核沙箱。NAS 的 KVM、文件系统和 root/宿主控制权限均是筛选条件。 |
| 固定基础设施 | 官方一键部署还包含 MySQL/Redis、代理、DNS/证书、宿主节点服务等。现有 KVM 主机无需按 PVM 路线换内核；没有 KVM 的普通 x86 云 VM 另有 PVM 内核路线。 | 减少沙箱增量成本不等于减少整套平台固定成本。引入它也不会按官方部署流程自动摆脱 Docker。Windows 的文档路线是 WSL2/QEMU/嵌套虚拟化开发环境，README 不推荐该开发路线用于性能评价。 |

需要特别澄清性能数字：

- README 宣称 `<60 ms` 创建和 `<5 MB` 内存开销，但本次没有把后者与平台全部进程、客体和宿主增量成本对齐。
- 官方[裸机基准报告](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/blog/posts/2026-06-01-cubesandbox-perf-benchmark.md)在 375 GiB 内存的 BMI5 机器上，以 2 vCPU/2 GiB、仅创建沙箱并累计保留的方式，记录 100–1000 实例的系统可用内存变化：**每实例约 21.5–25.7 MB**。这是该条件下的宿主增量，不是运行 Node、Python、Chromium 后的总成本；2 GiB 是配置规格，未在空闲时全部写入。
- 同份报告记录串行创建平均 47.8 ms，而 50 并发创建平均 276.1 ms、p95 508.4 ms；README 另列 50 并发平均 67 ms、p95 90 ms。两份展示没有在相同版本与条件下对齐，不能选最小数值形成容量或延迟承诺。基准还运行了预热，模板恢复也不等于从零下载镜像并启动业务。

对 Pinory 的后续验证应采用三组对照：现有 Docker Runner、现有 bubblewrap Runner、CubeSandbox 服务。在同一 Linux 主机测量平台空载、1/5/10 个实际 Node/Python/浏览器工作环境、暂停后资源和重新就绪延迟，并验证后台任务识别、socket 重连、宿主挂载与快照一致性、权限收紧和取消回收。若当前只运行少数本地项目，它的固定基础设施可能抵消增量收益；如果多个项目间歇使用、需要保留运行状态和强隔离，价值会更突出。

主要依据：[架构](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/architecture/overview.md)、[裸机部署](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/guide/bare-metal-deploy.md)、[Quick Start](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/guide/quickstart.md)、[生命周期](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/guide/lifecycle.md)、[宿主挂载](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/guide/persistent-storage.md)、[Node SDK](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/sdk/node/README.md)、[Windows/本地开发环境](https://github.com/TencentCloud/CubeSandbox/blob/f520217c89aa08b5b47aa6a6eb8df4438b991691/docs/guide/dev-environment.md)。

## 针对 Pinory 的推荐顺序

| 阶段/场景 | 推荐 | 原因与边界 |
| --- | --- | --- |
| 现在：确定是否真的存在资源问题 | 对现有 Runner 做分项基准和实际进程盘点。 | 优先找出引擎固定成本、短命令创建、重复 Worker、浏览器会话与项目依赖各占多少。 |
| Linux/NAS，个人或可信项目 | 先验收现有 bubblewrap + cgroup，研究 seccomp 和可控出站代理；保留容器后端。 | 最接近已有实现，可降低额外运行组件成本；依赖目标系统提供必要内核能力。 |
| macOS，本地使用 | 验收现有 sandbox-exec，参考 srt 的策略实现；强隔离候选看 Gondolin/BoxLite。 | 可利用原生机制避免仅为普通命令启动 Linux 容器环境；不把原生路径当成跨租户 VM 边界。 |
| Windows，近期稳定交付 | 保留 Docker/Podman 承担 Linux 工作负载。 | 当前实现和工具生态最接近可交付状态。Job Object 仅管理资源/生命周期，不能替代文件和网络隔离。 |
| Windows，减少对 Docker Desktop 的依赖 | 首选试验 Microsandbox；srt Windows 作为研究项。 | 前者声明原生 WHP 路线但仍 Beta；后者 Alpha 且有已知边界、机器级安装变化。都不能直接作为当前默认严格后端。 |
| 本地、更强的隔离 | Linux/macOS 比较 Gondolin、BoxLite；Windows 比较 Microsandbox。 | 可以利用现成 SDK，而不是直接维护 VMM 与客体系统控制面。 |
| 集中式 Linux 沙箱服务/未来远端多租户 | 将 CubeSandbox 与 OpenSandbox/E2B 列入平台短名单；根据威胁模型同时比较 gVisor 等运行时。 | CubeSandbox 的 CoW、暂停/恢复和宿主挂载值得重点验证；将更强边界、实际业务密度、固定平台成本与运维一起评估。 |

不建议将互不信任的项目塞入同一个普通容器，再仅用不同工作目录宣称完成隔离。可以共享安装级只读运行组件；如果共享一个外层 Linux VM/容器，则每个项目仍需各自强制执行的文件、进程、网络和资源边界。

同一项目的执行单元也不应无条件合并。不同插件的数据作用域、网络权限、身份与资源限制可能不同，复用要按有效边界匹配，并在权限收紧或来源停用时正确回收。

## 下一步验证建议（尚未执行）

先把现有 Docker 与现有 Linux 原生后端放在同一台 Linux 测试机上比较，再在 Windows 上单独评估宿主固定成本及 Microsandbox。这样才能区分“换了硬件/系统”与“换了隔离机制”。

| 测试 | 应记录内容 |
| --- | --- |
| 0、1、5、10 个活跃执行环境 | 宿主整体增量内存、各环境 PSS/USS 或可得的等价指标、CPU、进程数；分别记录仅创建项目和实际启动工作负载。不要仅累加 RSS，避免共享页重复计数。 |
| 连续短命令 | 冷/热缓存下，命令从请求到第一段输出及退出的耗时、p50/p95、每次创建/回收的次数。 |
| Node/Python 和常驻 MCP/插件 | 扩展加载、解释器与依赖准备、常驻 Worker 数量及取消后的回收。 |
| 浏览器无头/有头 | 单页面、多页面、关闭会话后、120 秒空闲条件满足后的宿主内存；验证 VNC/WS 转发与接管。 |
| 文件与依赖 | Git/大量小文件、npm/pip 原生依赖、Windows 盘符/WSL 路径、项目挂载与只读共享组件。 |
| 边界与故障 | 越界读写、未授权网络、密钥交付、权限收紧、超时/强制终止、后台服务保留、恢复后身份重建；不可用时仍拒绝执行。 |

需区分 **pause、stop 与内存快照休眠**：冻结/暂停进程通常仍保留内存；停止能释放进程内存但丢失运行中状态；快照休眠需要可靠保存内存/磁盘状态并释放运行资源，恢复还有 I/O 成本。长驻浏览器、桌面和任务服务不能简单套用统一空闲 TTL。

项目镜像、运行组件与依赖缓存可以共享；项目可写数据、浏览器 profile、凭据与权限仍按原合同隔离。是否增加同边界下的长期执行环境、短命令复用或快照休眠，应由上述测量结果决定。

## 开源许可与状态备注

已核对的主要候选中，NsJail、gVisor、Firecracker、Kata、srt、Microsandbox、Gondolin、BoxLite、CubeSandbox、OpenSandbox、E2B Runtime、OpenShell、Agent Sandbox 均声明主项目采用 Apache-2.0，第三方组件另依其许可证。bubblewrap 源文件声明 LGPL-2.0-or-later；分发时应核对所用版本和组件。Daytona 冻结的 [v0.190.0 许可证](https://github.com/daytonaio/daytona/blob/v0.190.0/LICENSE)为 AGPL-3.0。

Docker Engine/Moby、Docker Desktop、Podman 和托管云产品是不同的分发与服务对象，不能把开源引擎许可直接套用到整个桌面产品或云服务。本文不以 GitHub Star 数判断成熟度，也没有将“仓库公开”自动视为“当前商业服务完整开源”。

仓库迁移已按当前地址引用：Microsandbox 从 `zerocore-ai/microsandbox` 跳转到 `superradcompany/microsandbox`；OpenSandbox 从 `alibaba/OpenSandbox` 跳转到 `opensandbox-group/OpenSandbox`。本报告所有外部功能判断均来自本次访问的官方文档或主仓库，没有使用旧记忆替代当前核验。

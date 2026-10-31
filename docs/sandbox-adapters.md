# 沙箱接入

业务代码声明执行内容，ExecutionRunner 完成授权、路径和环境准备，SandboxAdapter 负责真实运行与清理。Agent 命令、MCP、Skill、App/插件后台和浏览器共用入口，不为某个扩展安排特殊容器。

## 用户配置

项目只选择 project-isolated（项目隔离，默认）或 host-unrestricted（本机完整访问）。选择、审批与配置位置见[安全规则](security.md)。机器的 Runner 配置只准备一次，点击“保存、准备并检测”完成准备和实际检测。

| 系统 | 本机完整访问 | 项目隔离 |
| --- | --- | --- |
| Windows | 受管本机进程及 Job Object | WSL 2 内 Pinory 管理的 Docker Engine，不需要 Docker Desktop |
| Linux | 受管本机进程 | Docker/Podman 或 bubblewrap；硬资源限制需对应支持 |
| macOS | 受管本机进程 | Docker/Podman 或系统 sandbox-exec；须在目标系统验证 |

Windows Engine 由 container-engine.ts 和 wsl-engine.ts 统一发现、准备和调用；只使用普通 WSL 发行版。引擎有独立 socket、数据目录和 systemd 服务，不连接 Windows Docker 客户端。路径通过 wslpath 映射，仅转换 bind mount 的来源，不拼接 shell 命令。自动安装支持 Ubuntu/Debian，其他发行版需先准备引擎。WSL 功能启用与必要的 Windows 重启仍由操作系统完成。

## 项目环境复用

Core、模型调度、UI 和审批在宿主。项目是工具代码的信任边界，完整挂载项目及 .pi；项目内不再拆分 App、插件、Skill 数据隔间。宿主全局与系统资源提供只读视图，启用扩展的声明数据按合同挂载；宿主项目登记与引擎 socket 不挂载。

project-containers.ts 以项目作为容器身份：同一项目的 Agent、App、插件、Skill 和浏览器 App 共用一个 execution 容器，通过 docker exec 启动各自的任务进程组或常驻 Worker。镜像、网络、挂载和资源上限组成当前环境边界；边界改变时先阻止新任务进入，等待已提交的任务完成，再替换该项目唯一的容器，不会并存两个可写容器。

默认 bridge 配置使用环境专属的受管桥接网络及 Docker 内置 DNS，避免 WSL 默认 bridge 直接转发宿主 DNS 失败。网络和容器一起复用、一起回收；禁网仍为 none，管理员配置的其他网络保持原义。服务启动只检查本安装标签的遗留容器和无连接网络，不执行全局 prune。

每个任务用 runtime 中的 Linux Node 监督独立进程组。结束、取消、超时清理该任务及子进程，释放任务租约；其他会话仍可并发运行。MCP、浏览器和其他 App Worker 是常驻服务，不会因为连接空闲而占着任务名额；配置切换只等待实际执行中的 Agent、MCP tools/call、App 或浏览器操作。旧容器回收时，其中空闲 Worker 随容器一起退出，由各自服务生命周期重连或在下次调用时启动。项目执行环境常驻并可复用，只有显式停止项目、退出服务或边界切换才删除。整个环境共享内存、PID 等资源上限。下次使用前检测失效环境，可重建环境，但不会重放已派发业务。

Runner 统一增加 runtime、编译 Worker、SDK、启用包及数据挂载。项目始终为 /workspace，项目内 Skill、文档和数据沿用 /workspace 下的实际相对路径，不为每次调用增加挂载。扩展返回的 /workspace 路径原样交给后续容器命令，不反向改写命令、stdout 或 JSON。当前由宿主代办的 read/write/edit/grep/find/ls 才将这个项目挂载路径解析成宿主文件，再按该项目授权；本机完整访问模式不解释 /workspace 别名，也不限制为项目范围。容器 /tmp 等没有宿主挂载的目录不能伪装成宿主同名目录，使用容器命令访问。系统资源、全局 Skill 和文档使用统一只读路径；App/插件代码保留 /pinory/packages/<hash> 别名以支持包内 SDK 导入，声明的全局可写数据使用 /pinory/data/global 下的所属目录。

Shell 命令保留审批和执行授权，文件隔离交给所选沙箱及真实挂载，不扫描命令中的绝对路径、网址、/tmp 或 .. 来推测是否越界。程序参数识别只用于准备已安装资源和运行依赖，不作为安全边界。所有文件入口进一步共用完整挂载表和执行环境文件桥的设计见[路径统一方案](research/sandbox-paths.md)；该设计中尚未接入的入口不得宣称已经实现。

执行工作目录、参数及环境变量属于每个 docker exec 任务，不进入共享容器规格。从全局包目录或已分配的数据目录启动时，Runner 通过已授权挂载计算工作目录，不能将该目录重新挂成 /workspace，也不能扩大宿主可见范围。各入口不能分别猜测解释器版本或宿主路径。真实边界变化被拒绝时，错误和日志记录变化的字段类型，帮助区分文件挂载、网络、资源上限与引擎变化；不输出环境变量或凭据。

项目容器的共享内存上限为 512 MiB，供容器内程序按需使用，并非启动时预分配。容器配置变更不能原地修改已创建的容器；现有代际结束使用并重新创建后生效，不会为了更新配置中断正在运行的会话。此配置有助于避免默认共享内存过小，但不能据此断言某次浏览器崩溃的原因。

SDK 挂载由 sdk-mounts.ts 统一规划，项目环境与扩展 Worker 共用。/pinory/sdk 用于运行时命令，/pinory/extension-runtime 保持包内相对 SDK 导入可用，/pinory/resources/extension-runtime 保持资源目录路径可用；三者均指向同一份只读 SDK，不复制文件或为单个扩展增加挂载例外。

模块请求及后台服务进入 Worker 时，projectDir 与绑定 SDK 的 cwd 使用同一执行环境路径。宿主保留原始项目路径与授权上下文，负责审批及跨进程调用；不能把宿主路径直接交给容器内模块使用，也不能因此放宽 SDK 的项目身份校验。

共享 Worker 的启动准备不算已经执行的业务任务。等待同一启动 Promise 的请求暂时释放任务计数，环境切换完成后才恢复，避免启动者和等待者互相等待。环境换代只停止已经启动的空闲后台连接，保留 App 页面连接、UI 草稿及尚未启动的准备项；显式关闭项目或更改执行权限仍撤销连接。Runner Worker 以常驻服务启动，不能用整个进程存活时间占住任务租约。App 递归文件监听在独立线程准备，避免挂载目录扫描阻塞协议和业务请求。

命令、App、插件、MCP 进程及其他受管进程在统一授权入口采用所属来源已有的联网许可；没有许可不自动联网，显式禁网和代理约束优先。启动与网络授权采用相同的来源身份，不能借用另一个 App 的许可。

包内 MCP 在连接前通过同一模块入口完成授权、Worker 环境准备和模块依赖加载，再启动协议版本探测。WSL、容器冷启动、模块加载和权限等待不占用协议探测时间；模块准备沿用可取消、有期限的 Worker RPC，并在完成后释放请求身份，不调用业务处理器，不会为了连接恢复而重放业务工具。

解释器位于 runtime/<语言>/<版本>/<系统>-<架构>，运行时默认版本统一选择。扩展依赖由扩展声明锁文件，安装到所属扩展数据目录；Pinory 镜像只提供系统库与 Pinory 自身依赖，不提供扩展默认 Node/Python。详见[运行环境](runtime-environments.md)。

## 适配器合同

实现位于 app/core/security/sandbox，接口在 types.ts。增加一个模块实现 SandboxAdapter，并在 registry.ts 注册；环境选项和说明由注册信息生成。

- id、label、platforms、isolation、priority、setup 描述平台与准备说明。
- layout 声明真实或映射文件系统、目标解释器、编译 Worker、依赖准备和运行组件。
- features 声明实际支持的文件、网络、内存和进程限制；无法落实必需限制时必须拒绝。
- detect 返回可用性及原因，不能以程序存在代替完整执行测试。
- start(context) 接收已授权命令、项目、工作目录、环境、挂载、限制和取消信号，返回标准流及 terminate、cleanup。

process 是标准输入输出、错误和生命周期事件的合同，可以不是 Node ChildProcess，也不要求本机 PID。远程 SDK 需要转换事件；输出交接前暂停，Runner 接管后恢复。close 在输出完成后发出。

terminate 必须停止真实任务及子进程，不能只断开本机 CLI 或网络连接。cleanup 释放任务资源；两者可重复执行，清理失败不得报告成功。容器生命周期与单任务生命周期分别管理。

适配器属于可信宿主，Worker 不能通过 RPC 注册适配器、自选宿主路径或修改执行模式。映射式远程实现还必须承担文件提供和回收；只启动远程命令不足以完成接入。快照与暂停恢复是以后可扩展能力，不是当前必选合同。

## 浏览器

浏览器是 resources/apps/pinory-browser 中的 App，宿主桥位于 app/builtin-apps/browser。UI 与 Agent 工具使用同项目 Worker；Worker 是逻辑服务和任务进程，不等于每次新建一个容器。多个会话通过服务的会话隔离及 Profile 所有权协调并发，容器复用不会取消 Profile 互斥。

关闭 UI 释放观看连接与接管租约，业务工具仍可使用。浏览器按照真实 App 来源通过相同 Runner 和数据分配流程，不为某个 Skill 建例外。详见[浏览器 App](browser.md)。

## 验证

检测通过同一 ExecutionRunner 验证项目写入、项目外拒绝与禁网，结束后回收测试环境再删除目录。回归包含同项目并发和重复使用、不同项目与网络边界、取消单任务不杀其他任务、失效恢复及回收竞态。Linux/macOS 原生隔离仍需在相应操作系统验收，Windows 的 WSL 结果不替代它们。

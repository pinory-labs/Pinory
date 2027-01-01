# 扩展数据与操作接口清单

[English](extension-api.md) · **简体中文**

状态：按现有代码盘点，不是全部能力在所有语言和前端中均可调用。接口受当前项目、扩展身份、执行模式和既有权限约束。App 前端在 iframe；插件/ App 后端可为 Node Worker 或独立 HTTP 进程；Skill 沿调用它的 Agent 或扩展身份，不能假定自己有 App iframe SDK。

本文列出扩展可调用的数据与操作接口，以及各传输方式的能力边界。

## 扩展后端现有能力

公开类型以 `resources/extension-runtime/host-api-contract.ts` 为准，Core 实现与 SDK 同向依赖此合同，不从公开包反向导入 `app/`。HTTP 方法登记在 `docs/public/schemas/host-api-v1.openapi.json`，普通 JSON 操作共用 `extension-host-dispatch.ts` 分发。参数、流和传输差异见 `docs/public/extension-backends.md`；完整 Node 对象不等于 HTTP 可序列化对象。

| 数据或功能 | 现有入口 | 扩展可以得到或做什么 | 主要边界 |
| --- | --- | --- | --- |
| 当前身份 | `runtime.context()`、`version/extensionId/extensionKind/cwd/data` | 当前项目、调用 Agent/会话（存在时）、扩展及分配的数据目录 | 会话身份不存在时不猜；不能提交身份替代宿主身份 |
| 会话历史 | `sessions.list/read` | 枚举本项目已登记 Agent 的会话元数据，按字节分页读正文 | 指定 Agent，受历史访问能力与归属校验；不是全宿主对话库 |
| 文件 | `files.request` | 列位置、检查权限、指定项元数据、列目录、搜索、读、提交、建目录、移动、删除；可操作项目文件、自己的数据及已授权共享原件 | 稳定引用不能直接交原生 fs；需要原生访问时先由绑定执行调用 `files.path`；受管接口有大小限制与授权检查 |
| 来源管理 | `files.sources` | 分页列来源/接收者、浏览可分享位置、创建/修改/移除、接收/拒绝/重新邀请；登记、修改、断开[外部服务器连接](file-sources.zh-CN.md#外部连接合同) | 通用 `file-sharing` 权限；浏览/创建还遵守普通文件读取策略；实际外部连接另需网络及相应凭据权限。管理界面由 App 实现。企业/云端通过可信绑定账号，不返回全部项目 |
| 流上传 | `files.upload`；HTTP `POST /v1/files/upload` | 有背压的二进制文件创建、进度由调用方自行展示、可取消 | 本地默认不限；可信单次上传策略、原子不覆盖、每 Worker/HTTP 网关最多 8 个活动流；不是大文件下载/覆盖接口 |
| 路径 | `files.path`、Node `path`/`paths` | 项目、自有数据及已接受共享的稳定引用与当前执行路径转换 | Docker绑定Worker惰性取得原生来源视图；隔离HTTP未绑定此能力，明确失败；原生路径不持久化，见[文件来源](file-sources.zh-CN.md) |
| Agent | `agent.list/capture/release/start/read/cancel` | 获取当前项目 Agent、发起工作、获取状态和取消 | 工作及来源绑定项目和扩展，不自动继承当前浏览器所选 Agent |
| 合作 | `collaboration.start/read/dispatch/wait/cancel` | 在同项目登记、派发、查看和取消分工 | Host API 的 start 与 dispatch 是生命周期接口；Agent 工具只需 dispatch；不提供跨项目 Agent 协作 |
| 模型 | `ai.capture/generate/fork` | 捕获或复用会话上下文快照、模型推理、增量文本与用量 | 有模型及调用授权；不是任意读取提供商密钥的接口 |
| 活动 | `activity.update/list/markRead/cancel` | 上报自己的工作状态、进度、用户取消 | 按项目和扩展归属，不能操作其他扩展的活动 |
| 后台 | `background.schedule/cancel/bindAccount/unbindAccount`；Node 另有服务句柄 | 注册计划、取消、绑定账户；Node 管理持续服务 | 后台须启用；执行和资源回收有独立生命周期 |
| 配置与数据 | Node `extensions.readConfigState`、`data`、`extensions.notifyDataChanged`；HTTP `config.read/data.changed` | 读自身配置与已分配数据目录，通知数据变化 | Worker 内非本机模块只允许自身配置；数据层不等于全局磁盘授权 |
| 执行 | Node `security.enforceExecution/runCommand/startCommand/connectMcp`；HTTP `command.run/start/write/stop` | 按宿主策略执行命令；Node 可建立受管 MCP 连接 | 需要相应授权；HTTP 不等同 Node 的 `connectMcp` 和同步对象 |
| 用户输入与凭据 | `interaction.request`、`secrets.unlock` | 请求用户输入、申请解锁已有 Provider | 解锁不等于任意读取保险库或拿到所有密钥 |
| 浏览器 | `browser.call/panel/openDisplay/readDisplay/writeDisplay/closeDisplay` | 受管浏览器调用、面板和画面 | 画面和面板有所属连接约束；不是任意扩展都有浏览器 App 的画面权限 |
| 通道 | Node `channel`：通知投递、消息去重、回复/压缩/重置、处理器注册等 | 通道插件处理外部消息并调用所属项目 Agent | Node/Worker 通道能力不在现有 HTTP v1 方法表中；不能说所有语言已等价 |
| 锁 | `locks.acquire/release` | 对本项目同一扩展的短共享资源加租约 | 作用域限定，不代替数据库事务或系统全局锁 |
| 扩展元数据 | Node `extensions.discoverResources/readManifest/readConfigState` | 在运行边界内读取扩展资源、清单和自身配置 | 本机和非本机 Worker 的可发现范围不同，不是通用宿主管理员接口 |

## App 前端现有能力

`resources/extension-runtime/app-client.ts` 封装 MCP App 消息；前端不直接拿 Node Host API 或宿主 React 实例。

| 类别 | SDK | 取得的数据或操作 |
| --- | --- | --- |
| 上下文与生命周期 | `getContext/onLifecycle/capabilities/runtimeCapabilities` | 项目、包、实例、可用时的 Agent/会话、配置、显示状态、可选主题和运行能力；接收生命周期变化 |
| 布局和外观 | `requestDisplayMode`、主题变量、`setBackHandler` | 显示模式、返回操作、可选主题对接；不共享宿主 React 实例 |
| 自己的业务接口 | `httpUrl` 与 SDK 请求 | 访问该 App 声明的业务后端，不是任意宿主管理接口 |
| Agent | `compose/ask/startAgent/captureAgent/readWork/subscribeWork/waitWork/cancelWork/openAgent` | 往输入框填内容、发起/跟踪工作、打开会话；是否实际调用模型按对应操作决定 |
| 项目合作 | `startCollaboration/readCollaboration/dispatchCollaboration/waitCollaboration/cancelCollaboration` | 本项目内工作分工生命周期 |
| 文件与来源 | `files.select/stat/read/save/saveAs`、`fileLocations`、`openDocument` | 选择引用、仅读取元数据、读取原件和版本化保存；完整读取由 SDK 有界分段并提供累计进度与中断诊断；另含已接受共享位置及来源身份；可选 `fileSourcesChanged` 回调通知来源登记变化 |
| App 间交接 | `shareFile/openApp/launch/shareApp/installApp` | 按宿主流程交接文件、打开或分享 App；文件交接和长期共享原件不是同一概念 |
| 状态 | `updateActivity/listActivity/markActivityRead/cancelActivity`、`dirty` | 上报活动与未保存状态 |
| 宿主通信 | `setTools/updateContext/openLink/close` | 暴露 UI 工具、更新模型上下文、打开链接、关闭视图 |

## 接入限制

1. 文件 App 与其他授权扩展使用相同的共享邀请、来源管理及文件接口。原生 Worker 来源视图和各协议的支持范围见[文件来源](file-sources.zh-CN.md)。未注册的 Provider 类型不构成可用入口。
2. 前端、Node、HTTP 各有不同能力集合；部分 Node 方法是同步本地对象或回调，不能直接跨语言调用。接入时按对应合同确认输入输出、身份、权限、取消、生命周期和错误。
3. 前端可读上下文中包括项目和包相关信息，Agent 历史/模型/文件是更敏感的数据能力；各按现有来源和权限控制。隔离模式不把宿主绝对路径作为扩展业务引用；本机完整访问中的原生系统调用能力不能用 Host API 限制来冒充沙箱。
4. 会话历史按项目 Agent 查询，不无条件遍历其他项目；共享在接受邀请前不获得目录或文件权限，接收者看不到其他接收者名单。
5. 项目及同实例来源 `files.request` JSON 文件上限15 MiB；HTTP单次JSON 4 MiB，传输帧限制仍独立适用。外部服务器受管预览/编辑限512 KiB，目录可选 `operations` 提示当前来源支持的操作；缺省维持普通项目操作。它不是权限授予。`files.upload` 是项目/同实例来源的有背压二进制创建，不支持外部服务器；单次上传与总目录配额由可信部署模块提供，缺少所需系统适配器时明确失败，扩展不能自行解除额度。

受管 `read/readBinary` 与 `list/stat/search` 使用同一有界系统读取资源，普通文件内容在Core主线程之外读取。读取期间取消、共享修订或执行模式改变会在返回数据前再次检查；超时不是操作成功，也不表示内核阻塞已经解除。调用者需呈现错误或允许用户重试，不循环自动重放。原生已授权文件访问仍可直接使用语言标准文件接口，调用这些可选Host方法不是前提。

精确合同参考：`docs/public/extension-contract.md`、`docs/public/extension-backends.md`、`docs/public/apps.md`、`docs/public/schemas/host-api-v1.openapi.json`、`resources/extension-runtime/host-api-contract.ts` 及 `app-client.ts`。待开发能力不能提前使用；扩展不直接加载 `app/` 源码。SDK 是可选封装，原生语言仍可通过 HTTP 和自身标准文件接口接入。

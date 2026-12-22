# Python / 原生后端示例

[English](README.md) · **简体中文**

新建常驻业务后端请优先使用[HTTP 进程示例](../http-process-app/README.zh-CN.md)，它无需应用作者编写 Node 适配层。本例演示一次性子命令：界面通过 HTTP 调用业务程序，Agent 通过 MCP 调用同一业务逻辑。

这个包的业务计算分别使用 Python 和编译后的 Go 程序。UI 与 MCP 协议使用官方 SDK；包自己选择一个薄 Node 协议适配层，不是 Core 强制要求。若目标语言的 MCP SDK 已真实支持 `2026-07-28`，可以直接声明 stdio 服务，完全去掉 Node 后端适配层，见 [运行环境](../../runtime-environments.zh-CN.md)。不能把旧 SDK 的版本字符串改成新版冒充支持。

页面采用工作区和安全布局（`presentation.mobile: "workspace"`、`presentation.layout: "safe"`），不自行预留胶囊高度。需要背景铺满时，按[布局与手机安全区](../../app-platform.zh-CN.md#布局与手机安全区)同步调整清单与页面。

清单使用 `uiSource: "entry"`，直接加载静态页面。`app.connect()` 只完成页面与宿主桥接，取得业务 HTTP 地址，不连接后台 MCP。“计算”按钮请求独立的 `calculate` HTTP API；它和 MCP 工具复用 `business.mjs` 的参数校验、项目配置与受管命令。MCP 不可用或空闲断开时，页面仍能计算；只在 Agent 协作或显式 MCP 操作时建立 MCP 连接，不做预连接和心跳。完整数据读写与草稿示例见[笔记示例](../notes-app/README.zh-CN.md)。

将本目录复制到 Pinory 仓库外，安装本包声明的依赖并构建：

```sh
npm install
npm run build
```

默认 Python 后端无需 Go，示例仅用 Python 标准库。需要第三方库时，在 `environment.dependencies.lockFiles` 声明含哈希的锁文件即可。宿主选择解释器和此扩展的 venv；扩展无需猜测安装位置。见[运行环境](../../runtime-environments.zh-CN.md#私有依赖)。

原生版本在开发机器执行 `node build.mjs --native`。可以用 `PINORY_GO` 指定编译器，或用 `GOOS`、`GOARCH` 交叉编译；生成的 `bin/worker-<platform>-<arch>` 随包发布。使用者不需要 Go。只在包中确实存在目标平台二进制时，将应用配置 `backend` 设置为 `native`。

发布时用 Pinory 的 `node scripts/package-app.mjs <本包目录> <新输出目录>`，或自行打包等价的独立产物。只有明确要求[离线交付](../../marketplace-offline-dependencies.zh-CN.md)时才加 `--with-dependencies --target=linux-x64`，目标按实际运行系统和架构填写。它收集锁定的依赖归档，不下载解释器或编译原生程序。`app.json.files` 显式携带 Python 和原生业务资产；示例源码、构建工具与编译器无需出现在安装包中。这个示例仅声明项目数据和项目业务实例，因此同一份产物可以分别安装到系统、全局或项目目录，路径均由宿主上下文提供。项目安装只在当前项目可见，也不能使用全局或系统数据层；其它包的合法安装层还取决于各自的清单声明。

这个示例不增加常用应用、不调用模型。计算结果保存在本应用的项目私有数据目录 `calculations.json`；UI 和 Agent 的 `calculate`、`history`、`queue_calculation` 工具复用同一业务服务。宿主数据锁串行化跨 Worker 更新，原子替换文件避免读到半份 JSON；历史最多 100 条、任务最多 100 条、等待任务最多 20 条。这是有界示例存储，复杂业务应自行采用合适的事务数据库。

要验证“5 秒后后台计算”，先在扩展设置启用本应用的后台运行，并在权限设置预先允许本应用执行命令。关闭页面后由宿主调度，等待期间不靠 App 计时器或 MCP 保活；重新打开能看到结果。后台关闭时显示“已保存，后台尚未同步”，再次启用后台会从业务文件恢复待登记任务。缺少执行权限时任务暂停，用户在后台状态中处理权限；不会在后台弹审批或自动放权。任务只进行无外部副作用的计算，使用稳定任务 ID 去重，因此可声明安全重试。

包内 handler 在严格隔离时使用受管 Runner，语言命令仍经过宿主执行入口；缺少可用隔离后端或所需运行资产时拒绝执行。也可以直接声明由目标语言实现的受管 stdio MCP，不依赖 Node 业务适配。

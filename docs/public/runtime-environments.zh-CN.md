# 多语言与扩展运行环境

[English](runtime-environments.md) · **简体中文**

Pinory 将语言环境、编译工具、扩展依赖和用户数据分开管理。App、插件与 Skill 共用这套机制。除内置支持的 Node、Python、Go、Rust 和 .NET 外，也可使用明确的其它可执行文件，或提供固定版本、平台资产和 SHA-256 的分发声明。每份安装的范围和数据层上限仍由实际目录决定，详见[扩展合同](extension-contract.zh-CN.md#安装配置与身份)。界面继续是 Web；后端直接实现[HTTP 进程合同](extension-backends.zh-CN.md)，无需自己实现 MCP 或编写 Node 胶水。

## 目录职责

| 内容 | 默认位置 | 所有者 |
| --- | --- | --- |
| 共享解释器、编译器/工具链、Bash、搜索工具和浏览器 | `<installation>/runtime` | 整个安装共享 |
| 无共享安装权限时准备的扩展私有运行环境 | `.pi/dependencies/<扩展标识>/<平台>/<组件>@<版本>` | 当前项目的该扩展 |
| 宿主自身的 Node 依赖 | `<installation>/node_modules` | Pinory 构建/发布 |
| 包内代码、UI、预先打包的依赖 | 扩展安装包 | 扩展作者 |
| 项目按需准备的 Node 模块或 Python venv | `.pi/dependencies/<扩展标识>/<平台>/` | 当前项目的该扩展，与 `.pi/data` 分开 |
| 不具备 Linux 文件权限语义时的隔离依赖 | 项目 `.pi/dependencies/<扩展标识>/linux.squashfs` | 当前项目 |
| 下载缓存 | `PINORY_HOME/.pi/cache` | 用户，可重建 |
| 第三方 HOME/AppData/配置/临时文件 | `PINORY_HOME/runtime-home` | 用户 |

`<extensionData>` 是扩展获分配的默认可写数据目录，通常是项目的 `.pi/data/<kind>.<id>/`。`<平台>` 以实际运行位置为准，例如 `win-x64`、`linux-x64` 或 `macos-arm64`。锁文件仍使用 `win32-x64`、`linux-x64`、`darwin-arm64` 等目标键。能通过就绪检查的旧安装可继续用；新增或重建写入上表的位置。

`PINORY_HOME` 可指向安装目录之外。运行期间，除明确管理的 `runtime` 外，安装目录的源码、资源和文档保持只读；构建、安装宿主依赖和发布属于开发/维护动作。第三方配置、证书及已安装工具不是缓存，不能把整个 `runtime-home` 清空。

## Docker 运行环境

在线准备 Node 依赖使用锁定的 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline`，优先复用已有下载缓存；不在打开应用的关键路径额外请求 npm 审计或募捐信息。冷启动诊断分别记录依赖准备、进程启动和 Worker 初始化耗时，不能把首次下载依赖的时间当成容器重建时间。

Docker/Podman 的 Runner 镜像只包含系统库、浏览器和 Pinory 自身的 JavaScript 依赖，不提供 Node、Python 等扩展运行环境。Runner 启动所需的 Linux Node 也从安装级 `runtime` 挂载；保存隔离环境并检测时，Pinory 按镜像的 Linux 架构下载校验对应版本，并在该镜像中实际启动检查。镜像不再把自带解释器注册成共享运行环境。

运行时归档从代码声明的上游地址下载。宿主可在启动 Pinory 前设置 `HTTPS_PROXY`/`HTTP_PROXY`，并用 `NO_PROXY` 指定直连地址；宿主只把这些代理变量传给一次性的运行时准备进程，不放进扩展业务进程。隔离 Runner 下载时，代理地址还必须能从 WSL/Docker 内访问。代理只转发运行时归档请求，不改变模型、扩展或 Bot 的联网策略。Python、Node 等归档仍须通过 SHA-256 校验才会安装；代理或镜像不能绕过校验。修改代理环境变量后需重启 Pinory。

Node、Python、Go、Rust 等解释器或编译工具优先复用共享 `runtime`。业务依赖的安装位置见[私有依赖](#私有依赖)。Windows 本机和 Linux 隔离环境使用各自的成品。Windows、macOS 和不支持 Linux 文件权限的共享文件系统上，隔离环境先在临时磁盘目录安装，再将成品写入项目 `.pi/dependencies/<扩展标识>/linux.squashfs`。容器重建后可直接复用。支持 Linux 安装权限的文件系统直接使用目录。Agent 和该项目发布的 Bot 可以复用项目内同一份 Linux 依赖；Bot 只读使用授权的产物。项目依赖挂载的位置固定，更新其中的内容不需要重建容器。

`/app/runtime` 挂载宿主机上与 `userdata` 同级的 `runtime` 目录，保存所有平台的解释器、浏览器和工具。更新镜像保留这些组件；`userdata` 仍挂载到 `/data`。隔离 Runner 需要准备的程序依赖使用项目 `.pi/dependencies`，不混入共享解释器目录。

更新镜像应保留上述两个持久目录。数据挂载与启动命令见[Docker 部署](docker.zh-CN.md)。

## 解释器选择

Node、Python、Go、Rust、.NET、rg 和 fd 共用安装清单与版本选择器。它只读取当前运行系统和架构下、清单完整且可执行文件存在的安装，按版本从高到低尝试；未声明版本时选择最高可用版本，扩展声明版本范围时选择范围内最高版本。显式可执行路径优先，并实际执行版本检查；无效时直接报错。

运行环境是执行程序所需的解释器、标准库、编译器或浏览器程序；扩展依赖是业务代码使用的 npm/Python 包等。npm、pip 属于安装工具。Python venv 借用选定的解释器，为单个扩展隔离第三方包，并非重新安装完整 Python。因此，解释器可以共享，扩展的第三方包和 venv 始终跟随扩展，不能写入 Pinory 的 `node_modules` 或共享 runtime。

当没有兼容的已安装版本时，本机模式先判断共享 runtime 的安装权限，允许或可以正常申请授权时，优先安装到共享 runtime。隔离进程不能直接写共享 `runtime/`；项目 Agent 可以通过 Pinory 宿主的运行组件管理器请求安装白名单中的组件。宿主按官方来源、版本、目标平台和精确目录执行安装，隔离进程仍以只读方式挂载 runtime。本机模式也使用同一个管理器。两种模式都先查找共享组件，再复用本扩展的已安装组件；确实缺失才按所选存储申请写入与下载权限。不捕获用户拒绝、网络失败或已安装组件的执行故障来换目的地重试。

Agent 可用 `manage_runtime` 查看当前执行目标支持的组件、检查安装状态或请求安装缺少的组件。内置白名单包括 Node.js、Python、Go、Rust、.NET Runtime、ASP.NET Core Runtime、.NET SDK、ripgrep 和 fd；具体系统与架构支持范围由各上游分发包决定。省略 `version` 时选择最新受支持版本，也可指定精确版本或兼容范围。Pinory 自行选择官方来源和目标目录、校验上游摘要，并立即返回任务 ID；随后用 `status` 和任务 ID 查询 `authorizing`、`resolving`、`installing`、`ready` 或 `failed` 状态。联网权限与精确 runtime 目录写入权限分别检查。扩展不能通过此工具传入下载地址、目标平台或安装目录。

Rust 构建 WebAssembly 时，请求 `{"action":"install","component":"rust","buildTarget":"wasm32-unknown-unknown"}`。源码锁定了 Rust 版本时，传入精确的 `version`；没有合适的已安装版本且没指定精确版本时，使用官方稳定版。只装 `rust` 不会附带 WASM 标准库。指定构建目标后，Pinory 会复用合适的 Rust 工具链，只补齐缺少的目标，并验证能编译和链接后才报告 `ready`。安装要求 Pinory 宿主与项目执行环境的系统和架构一致。就绪后先检查 `cargo --version`，再按源码的方式构建，例如 `cargo build --locked --release --target wasm32-unknown-unknown`。项目专用构建工具和原生链接器仍按源码要求单独准备。随包交付编译好的 WASM 和所需资源后，运行应用不需要安装 Rust。

浏览器组件同样在白名单中：`browsers/chromium`、`browsers/fingerprint-chromium`（App 支持的版本）和 `browsers/obscura`。例如，在 Windows 的隔离项目中，项目 Agent 可通过 `manage_runtime` 请求 `{"action":"install","component":"browsers/obscura","version":"0.2.9"}`，宿主会准备 Linux 版本。返回 `ready` 即可使用；否则用 `{"action":"status","jobId":"返回的任务 ID"}` 查询。这不会切换账号、重启会话或授予浏览器 App 写权限。

下载浏览器、Node.js、Python、Go 或 .NET 归档时，任务状态中的 `progress.received` 表示已接收的字节数；上游提供文件大小时，还会返回 `progress.total`。字节收齐不等于安装完成，请等校验和解压完成并返回 `ready` 后再使用。

私有安装沿用同一安装器、版本/平台目录、清单、校验、锁及原子发布规则，不创建另一套分发格式。私有程序不加入公共 PATH，子进程通过准备计划提供的明确路径调用。扩展也可以在自己的合法可写范围内自行安装工具，并通过显式 `executable` 使用，仍受文件、联网与资源限制；不能写宿主共享 runtime。关闭扩展或容器不会删除这些持久文件，其回收跟随所属扩展数据与项目资源的生命周期。

默认版本不满足扩展声明的版本范围时，仍可使用已安装的兼容私有版本或显式可执行文件；不会换用系统 PATH，也不会下载不兼容版本。自动安装版本当前为 Node `22.21.1`、Python `3.12.15`；Python 使用完整的 python-build-standalone（发布批次 `20261013`），支持 venv/pip，不使用 Windows embeddable 裁剪版。下载使用锁和临时目录，验证成功后才提交安装；离线或不可写时报告失败原因。

已登记的兼容 Node/Python 如果执行或版本探测失败，会返回 `RUNTIME_PROBE_FAILED`（阶段 `runtime-probe`），保留超时、退出码或启动错误；不会把执行故障当成“未安装”再申请下载或重装。仍会尝试其他已登记的兼容版本。宿主安装授权只允许写入受管运行时目录，不扩大扩展的执行挂载；显式调用目录范围、只读限制、网络与来源权限仍生效。

受管环境按环境名、版本、系统和架构分层保存：

```text
runtime/
  node/22.21.1/win32-x64/node.exe
  node/22.21.1/linux-x64/bin/node
  python/3.12.15/win32-x64/python.exe
  python/3.12.15/linux-x64/bin/python3
  go/<version>/linux-x64/...
  rust/<version>/linux-x64/...
  dotnet/<version>/win32-x64/dotnet.exe
  dotnet-aspnetcore/<version>/linux-x64/dotnet
  dotnet-sdk/<version>/darwin-arm64/dotnet
  bash/5.3.20/win32-x64/usr/bin/bash.exe
  tools/rg/15.2.0/win32-x64/rg.exe
  tools/fd/10.5.0/win32-x64/fd.exe
  browsers/fingerprint-chromium/150.0.7871.186/win32-x64/chrome.exe
```

所有随 Pinory 管理的运行程序使用同一目录格式：`runtime/<名称>/<版本>/<系统>-<架构>/`。例如 Node 为 `runtime/node/22.21.1/win32-x64/`，Python 为 `runtime/python/3.12.15/win32-x64/`，Bash 为 `runtime/bash/5.3.20/win32-x64/`；搜索工具和浏览器也按此方式放置，不同系统、架构或版本互不覆盖。每个程序目录包含 `.pinory-runtime.json`，写明名称、版本和目标平台。`runtime/commands` 是稳定的命令入口，不是某个语言版本。宿主临时工作放在 `PINORY_HOME/runtime-home/Temp`，不放进解释器目录；扩展仍使用自己获分配的临时目录。Git 不随 Pinory runtime 提供，Git 功能使用系统 PATH 中的 Git。

浏览器也只通过上述清单发现受管程序，不回退执行平铺的 `browsers/<名称>/chrome`。普通浏览器使用 Google 官方 Chrome for Testing 稳定版（Chromium 内核），目录填写实际浏览器版本，独立于开发测试用的 Playwright；主动安装或更新时才查询官方 Stable 渠道。指纹浏览器使用 App 固定发布版本和预期 SHA-256。包内可执行文件保留上游归档的子目录，由清单指定相对位置。浏览器使用锁、Profile 和账号配置属于 App 数据，不能放入程序目录。浏览器 App 的安装、更新入口要求本机模式及共享 runtime 写入权限，不向无权限项目开放私有安装回退；复用现有程序不需要安装权限，详见[浏览器 App](browser.zh-CN.md)。这不改变一般扩展在自己依赖目录内按权限准备环境的合同。

启动器、Core、Agent、App、插件、Skill 与容器 Worker 共用运行时清单和选择器。Windows 启动脚本在 JavaScript 可运行前只找一个兼容 Node 来引导；启动后由同一解析器选择并切换到实际使用的最高兼容版本。显式 `PINORY_NODE` 覆盖仍优先。Agent shell 的 `node` 使用启动 Pinory 的 Node；沙箱使用为该沙箱选择并挂载的 Node。App、插件与 Skill 的 Node/Python 命令通过同一解析器选择最高兼容版本。缺少时按权限下载到对应版本目录；已安装程序以只读方式供项目使用。不会从未版本化的 `runtime/node`、`runtime/python` 或 `runtime/bash` 根目录回退查找。

Agent 的 `python`、`python3`、`pip`、`pip3`、`go`、`cargo`、`rustc`、`rustdoc`、`dotnet` 通过 `runtime/commands` 的按需入口使用同一解析器。版本化环境不全部加入公共 PATH，每次操作只把选中的工具目录加入自己的环境。可用 `pinory-runtime <language> ...` 使用 `runtime/catalog/<language>.json` 中的环境声明；这些直接调用的入口只复用已准备的组件，不自行授权下载。已安装的系统环境可用 `executable` 明确指定。

当前执行宿主/调度器的 Node 目录保留在 PATH，用于启动环境解析器；不生成再次调用 `node` 的同名调度脚本。Agent shell 的默认 Node 版本与启动器选中的版本一致；扩展需要不同版本时，在 `environment.version` 声明约束。

Go 使用官方发布清单选择符合版本要求的稳定版及当前平台归档，验证官方 SHA-256。Rust 使用官方 channel 清单选择版本，校验 rustup 引导程序后安装 minimal 工具链，不修改系统 PATH。`environment.target` 可指定 Rust 目标三元组：准备目标标准库后实际编译链接探针；缺少链接器或系统 SDK 会报告具体失败，不能因为找到 cargo 就声称可交叉编译。Windows MSVC SDK、Apple SDK 等系统组件不由一个语言编译器替代；本机制不自动下载系统 SDK。

宿主、Agent、受管扩展和启动器使用同一个布局解析器。不会把扩展的私有 vendor 环境放进公共 PATH。Agent 统一使用 Bash；Windows 使用 `runtime/bash/<版本>/win32-<架构>/usr/bin/bash.exe`，Bash 自带的 MSYS 命令只在该 Bash 进程内生效，不覆盖系统 PowerShell 或其他宿主命令。系统 Git 仍由系统 PATH 提供。

## MCP stdio 声明

`environment.language` 是开放的环境标识（小写字母开头，允许数字和 `-`，最多 32 位），不是固定语言列表。默认版本探针为 `--version`（Go 为 `version`），从输出读取数字版本；其它程序可配置 `probeArgs`。没有内置下载器的语言可显式设置 `executable`，或提供下列固定分发声明：

```json
{
  "language": "another-language",
  "version": "^7.2",
  "distribution": {
    "version": "7.2.1",
    "platforms": {
      "linux-x64": {
        "url": "https://vendor.example/sdk-7.2.1-linux-x64.tar.gz",
        "sha256": "替换为真实的64位小写十六进制SHA256",
        "root": "sdk",
        "executable": "bin/compiler"
      }
    }
  }
}
```

该片段只示意字段，发布前必须替换 URL 与校验和。当前平台必须有对应资产，归档路径不能越界。下载、校验、解压和版本执行检查成功后原子发布到 `runtime/<language>/<version>/<platform>-<arch>`；相同目标的并发准备共用锁，失败清理临时目录。

构建需求与运行需求分开。开发时通过 Agent 的工具链命令，或 `pinory.security.runCommand({executable:"cargo",arguments:["build","--locked","--release"],environment:{language:"rust",version:"^1.90",target:"目标三元组"}})` 构建；发布清单只声明成品运行所需环境。Go 的 GOPATH/模块缓存、Rust 的 CARGO_HOME/target 目录按调用扩展的数据目录隔离。Node/Python 的 `dependencies` 字段管理锁文件依赖；其它语言的包管理由各自锁定的构建流程负责，不在共享工具链目录安装应用依赖。

Python 后端示例（其 SDK 必须真实支持声明的协议）：

```json
{
  "transport": "stdio",
  "protocolVersion": "2026-07-28",
  "command": "python",
  "args": ["./server.py"],
  "environment": {
    "language": "python",
    "version": "~3.12",
    "dependencies": {"lockFiles": {
      "default": "./requirements.lock",
      "linux-x64": "./requirements-linux-x64.lock",
      "win32-x64": "./requirements-win32-x64.lock"
    }}
  }
}
```

Node 服务使用 `command: "node"`、`language: "node"`，依赖锁为包内 `package-lock.json`。声明运行依赖的内置 App、插件也必须随包带锁文件；启动和构建预检会校验清单与锁文件一致。相对入口按包目录解析。`version` 支持单一版本、`=`、`>=`、`^` 或 `~` 前缀，不支持组合范围。不声明 `environment` 的简单 `node`、`python`、`python3` 命令也使用统一解释器选择；自动准备私有依赖需要显式声明。

原生程序声明 `command: "./bin/server-win32-x64.exe"`，省略 `environment`。扩展自己选择平台入口，不使用开发机绝对路径。远端 HTTP MCP 的运行环境由服务部署方管理。

## C# 与 .NET

| `environment.language` | 用途 | 版本探针 |
| --- | --- | --- |
| `dotnet` | 执行依赖 `Microsoft.NETCore.App` 的已编译 DLL | `dotnet --list-runtimes` 检查对应框架 |
| `dotnet-aspnetcore` | 执行依赖 `Microsoft.AspNetCore.App` 的已编译 DLL | `dotnet --list-runtimes` 检查对应框架 |
| `dotnet-sdk` | 构建、发布等开发操作，不作为成品的运行依赖 | `dotnet --list-sdks` |

三个环境的启动命令都是 `dotnet`，各自选版、登记和复用。下例适用于 MCP stdio；HTTP 进程后端使用相同的 `command` 和 `environment`，将 DLL 写到 `process.entry`：

```json
{
  "command": "dotnet",
  "args": ["./backend/Worker.dll"],
  "environment": { "language": "dotnet", "version": "10.0" }
}
```

应声明与发布产物 `*.runtimeconfig.json` 匹配的版本系列，例如 `10.0` 允许 `10.0.x`；Pinory 的版本选择不改写应用自身的框架和 roll-forward 设置。一并发布 DLL、`*.runtimeconfig.json`、`*.deps.json` 及应用自己的 NuGet 依赖和平台原生资产；不能在另一个平台加载 Windows 专用二进制。Self-contained 发布物使用原生入口，不声明 .NET 环境。需要编译时用受管命令显式选择 `dotnet-sdk` 并传 `build` 或 `publish` 参数；`environment.dependencies` 不替代 NuGet 锁文件和还原流程。

受管命令缺少兼容环境时，从 Microsoft 发布清单为实际运行平台（Windows、macOS 或 Linux 的 x64/arm64）选取稳定 ZIP 或 tar.gz，验证官方 SHA-512 后探测并登记，不运行系统安装程序。未指定版本时，首次下载选当前受支持的 LTS；指定范围时从受支持的稳定渠道选匹配版本。已登记的兼容版本仍可复用；未登记且不再支持的版本不会从内置下载器自动安装。不会回退到 PATH 里的 `dotnet`。本机按权限写共享 `runtime/<环境>`；隔离项目先读共享 Linux 环境，缺失时经扩展依赖授权写自己的 `dependencies/<平台>/<环境>@<版本>`，不会改写共享目录。自定义 Linux Runner 必须具备 .NET 所需的系统库，Pinory 不替镜像安装系统包。

同一台宿主可在共享 `runtime/` 中并列准备本机和隔离项目所需的 .NET 版本，例如 `dotnet/10.0.15/win32-x64/` 和 `dotnet/10.0.15/linux-x64/`。有兼容版本时，首次运行也无需下载 .NET。Bot 只读使用已准备好的 Linux 环境。

## 私有依赖

扩展作者交付成品和所需的锁文件。`vendor/npm/*.tgz`、`vendor/<platform>-<arch>/*.whl` 是可选的安装材料；`node_modules` 和 Python venv 才是可运行的依赖。业务数据另存 `.pi/data`。

- **安装和更新**：即便扩展全局安装，每个项目也只在自己的依赖目录准备依赖。先复用已就绪的环境，再校验随包材料，获准后只下载缺件。摘要不符时停止安装。受管安装不运行 npm 安装脚本，也不编译 Python 源码。结束后清理本次安装的临时文件。
- **普通启动**：读取与当前平台、解释器及锁匹配的项目依赖。运行权不会授予改写系统或全局扩展的权限。一次安装被拒绝或校验失败，不换位置重试。
- **隔离项目和 Bot**：包本体只读。隔离 Runner 在项目依赖目录准备 Linux 产物；Bot 只使用作者项目已准备并获准挂载的部分。不会把 Windows 安装的 `node_modules` 或 venv 作为 Linux 成品使用。
- **开发环境**：自定义解释器、npm 项目配置和工作区链接不由维护器代为运行，仍在实际运行入口按声明处理。Go、Rust、.NET 的构建缓存也不等于成品依赖。只需交付编译结果的扩展应直接随包提供目标平台成品。

按目标平台选 `platform-arch` 锁；缺少精确项时使用 `default`，两者都没有则在启动业务进程前报错。离线材料完整时无需联网；否则下载仍受项目网络策略约束。扩展通过解释器或模块加载器使用依赖，不通过 `PINORY_DATA_DIRS` 拼接安装路径。

Node 的依赖由锁文件、`package.json`、包内 `.npmrc`、本地 `file:` 依赖或工作区、实际解释器和目标平台决定。首次准备运行 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline`。只改业务源码时复用同一份 `node_modules`，需要时更新相应的命令或模块运行视图。运行视图保持 Node 原有的 ESM/CommonJS 查找规则，扩展安装包不会被改写。需要 native addon 或依赖安装脚本的包应预构建并发布适用平台的程序资产。

Node 在 `vendor/npm/` 查找与锁文件匹配的归档。缺少的归档由受管安装器按授权下载，再以离线模式运行 npm。

Python 在项目依赖目录建立 venv。所有依赖，包括间接依赖，需固定版本并带发行文件的真实 SHA-256 摘要。先使用 `vendor/<platform>-<arch>/` 中匹配的 wheel，缺件按授权下载。pip 只读取本地文件，按锁校验并执行 `pip check`。中断安装不会被当作可用环境。锁文件和资源必须位于包内，越界路径或指向包外的符号链接会被拒绝。

Windows 的 Python 私有环境使用扩展长度路径，数据仍在原分配目录，不要求修改系统注册表或搬迁项目。宿主先创建 venv，再用该环境的解释器独立初始化 pip 和安装锁定依赖；这样保留长路径，并能报告真实安装错误。完成标记只在所有步骤成功后写入。

安装输入变化时更新对应平台的依赖。安装失败时还原原有依赖。卸载时，项目依赖在没有同类同 ID 的其他安装使用时回收，和是否保留业务数据无关。详见[卸载规则](plugin-management.zh-CN.md#卸载)。

商城默认推荐[轻量包](marketplace-offline-dependencies.zh-CN.md)，本机和隔离环境都按实际运行目标准备项目依赖。不在宿主根目录为某个扩展安装包。

从 Linux 隔离环境切换到 Windows 本机时，需要单独准备 Windows 依赖。App 会显示当前步骤、已用时间和已下载的字节数。能确定总量时，进度条按字节前进；已通过校验的包数单独显示。下载后还要安装和检查。若校验值不符，作者应核对目标平台和 Python 版本，重新生成对应的锁文件。

授权后，只要 Pinory 仍在运行，关闭 App 不会中断安装。重新打开可查看同一任务的进度，安装完成后直接复用。关闭最后一个窗口后，不会为已取消的请求启动业务后端。后台安装失败可在工作台的活动记录中查看。

安装失败后，已打开的 App 自动重连不会重新下载。按提示解决问题后，点**重试**或重新打开 App。Pinory 会根据已校验的 Python 依赖包估算展开空间。空间紧张时分批安装，每批完成后只清理本次下载的临时包，全部依赖通过最终检查后才会启用。

安装失败会清理临时下载，恢复上次可用的依赖。进程异常退出后，Pinory 会在启动时和下次安装时检查本机项目依赖，未完成的批次可能需要重新下载。未写完的依赖文件在重启后清理；共享运行环境的临时文件在重试同一目标时清理。卸载会回收没有其他安装使用的私有依赖，保留共享运行环境和默认保留的业务数据。清理项目依赖不需要启动容器服务。

### 下载源配置

Python 依赖包默认可用 PyPI 官方源和清华 TUNA 镜像；npm 依赖包可用 npm 官方源、Yarn 和华为云。Node.js 发行包除官方源外还可用清华和中科大镜像，Rust 还可用中科大镜像。Python 解释器使用单独的发行源，不从 PyPI 下载。换源不会放宽校验要求。

独立运行时，从本机项目打开「设置 → 账户 → 下载源配置」。绑定个人账号不改变配置归属。接入账号系统后，由管理员在账号后台为对应主机设置。断连期间沿用该绑定最近一次确认的配置；首次同步前、账号系统未给这台主机指定下载源时，运行环境和项目依赖都使用内置源。切换绑定不会继承原主机的配置。

只填写要覆盖的分组。例如 `{"packages":{"npm":{"mode":"fixed","source":"npm-origin"}}}` 指定 npm 官方源。自定义源需要 ID、匹配的协议和不含凭据的 HTTPS 目录。`auto` 只在需要下载时比较候选源；`fixed` 只用指定源，失败即停止。恢复默认可清除覆盖项。切换下载源不会重装已就绪的依赖。

```json
{
  "catalog": { "company-npm": { "protocol": "npm", "base": "https://packages.example.org/npm/" } },
  "packages": { "npm": { "mode": "auto", "sources": ["company-npm", "npm-origin"] } }
}
```

## Skill 脚本依赖

Skill 仍是 Agent 加载的指令和资源，不会单独启动 Worker。若 Skill 提供需要运行环境的入口，可在 Skill 根目录放置 `pinory.runtime.json`，按脚本或 DLL 路径声明同一套 `environment`。Node 和 Python 还可声明锁文件：

```json
{
  "version": 1,
  "scripts": {
    "scripts/run.py": {
      "language": "python",
      "version": "~3.11",
      "dependencies": {
        "lockFiles": {
          "linux-x64": "requirements-linux-x64.lock",
          "win32-x64": "requirements-win32-x64.lock",
          "darwin-arm64": "requirements-darwin-arm64.lock"
        }
      }
    }
  }
}
```

Agent 和 Bot 执行已加载 Skill 的 `python <skill-script>`、`node <skill-script>` 或 `dotnet <skill-dll>` 时，都按当前 Runner 的操作系统和架构选择运行环境与扩展锁文件。Bot 只复用已准备的依赖。DLL 可声明 `dotnet` 或 `dotnet-aspnetcore`，不触发 SDK 安装。扩展依赖存于项目 `.pi/dependencies`，与作者资料授权无关。离线 Python 依赖按 `vendor/<platform>-<arch>/` 随 Skill 发布；容器镜像不为扩展提供系统 Python 或 Node。Python 锁文件须包含完整依赖和哈希；Node 默认使用 `package-lock.json`，也可声明对应平台的锁文件。没有声明的脚本不会触发安装，未加载的扩展不会取得运行授权。

脚本声明的运行环境可进一步列出它会启动的子进程环境。Pinory 使用同一解析器准备每个子环境，并注入 `PINORY_<名称>`，名称转成大写；例如 `python` 对应 `PINORY_PYTHON`。启动器应把该路径传给子进程，不要自行从 `PATH` 猜 Python 版本：

```json
{
  "version": 1,
  "scripts": {
    "scripts/run.mjs": {
      "language": "node",
      "subprocesses": {
        "python": {
          "language": "python",
          "version": "~3.12",
          "dependencies": {
            "lockFiles": {
              "linux-x64": "requirements-linux-x64.lock",
              "win32-x64": "requirements-win32-x64.lock"
            }
          }
        }
      }
    }
  }
}
```

容器 Runner 也挂载 `runtime/commands`，并用保留 Runner 环境的非登录 Shell。这样命令会进入 Pinory 的版本选择器，不会因镜像自带的系统版本或登录 Shell 重置 `PATH` 而换环境。

脚本通过 `PINORY_DATA_DIRS` 取得宿主分配的数据路径，例如 Python 可解析其 JSON 并取 `default`。同一个受管命令的准备阶段和实际运行阶段会在相同的容器路径挂载该分配目录，因此子进程 runtime 和脚本数据路径都能被实际命令使用；默认情况下不会因此挂载整个项目 `.pi`。首次安装依赖会先走网络权限审批，然后才运行包管理器；网络被禁止或尚未获批时不会启动下载。严格隔离需要联网时，应按项目网络设置配置；需要离线运行时，Skill 包应提供可离线安装的依赖资产。

## 托管 Node 入口的加载

Worker 是 Node 模块的可选执行优化；独立进程是各语言共用的另一种执行适配方式。两者共用宿主能力和授权，不各自维护模型、会话、配置或权限实现。保留 Worker 的理由、HTTP 能力范围及同步维护规则见[后端合同](extension-backends.zh-CN.md#一套能力两种执行方式)。现有模块入口无需迁移为进程入口。

App 和插件的包内 JSON/HTTP/MCP handler、项目服务由同一套扩展运行层托管。本机模式按活跃项目惰性创建 Node 进程，在其中按扩展运行 Worker 线程，进程启动时固定 `cwd` 为项目根；不同项目不共享或轮流修改 `cwd`。标准 `readFile("reports/a.json")` 因而从当前项目解析，包资产仍使用 `context.packageDir`，私有数据使用 `context.pinory.data`。这不是安全沙箱，本机模式仍有宿主账号的系统权限。严格隔离继续使用受管 Runner/Supervisor，不把不同权限扩展合并进同一进程。

Worker 保留自己的模块缓存和现有租约；最后一个模块回收后关闭项目进程，不为每个项目预热或另加保活计时器。同项目进程崩溃会中断该进程内的扩展，后续显式调用可恢复；其它项目与 Core 不随之退出。关闭或父侧通信断开时清理所属线程及已登记的子进程。静态页面打开仍不启动后台、MCP 或依赖安装。

定时任务与前台调用遵循同一项目路径合同：本机模式按项目惰性复用该项目的 Worker 进程，工作目录固定为项目根；不同项目不共享模块全局状态，也不轮流切换 `cwd`。因此处理器可直接使用相对路径访问当前项目，数据使用 `context.pinory.data`，包资产使用 `context.packageDir`。这会按同时活跃的项目增加进程数，但仍由已有租约惰性创建并在空闲后回收，不预热项目或增加独立保活机制。模块函数形式的纯后台服务不预先监听 HTTP 端口；`projectServices.api` 使用已有业务 HTTP 适配器，后台回调到来时准备后端。

容器中托管的 Node App/插件把依赖准备产物与业务 Worker 生命周期分开管理。宿主只保留至多 128 项产物位置和就绪凭据，按项目、扩展身份、包路径、源码与依赖输入指纹、目标架构和解释器文件身份区分；源码、锁文件或解释器变化会重新准备。业务 Worker 回收后重开，不再为同一产物单独启动准备进程，授权、环境与挂载仍按本次请求生成。Supervisor 在启动业务代码前核验包凭据和依赖目录，产物消失或凭据不符时只允许在这个前置阶段重新准备一次；业务代码已开始后不自动重放。此优化不保留业务进程，也不把某次安装的临时网络权限带到后续执行。其它 Runner 保持原有准备与授权流程。

启动诊断分别记录包指纹、准备 Runner、解释器探测、依赖安装、Node 启动和 Worker 内模块加载；准备 Runner 包含进入执行环境及退出清理的时间，不能把它全部算成包管理器耗时。Worker 的初始化总时间也包含进入目标环境和通信；各模块导入可并行，分段耗时不应直接相加。Skill 命令使用同一个依赖安装与源码分代实现，已有依赖不会因脚本源码更新而重新安装；一次性命令不使用上述 Worker 产物注册表。

宿主依入口按需加载能力；扩展也应把可选大型依赖和耗时初始化放到实际业务函数，缓存成功的初始化，失败时允许后续显式重试，并在停止时释放资源。Pi `runtimeEntries` 的工厂和回调在受管扩展 Worker 执行，可信代理向原生 Pi 注册可序列化工具、异步命令及限定事件；Pi 继续负责事件顺序与结果聚合。支持范围和未支持接口的明确错误见[Pi 运行合同](pi-runtime.zh-CN.md#新版入口取舍)，不将 JSON 子集当成完整 Pi 扩展加载器。外部 stdio MCP 保留独立进程与原有协议。Pinory 的发布包必须包含完整 `build/server/` 和同级 Worker 分块，隔离运行挂载整个运行目录；不能只复制 Worker 入口文件。具体合同见[开发、重载与诊断](apps.zh-CN.md#开发重载与诊断)。

跨系统挂载的 runtime 还有安装器模块读取成本。容器中需要安装 Node 依赖、且 runtime 所在文件系统不适合 Linux 高频小文件读取时，宿主为所选受管 Node 发行版规划 npm 安装器缓存。Supervisor 在业务进程之外，将 npm 原子发布到容器临时目录，再只读挂回原来的 runtime/npm 路径。相同运行时身份的 App、插件和 Skill 共用一份，容器停止时自动释放；并发首次准备只复制一次，失败的未完成副本可清理重建。版本及源文件身份变化使用新的缓存，缓存命中只检查完成标记和必要入口，不递归扫描目录。该区由 Supervisor 管理，扩展无法直接访问原始缓存或取得写权限，容器配置不随扩展安装改变。Linux 原生文件系统直接读取 runtime，不额外复制；包内自带或显式指定的自定义解释器保持原有路径，不套用受管 runtime 缓存。

安装器缓存属于 Pinory 的运行工具，不是扩展依赖。Node 版本、锁文件、安装参数和最终 `.pi/dependencies` 位置不变。npm/pip 的临时下载位于本扩展 `.pi/dependencies/<扩展标识>/<平台>/<语言>/.install`，安装结束后清理，不与其他扩展共享；没有依赖安装需求时不会准备 npm 缓存。准备进程保留宿主分配的临时目录，不能重算为映射盘上的 `runtime-home/Temp`。这些规则由 App、插件和 Skill 共用，不依赖某个扩展名称。

## 包内 handler 调用其它语言

可信 Node handler 可以直接使用 Node API，也可通过通用 Host SDK 使用受管环境：

```js
import {join} from "node:path";
const result = await context.pinory.security.runCommand({
  executable: "python",
  arguments: [join(context.packageDir, "worker.py"), JSON.stringify(input)],
  cwd: context.pinory.data.default,
  environment: {language: "python", version: "~3.12"},
  reason: "Run the package business worker",
  constraints: {timeoutMs: 15000, maxOutputBytes: 65536}
});
if (result.code !== 0 || result.timedOut) throw new Error(result.stderr);
const value = JSON.parse(result.stdout);
```

该入口与插件共用，不是 App 特例，也不要求所有进程必须使用它。输入输出和业务错误由包处理。受管执行和隔离边界见 [安全规则](security.zh-CN.md)。

准备与实际执行使用同一执行身份和 Runner。隔离时包和通用运行组件只读挂载，自有数据按授权范围挂载。声明语言或命令不会获得共享 runtime 写入权。隔离项目缺少受管解释器或工具链时，准备器使用本扩展的项目依赖目录；[浏览器 App](browser.zh-CN.md) 的安装和更新则只对获准维护共享 runtime 的本机调用开放。

共享解释器的安装权、扩展本体的维护权和项目的运行权分别判断。准备阶段临时批准的联网权限只绑定这次安装，最终业务进程仍使用原来的网络和文件范围。文件写入授权不能替代程序执行授权；隔离执行失败也不会退回宿主执行。

## 统一准备与启动

Agent 调用 Skill 脚本、App/插件启动受管命令、MCP stdio 和进程后端均使用宿主的扩展命令准备器。它生成一份不可变执行计划，固定本次选中的 Runner、授权快照、目标系统与架构、解释器、环境变量及只读/可写挂载。`ExecutionPathMapper` 是唯一的本机/执行环境路径转换器：本机模式保留宿主路径；隔离模式按该计划的挂载表在宿主路径与 `/workspace` 等执行路径间双向转换。调用方必须标明路径来自宿主还是执行环境；混合输入仅在挂载关系可唯一判断时解析，两侧挂载发生冲突就报错。未挂载的绝对路径会在转换处失败，不会被静默当作另一侧路径；路径转换只说明映射关系，不授予文件访问权。最终启动必须通过 `extensionExecutionRequest` 从这份计划生成 Runner 请求；不能在调用点重新挑 Runner、重新拼挂载或丢掉可写数据目录。运行时和依赖准备、最终进程因此使用同一目标环境和路径映射。

依赖按 Runner 实际运行的平台选择锁文件与 wheelhouse。严格隔离下，Linux 容器优先复用只读共享 Linux runtime，缺失的环境经授权准备到本扩展的 `.pi/dependencies/<扩展标识>/<平台>/`；包依赖和 venv 始终写入该扩展自己的 `.pi/dependencies`。Windows/WSL 隔离项目在同一扩展目录中用 `linux.squashfs` 保存 Linux 依赖。Windows 宿主环境不会被拿来充当 Linux 依赖，也不会让包管理器改写 Windows 项目挂载。网络安装仍受项目网络授权和容器网络/DNS配置控制；离线资产可直接使用。准备失败会报告所处阶段（运行时安装、依赖环境创建、pip 引导或依赖安装）；检测到 DNS 解析或连接错误时会指出容器网络/DNS检查方向，不会把它伪装成扩展代码错误，也不会换到宿主机重试。

## 协议与语言

App 当前只接受真实协商成功的 MCP `2026-07-28`；SDK 包版本号不是协议日期。插件保留旧协议接入，新服务优先新版。禁止替换旧协议响应日期冒充支持。某语言 SDK 尚未支持新版时，使用真正支持新版的薄适配层调用业务程序。

推荐使用[HTTP 进程 App 示例](examples/http-process-app/README.zh-CN.md)：UI 与 MCP 共用 Python 或编译后的 Go 业务进程，MCP 由通用官方适配器提供，Host API 不限定后端语言。[一次性子命令示例](examples/polyglot-app/README.zh-CN.md) 仅演示一次性业务程序，不作为常驻业务后端的推荐模板。

后台登记和数据锁同样通过 Host API v1 提供，不要求业务语言直接连接调度数据库。当前 scheduled 清单入口使用 Node 导出，其他语言由包内薄适配入口调用统一受管后端；等待期不需要维持该业务进程。持续监听、项目身份、取消和退出合同见[后台工作](extension-background.zh-CN.md)。

# 多语言与扩展运行环境

Pinory 将语言环境、编译工具、扩展依赖和用户数据分开管理。App 与插件共用这套机制，Agent 命令也使用同一解析器。语言不限于 Node、Python、Go 或 Rust；可使用明确的其它可执行文件，或提供固定版本、平台资产和 SHA-256 的分发声明。每份安装的范围和数据层上限仍由实际目录决定，详见[扩展合同](extension-contract.md#安装配置与身份)。界面继续是 Web；后端直接实现[HTTP 进程合同](extension-backends.md)，无需自己实现 MCP 或编写 Node 胶水。

## 目录职责

| 内容 | 默认位置 | 所有者 |
| --- | --- | --- |
| 共享解释器、编译器/工具链、Bash、搜索工具和浏览器 | `<installation>/runtime` | 整个安装共享 |
| 无共享安装权限时准备的扩展私有运行环境 | `<extensionData>/dependencies/runtimes/<组件>/<版本>/<系统>-<架构>` | 单个扩展；内部安装格式与共享 runtime 一致 |
| 宿主自身的 Node 依赖 | `<installation>/node_modules` | Pinory 构建/发布 |
| 包内代码、UI、预先打包的依赖 | 扩展安装包 | 扩展作者 |
| 自动准备的扩展依赖及 Python 虚拟环境 | `<extensionData>/dependencies/<language>/<hash>` | 单个扩展及数据层；任何模式均不写共享 runtime |
| 权限语义不可靠时扩展 `dependencies` 的底层存储 | 项目专属容器卷，仍呈现在扩展数据目录下 | 单个项目，由扩展数据生命周期管理 |
| 下载缓存 | `PINORY_HOME/.pi/cache` | 用户，可重建 |
| 第三方 HOME/AppData/配置/临时文件 | `PINORY_HOME/runtime-home` | 用户 |

`PINORY_HOME` 可指向安装目录之外。运行期间，除明确管理的 `runtime` 外，安装目录的源码、资源和文档保持只读；构建、安装宿主依赖和发布属于开发/维护动作。第三方配置、证书及已安装工具不是缓存，不能把整个 `runtime-home` 清空。

## Docker 运行环境

在线准备 Node 依赖使用锁定的 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline`，优先复用已有下载缓存；不在打开应用的关键路径额外请求 npm 审计或募捐信息。冷启动诊断分别记录依赖准备、进程启动和 Worker 初始化耗时，不能把首次下载依赖的时间当成容器重建时间。

Docker/Podman 的 Runner 镜像只包含系统库、浏览器和 Pinory 自身的 JavaScript 依赖，不提供 Node、Python 等扩展运行环境。Runner 启动所需的 Linux Node 也从安装级 `runtime` 挂载；保存隔离环境并检测时，Pinory 按镜像的 Linux 架构下载校验对应版本，并在该镜像中实际启动检查。镜像不再把自带解释器注册成共享运行环境。

运行环境和扩展依赖分开：Node、Python、Go、Rust 等解释器或编译工具优先复用共享 `runtime`；缺失且没有共享安装权限时，准备到本扩展的 `dependencies/runtimes`。所有模式下，依赖的逻辑位置都是扩展自己的 `.pi/data/<kind>.<id>/dependencies`。Linux 原生文件系统权限可靠时，包管理器直接写入项目目录；Windows/WSL 的 DrvFS/9p 等权限语义不可靠时，Pinory 只把这个 `dependencies` 子目录的底层存储放进项目专属 Docker 卷，并挂回扩展原有数据路径。卷只是存储介质，扩展仍通过 `PINORY_DATA_DIRS` 中的同一路径访问，其它业务数据继续保存在原来的项目 `.pi/data`。项目隔离使用 Linux runtime，不能把 Windows `node_modules` 当成 Linux 依赖。Node 有锁文件依赖时，Pinory 在该扩展自己的 `dependencies` 目录准备运行副本，使 ESM 能按相邻 `node_modules` 解析依赖；安装包本体保持只读，不被改写。Supervisor 只把当前扩展的数据及依赖路径交给它自己的 Worker。卷根不直接暴露给扩展，也不跨项目共享；删除项目时随项目资源回收，卸载扩展时由扩展数据清理流程处理。首次准备仍遵循锁文件和网络授权，后续命中不重复安装。相同运行环境可由整个安装复用，不同扩展依赖按扩展和平台隔离。Windows 运行环境不能作为 Linux 容器的环境使用；同一安装可同时保存多套操作系统和架构的环境。

`/app/runtime` 挂载宿主机上与 `userdata` 同级的 `runtime` 目录，保存所有平台的解释器、浏览器和工具。更新镜像保留这些组件；`userdata` 仍挂载到 `/data`。扩展配置和用户数据仍按各自的数据目录管理；扩展依赖也属于各自的数据目录，权限语义不可靠时由项目卷承载其 `dependencies` 子目录，不混入共享解释器目录。

更新镜像应保留上述两个持久目录。数据挂载与启动命令见[Docker 部署](docker.md)。

## 解释器选择

Node、Python、Go、Rust、rg 和 fd 共用安装清单与版本选择器。它只读取当前运行系统和架构下、清单完整且可执行文件存在的安装，按版本从高到低尝试；未声明版本时选择最高可用版本，扩展声明版本范围时选择范围内最高版本。显式可执行路径优先，并实际执行版本检查；无效时直接报错。

运行环境是执行程序所需的解释器、标准库、编译器或浏览器程序；扩展依赖是业务代码使用的 npm/Python 包等。npm、pip 属于安装工具。Python venv 借用选定的解释器，为单个扩展隔离第三方包，并非重新安装完整 Python。因此，解释器可以共享，扩展的第三方包和 venv 始终跟随扩展，不能写入 Pinory 的 `node_modules` 或共享 runtime。

当没有兼容的已安装版本时，本机模式先判断共享 runtime 的安装权限，允许或可以正常申请授权时，优先安装到共享 runtime。隔离项目无权修改共享 runtime；受目录范围等限制而不能安装共享组件的本机调用，也可将声明的运行环境准备到扩展自己的 `data/dependencies/runtimes`。两种模式都先查找共享组件，再复用本扩展的已安装组件；确实缺失才按所选存储申请写入与下载权限。不捕获用户拒绝、网络失败或已安装组件的执行故障来换目的地重试。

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
  bash/5.3.20/win32-x64/usr/bin/bash.exe
  tools/rg/15.2.0/win32-x64/rg.exe
  tools/fd/10.5.0/win32-x64/fd.exe
  browsers/fingerprint-chromium/150.0.7871.186/win32-x64/chrome.exe
```

所有随 Pinory 管理的运行程序使用同一目录格式：`runtime/<名称>/<版本>/<系统>-<架构>/`。例如 Node 为 `runtime/node/22.21.1/win32-x64/`，Python 为 `runtime/python/3.12.15/win32-x64/`，Bash 为 `runtime/bash/5.3.20/win32-x64/`；搜索工具和浏览器也按此方式放置，不同系统、架构或版本互不覆盖。每个程序目录包含 `.pinory-runtime.json`，写明名称、版本和目标平台。`runtime/commands` 是稳定的命令入口，不是某个语言版本。宿主临时工作放在 `PINORY_HOME/runtime-home/Temp`，不放进解释器目录；扩展仍使用自己获分配的临时目录。Git 不随 Pinory runtime 提供，Git 功能使用系统 PATH 中的 Git。

浏览器也只通过上述清单发现受管程序，不回退执行平铺的 `browsers/<名称>/chrome`。普通浏览器使用 Google 官方 Chrome for Testing 稳定版（Chromium 内核），目录填写实际浏览器版本，独立于开发测试用的 Playwright；主动安装或更新时才查询官方 Stable 渠道。指纹浏览器使用 App 固定发布版本和预期 SHA-256。包内可执行文件保留上游归档的子目录，由清单指定相对位置。浏览器使用锁、Profile 和账号配置属于 App 数据，不能放入程序目录。浏览器 App 的安装、更新入口要求本机模式及共享 runtime 写入权限，不向无权限项目开放私有安装回退；复用现有程序不需要安装权限，详见[浏览器 App](browser.md)。这不改变一般扩展在自己依赖目录内按权限准备环境的合同。

启动器、Core、Agent、App、插件、Skill 与容器 Worker 共用运行时清单和选择器。Windows 启动脚本在 JavaScript 可运行前只找一个兼容 Node 来引导；启动后由同一解析器选择并切换到实际使用的最高兼容版本。显式 `PINORY_NODE` 覆盖仍优先。Agent shell 的 `node` 使用启动 Pinory 的 Node；沙箱使用为该沙箱选择并挂载的 Node。App、插件与 Skill 的 Node/Python 命令通过同一解析器选择最高兼容版本。缺少时按权限下载到对应版本目录；已安装程序以只读方式供项目使用。不会从未版本化的 `runtime/node`、`runtime/python` 或 `runtime/bash` 根目录回退查找。

Agent 的 `python`、`python3`、`pip`、`pip3`、`go`、`cargo`、`rustc`、`rustdoc` 通过 `runtime/commands` 的按需入口使用同一解析器。版本化环境不全部加入公共 PATH，每次操作只把选中的工具目录加入自己的环境。其它语言可通过 `pinory-runtime <language> ...` 使用 `runtime/catalog/<language>.json` 中的环境声明；不自动借用不明来源的系统解释器，已安装的系统环境可用 `executable` 明确指定。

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

## 私有依赖

依赖锁文件可按平台分别提供。Pinory 根据实际执行环境选择精确的 platform-arch 锁文件，没有精确项时才使用 default；两者都没有时，会在启动扩展进程前报告缺少的平台依赖。锁文件和平台资产由扩展包提供。依赖始终存于该扩展的数据目录；Linux 本地文件系统直接使用这个目录，Windows 项目的 Docker 隔离会将其中的 `dependencies` 子目录放入项目专属卷并挂回原路径。由此 npm/pip 在 Linux 文件系统执行权限操作，扩展仍只看到统一的 `PINORY_DATA_DIRS` 路径。依赖按扩展身份、目标平台、锁文件和 runtime 指纹隔开。准备过程仍走同一个 Runner 并遵守项目网络权限；需要离线运行的包应把可离线安装的资产放进扩展包。

Node 的依赖标识只由安装输入决定：锁文件、`package.json`、包内 `.npmrc`、本地 `file:` 依赖/工作区内容、实际解释器版本、操作系统、架构和安装选项。首次准备运行 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline`，后续只改业务源码不会重装依赖，也不会重新申请安装联网权限。源码另外按内容保存运行副本；新版本连接到同一份已安装的 `node_modules`，不覆盖正在使用的旧源码副本。Windows 使用目录联接，Linux/macOS 使用相对符号链接，所有目标仍位于该扩展自己的 `dependencies` 中。源码版本和依赖版本平级保存，避免叠加长指纹导致 Windows 工作目录超长。入口从副本执行，使 ESM/CommonJS 正确解析私有依赖；包内容和依赖指纹在宿主统一计算，隔离 Runner 使用同一规则。隔离存储的内部源路径只供 Supervisor 建立挂载；宿主工作目录授权和扩展环境变量使用逻辑项目路径，不能把容器卷路径当成宿主路径。不修改原安装包、不使用 `NODE_PATH`，不借用宿主或其它扩展的依赖。需要 native addon 或安装脚本的包应预构建并随包发布。

Python 在自己的执行环境缓存目录建立 venv，以 `pip --require-hashes` 安装锁文件。所有依赖，包括间接依赖，需固定版本并带发行文件的真实 SHA-256 哈希。扩展可把当前平台所需的所有 wheel 放在 `vendor/<platform>-<arch>/`；存在该 wheelhouse 时，Pinory 禁用包索引并只从包内安装，因此不需要网络授权。wheel 缺失或哈希不符会直接失败，不会退回联网。没有 wheelhouse 时才按原有联网授权流程从包索引安装。准备结果含完成标记，中断安装不会被当作可用环境。锁文件和资源必须位于包内，越界路径或指向包外的符号链接会被拒绝。

Windows 的 Python 私有环境使用扩展长度路径，数据仍在原分配目录，不要求修改系统注册表或搬迁项目。宿主先创建 venv，再用该环境的解释器独立初始化 pip 和安装锁定依赖；这样保留长路径，并能报告真实安装错误。完成标记只在所有步骤成功后写入。

升级后安装输入变化才使用新依赖目录；仅源码变化只创建新的源码副本。并发准备同一套依赖或源码时合并处理，完成标记在成功后写入；旧目录不在执行期间自动删除。卸载保留数据时保留依赖，选择删除相应数据层时一并删除；下载缓存可独立清理。默认项目数据意味着全局安装包也可为各项目建立独立环境；跨项目共享自己的依赖需具备并选择全局数据层，见 [数据作用域](plugin-data-scopes.md)。

预先打包的 `node_modules`、vendor、平台二进制仍然支持，它们属于扩展。Node handler 使用随包携带的依赖，不能在宿主根目录执行安装来解决某个扩展的依赖。

## Skill 脚本依赖

Skill 仍是 Agent 加载的指令和资源，不会单独启动 Worker。若 Skill 提供需要 Node 或 Python 依赖的脚本，可在 Skill 根目录放置 `pinory.runtime.json`，按脚本路径声明同一套 `environment` 和锁文件：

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

Agent 通过已加载 Skill 的 `python <skill-script>` 或 `node <skill-script>` 调用时，Pinory 按当前 Runner 的操作系统和架构选择共享或扩展私有的解释器与扩展锁文件。所有模式下，依赖都属于该扩展自己的 `.pi/data/<kind>.<id>/dependencies/`，并通过 `PINORY_DATA_DIRS` 对扩展呈现。Linux 容器直接把依赖写入这个项目目录；Windows 项目经 WSL/9p 映射、或无法确认 Linux 权限语义时，Pinory 仅把 `dependencies` 子目录的底层存储放入项目专属 Docker 卷，并仍挂载回扩展自己的数据路径。这个卷不是另一套扩展缓存目录，扩展无需感知其存在。宿主原生 Linux 文件系统能可靠支持权限时不会创建或初始化该卷。离线 Python 依赖按 `vendor/<platform>-<arch>/` 随 Skill 发布；容器镜像不为扩展提供系统 Python 或 Node。Python 锁文件须包含完整依赖和哈希；Node 使用 `package-lock.json`。没有声明的脚本不会触发安装，未加载的扩展不会取得运行授权。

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

Worker 是 Node 模块的可选执行优化；独立进程是各语言共用的另一种执行适配方式。两者共用宿主能力和授权，不各自维护模型、会话、配置或权限实现。保留 Worker 的理由、HTTP 能力范围及同步维护规则见[后端合同](extension-backends.md#一套能力两种执行方式)。现有模块入口无需迁移为进程入口。

App 和插件的包内 JSON/HTTP/MCP handler、项目服务由同一套扩展运行层托管。本机模式按活跃项目惰性创建 Node 进程，在其中按扩展运行 Worker 线程，进程启动时固定 `cwd` 为项目根；不同项目不共享或轮流修改 `cwd`。标准 `readFile("reports/a.json")` 因而从当前项目解析，包资产仍使用 `context.packageDir`，私有数据使用 `context.pinory.data`。这不是安全沙箱，本机模式仍有宿主账号的系统权限。严格隔离继续使用受管 Runner/Supervisor，不把不同权限扩展合并进同一进程。

Worker 保留自己的模块缓存和现有租约；最后一个模块回收后关闭项目进程，不为每个项目预热或另加保活计时器。同项目进程崩溃会中断该进程内的扩展，后续显式调用可恢复；其它项目与 Core 不随之退出。关闭或父侧通信断开时清理所属线程及已登记的子进程。静态页面打开仍不启动后台、MCP 或依赖安装。

定时任务与前台调用遵循同一项目路径合同：本机模式按项目惰性复用该项目的 Worker 进程，工作目录固定为项目根；不同项目不共享模块全局状态，也不轮流切换 `cwd`。因此处理器可直接使用相对路径访问当前项目，数据使用 `context.pinory.data`，包资产使用 `context.packageDir`。这会按同时活跃的项目增加进程数，但仍由已有租约惰性创建并在空闲后回收，不预热项目或增加独立保活机制。模块函数形式的纯后台服务不预先监听 HTTP 端口；`projectServices.api` 使用已有业务 HTTP 适配器，后台回调到来时准备后端。

容器中托管的 Node App/插件把依赖准备产物与业务 Worker 生命周期分开管理。宿主只保留至多 128 项产物位置和就绪凭据，按项目、扩展身份、包路径、源码与依赖输入指纹、目标架构和解释器文件身份区分；源码、锁文件或解释器变化会重新准备。业务 Worker 回收后重开，不再为同一产物单独启动准备进程，授权、环境与挂载仍按本次请求生成。Supervisor 在启动业务代码前核验包凭据和依赖目录，产物消失或凭据不符时只允许在这个前置阶段重新准备一次；业务代码已开始后不自动重放。此优化不保留业务进程，也不把某次安装的临时网络权限带到后续执行。其它 Runner 保持原有准备与授权流程。

启动诊断分别记录包指纹、准备 Runner、解释器探测、依赖安装、Node 启动和 Worker 内模块加载；准备 Runner 包含进入执行环境及退出清理的时间，不能把它全部算成包管理器耗时。Worker 的初始化总时间也包含进入目标环境和通信；各模块导入可并行，分段耗时不应直接相加。Skill 命令使用同一个依赖安装与源码分代实现，已有依赖不会因脚本源码更新而重新安装；一次性命令不使用上述 Worker 产物注册表。

宿主依入口按需加载能力；扩展也应把可选大型依赖和耗时初始化放到实际业务函数，缓存成功的初始化，失败时允许后续显式重试，并在停止时释放资源。Pi `runtimeEntries` 的工厂和回调在受管扩展 Worker 执行，可信代理向原生 Pi 注册可序列化工具、异步命令及限定事件；Pi 继续负责事件顺序与结果聚合。支持范围和未支持接口的明确错误见[Pi 运行合同](pi-runtime.md#新版入口取舍)，不将 JSON 子集当成完整 Pi 扩展加载器。外部 stdio MCP 保留独立进程与原有协议。Pinory 的发布包必须包含完整 `build/server/` 和同级 Worker 分块，隔离运行挂载整个运行目录；不能只复制 Worker 入口文件。具体合同见[开发、重载与诊断](apps.md#开发重载与诊断)。

跨系统挂载的 runtime 还有安装器模块读取成本。容器中需要安装 Node 依赖、且 runtime 所在文件系统不适合 Linux 高频小文件读取时，宿主为所选受管 Node 发行版规划 npm 安装器缓存。Supervisor 在业务进程之外，将 npm 原子发布到项目已有持久卷的私有安装器区，再只读挂回原来的 runtime/npm 路径。相同运行时身份的 App、插件和 Skill 共用一份，不因安装结束、扩展退出、容器停止或重建而删除；并发首次准备只复制一次，失败的未完成副本可清理重建。版本及源文件身份变化使用新的缓存，缓存命中只检查完成标记和必要入口，不递归扫描目录。该区由 Supervisor 管理，扩展无法直接访问原始缓存或取得写权限，容器配置不随扩展安装改变。Linux 原生文件系统直接读取 runtime，不额外复制；包内自带或显式指定的自定义解释器保持原有路径，不套用受管 runtime 缓存。

安装器缓存属于 Pinory 的运行工具，不是扩展依赖。Node 版本、锁文件、安装参数和最终 `data/dependencies` 位置不变。npm/pip 的下载缓存仍位于本扩展 `data/dependencies/.cache`，不与其它扩展共享；没有依赖安装需求时不会准备 npm 缓存。准备进程保留宿主分配的临时目录，不能重算为映射盘上的 `runtime-home/Temp`。这些规则由 App、插件和 Skill 共用，不依赖某个扩展名称。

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

该入口与插件共用，不是 App 特例，也不要求所有进程必须使用它。输入输出和业务错误由包处理。受管执行和隔离边界见 [安全规则](security.md)。

准备与实际执行使用同一执行身份和 Runner。强制隔离时包和通用运行组件只读挂载，自有数据按合法数据层挂载；Skill 或 App 不会因为声明了某个语言、命令或目录就获得共享 runtime 写入权。隔离项目缺少声明的解释器/工具链时，准备器只在本扩展 `data/dependencies/runtimes` 安装；浏览器 App 的明确安装操作也使用其自身的私有运行环境目录。本机模式具备共享安装权限时，独立的宿主准备授权允许写入指定共享组件目录，不扩大业务文件范围。

运行环境与扩展依赖分别选择存储位置：允许共享安装只影响运行环境，npm 包和 Python venv 仍写入扩展自己的 `data/dependencies`。仅在项目文件系统权限语义不可靠时，将这个子目录映射到项目固定卷，并且只把当前扩展身份对应的目录交给任务。准备阶段需要的临时联网权限只绑定这次安装，最终扩展进程仍使用原来的网络和文件范围及只读运行组件挂载。文件写入授权不能替代程序执行授权。失败不退回宿主执行，不通过换目录规避隔离。下载、依赖安装仍受执行环境网络与目录限制。

## 统一准备与启动

Agent 调用 Skill 脚本、App/插件启动受管命令、MCP stdio 和进程后端均使用宿主的扩展命令准备器。它生成一份不可变执行计划，固定本次选中的 Runner、授权快照、目标系统与架构、解释器、环境变量及只读/可写挂载。`ExecutionPathMapper` 是唯一的本机/执行环境路径转换器：本机模式保留宿主路径；隔离模式按该计划的挂载表在宿主路径与 `/workspace` 等执行路径间双向转换。调用方必须标明路径来自宿主还是执行环境；混合输入仅在挂载关系可唯一判断时解析，两侧挂载发生冲突就报错。未挂载的绝对路径会在转换处失败，不会被静默当作另一侧路径；路径转换只说明映射关系，不授予文件访问权。最终启动必须通过 `extensionExecutionRequest` 从这份计划生成 Runner 请求；不能在调用点重新挑 Runner、重新拼挂载或丢掉可写数据目录。运行时和依赖准备、最终进程因此使用同一目标环境和路径映射。

依赖按 Runner 实际运行的平台选择锁文件与 wheelhouse。严格隔离下，Linux 容器优先复用只读共享 Linux runtime，缺失的环境经授权准备到本扩展的 `data/dependencies/runtimes`；业务依赖和 venv 始终写入该扩展自己的 `data/dependencies`。Windows/WSL 项目仅将这段路径的底层存储放到项目卷并挂回原路径，Linux 原生权限可靠时直接写项目目录。Windows 宿主环境不会被拿来充当 Linux 依赖，也不会让包管理器改写 Windows 项目挂载。网络安装仍受项目网络授权和容器网络/DNS配置控制；离线资产可直接使用。准备失败会报告所处阶段（运行时安装、依赖环境创建、pip 引导或依赖安装）；检测到 DNS 解析或连接错误时会指出容器网络/DNS检查方向，不会把它伪装成扩展代码错误，也不会换到宿主机重试。

## 协议与语言

App 当前只接受真实协商成功的 MCP `2026-07-28`；SDK 包版本号不是协议日期。插件保留旧协议接入，新服务优先新版。禁止替换旧协议响应日期冒充支持。某语言 SDK 尚未支持新版时，使用真正支持新版的薄适配层调用业务程序。

推荐使用[HTTP 进程 App 示例](examples/http-process-app/README.md)：UI 与 MCP 共用 Python 或编译后的 Go 业务进程，MCP 由通用官方适配器提供，Host API 不限定后端语言。[一次性子命令示例](examples/polyglot-app/README.md) 仅演示一次性业务程序，不作为常驻业务后端的推荐模板。

后台登记和数据锁同样通过 Host API v1 提供，不要求业务语言直接连接调度数据库。当前 scheduled 清单入口使用 Node 导出，其他语言由包内薄适配入口调用统一受管后端；等待期不需要维持该业务进程。持续监听、项目身份、取消和退出合同见[后台工作](extension-background.md)。

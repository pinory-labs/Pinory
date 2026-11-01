# 多语言与扩展运行环境

Pinory 将语言环境、编译工具、扩展依赖和用户数据分开管理。App 与插件共用这套机制，Agent 命令也使用同一解析器。语言不限于 Node、Python、Go 或 Rust；可使用明确的其它可执行文件，或提供固定版本、平台资产和 SHA-256 的分发声明。每份安装的范围和数据层上限仍由实际目录决定，详见[扩展合同](extension-contract.md#安装配置与身份)。界面继续是 Web；后端直接实现[HTTP 进程合同](extension-backends.md)，无需自己实现 MCP 或编写 Node 胶水。

## 目录职责

| 内容 | 默认位置 | 所有者 |
| --- | --- | --- |
| 共享解释器、编译器/工具链、Bash、搜索工具和浏览器 | `<installation>/runtime` | 整个安装共享 |
| 宿主自身的 Node 依赖 | `<installation>/node_modules` | Pinory 构建/发布 |
| 包内代码、UI、预先打包的依赖 | 扩展安装包 | 扩展作者 |
| 自动准备的扩展私有依赖 | `<extensionData>/dependencies/<language>/<hash>` | 单个扩展及数据层 |
| 下载缓存 | `PINORY_HOME/.pi/cache` | 用户，可重建 |
| 第三方 HOME/AppData/配置/临时文件 | `PINORY_HOME/runtime-home` | 用户 |

`PINORY_HOME` 可指向安装目录之外。运行期间，除明确管理的 `runtime` 外，安装目录的源码、资源和文档保持只读；构建、安装宿主依赖和发布属于开发/维护动作。第三方配置、证书及已安装工具不是缓存，不能把整个 `runtime-home` 清空。

## Docker 运行环境

Docker/Podman 的 Runner 镜像只包含系统库、浏览器和 Pinory 自身的 JavaScript 依赖，不提供 Node、Python 等扩展运行环境。Runner 启动所需的 Linux Node 也从安装级 `runtime` 挂载；保存隔离环境并检测时，Pinory 按镜像的 Linux 架构下载校验对应版本，并在该镜像中实际启动检查。镜像不再把自带解释器注册成共享运行环境。

运行环境和扩展依赖分开：Node、Python、Go、Rust 等解释器或编译工具放在 `runtime`；扩展锁文件安装出来的包放在对应 App、插件或 Skill 的数据目录。相同运行环境可由整个安装复用，不同扩展的依赖版本互不覆盖。Windows 运行环境不能作为 Linux 容器的环境使用；同一安装可同时保存多套操作系统和架构的环境。

`/app/runtime` 挂载宿主机上与 `userdata` 同级的 `runtime` 目录，保存所有平台的解释器、浏览器和工具。更新镜像保留这些组件；`userdata` 仍挂载到 `/data`。扩展私有依赖、配置和用户数据继续放在各自的数据目录，不混入共享解释器目录。

更新镜像应保留上述两个持久目录。数据挂载与启动命令见[Docker 部署](docker.md)。

## 解释器选择

Node、Python、Go、Rust、rg 和 fd 共用安装清单与版本选择器。它只读取当前运行系统和架构下、清单完整且可执行文件存在的安装，按版本从高到低尝试；未声明版本时选择最高可用版本，扩展声明版本范围时选择范围内最高版本。显式可执行路径优先，并实际执行版本检查；无效时直接报错。

当没有兼容的已安装版本时，只有获得 runtime 安装授权后才会准备默认版本。默认版本不满足扩展声明的版本范围时不会换用系统 PATH，也不会静默使用不兼容版本。自动安装版本当前为 Node `22.21.1`、Python `3.12.15`；Python 使用完整的 python-build-standalone（发布批次 `20261013`），支持 venv/pip，不使用 Windows embeddable 裁剪版。下载使用锁和临时目录，验证成功后才提交安装；离线或不可写时报告失败原因。

受管环境按环境名、版本、系统和架构分层保存：

```text
runtime/
  node/22.21.1/win32-x64/node.exe
  node/22.21.1/linux-x64/bin/node
  python/3.12.15/win32-x64/python.exe
  python/3.12.15/linux-x64/bin/python3
  go/<version>/linux-x64/...
  rust/<version>/linux-x64/...
  git/2.54.0.windows.1/win32-x64/cmd/git.exe
  tools/rg/15.2.0/win32-x64/rg.exe
  tools/fd/10.5.0/win32-x64/fd.exe
  browsers/fingerprint-chromium/150.0.7871.186/win32-x64/chrome.exe
```

所有随 Pinory 管理的运行程序使用同一目录格式：`runtime/<名称>/<版本>/<系统>-<架构>/`。例如 Node 为 `runtime/node/22.21.1/win32-x64/`，Python 为 `runtime/python/3.12.10/win32-x64/`，Bash 为 `runtime/bash/5.3.20/win32-x64/`；搜索工具和浏览器也按此方式放置，不同系统、架构或版本互不覆盖。每个程序目录包含 `.pinory-runtime.json`，写明名称、版本和目标平台。`runtime/commands` 是稳定的命令入口，不是某个语言版本；`runtime/Temp` 是运行数据目录，也不放在版本目录中。Git 不随 Pinory runtime 提供，Git 功能使用系统 PATH 中的 Git。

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

Node 服务使用 `command: "node"`、`language: "node"`，依赖锁为包内 `package-lock.json`。相对入口按包目录解析。`version` 支持单一版本、`=`、`>=`、`^` 或 `~` 前缀，不支持组合范围。不声明 `environment` 的简单 `node`、`python`、`python3` 命令也使用统一解释器选择；自动准备私有依赖需要显式声明。

原生程序声明 `command: "./bin/server-win32-x64.exe"`，省略 `environment`。扩展自己选择平台入口，不使用开发机绝对路径。远端 HTTP MCP 的运行环境由服务部署方管理。

## 私有依赖

依赖锁文件可按平台分别提供。Pinory 根据实际执行环境选择精确的 platform-arch 锁文件，没有精确项时才使用 default；两者都没有时，会在启动扩展进程前报告缺少的平台依赖。锁文件和平台资产由扩展包提供，Pinory 负责在该扩展自己的数据目录准备依赖。严格隔离时，准备过程走同一个 Runner 并遵守项目网络权限；需要离线运行的包应把可离线安装的资产放进扩展包。

Node 根据 lockfile、包内容和解释器生成依赖标识，在自己的数据目录准备包副本，运行 `npm ci --omit=dev --ignore-scripts`。入口从该副本执行，使 ESM 正确解析私有 `node_modules`。不修改原安装包、不使用 `NODE_PATH`，不借用宿主或其它扩展的依赖。需要 native addon 或安装脚本的包应预构建并随包发布。

Python 在自己的数据目录建立 venv，以 `pip --require-hashes` 安装锁文件。所有依赖，包括间接依赖，需固定版本并带发行文件的真实 SHA-256 哈希。扩展可把当前平台所需的所有 wheel 放在 `vendor/<platform>-<arch>/`；存在该 wheelhouse 时，Pinory 禁用包索引并只从包内安装，因此不需要网络授权。wheel 缺失或哈希不符会直接失败，不会退回联网。没有 wheelhouse 时才按原有联网授权流程从包索引安装。准备结果含完成标记，中断安装不会被当作可用环境。锁文件和资源必须位于包内，越界路径或指向包外的符号链接会被拒绝。

Windows 的 Python 私有环境使用扩展长度路径，数据仍在原分配目录，不要求修改系统注册表或搬迁项目。宿主先创建 venv，再用该环境的解释器独立初始化 pip 和安装锁定依赖；这样保留长路径，并能报告真实安装错误。完成标记只在所有步骤成功后写入。

升级后内容变化使用新依赖目录；旧目录不在执行期间自动删除。卸载保留数据时保留依赖，选择删除相应数据层时一并删除；下载缓存可独立清理。默认项目数据意味着全局安装包也可为各项目建立独立环境；跨项目共享自己的依赖需具备并选择全局数据层，见 [数据作用域](plugin-data-scopes.md)。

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

Agent 通过已加载 Skill 的 `python <skill-script>` 或 `node <skill-script>` 调用时，Pinory 按当前 Runner 的操作系统和架构选择安装级 `runtime` 中的解释器与扩展锁文件，再把依赖准备到该 Skill 的 `.pi/data/skill.<id>/dependencies/`。离线 Python 依赖按 `vendor/<platform>-<arch>/` 随 Skill 发布；容器镜像不为扩展提供系统 Python 或 Node。Python 锁文件须包含完整依赖和哈希；Node 使用 `package-lock.json`。没有声明的脚本不会触发安装，未加载 Skill 的包路径也不会取得 Skill 运行授权。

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

App 和插件的包内 JSON/HTTP/MCP handler、项目服务由同一套扩展运行层托管。可信本机模式使用当前 Node 进程中的 Worker 线程；严格隔离使用受管 Runner。Worker 有自己的模块缓存和生命周期，但不是为每个业务请求安装或启动一套 Node 环境。相同项目、安装包和执行约束复用模块；不同执行边界不合并。模块函数形式的纯后台服务不预先监听 HTTP 端口；`projectServices.api` 使用已有业务 HTTP 适配器，后台回调到来时准备后端。

宿主依入口按需加载能力；扩展也应把可选大型依赖和耗时初始化放到实际业务函数，缓存成功的初始化，失败时允许后续显式重试，并在停止时释放资源。Pi `runtimeEntries` 和外部 stdio MCP 各自保留原加载方式。Pinory 的发布包必须包含完整 `build/server/` 和同级 Worker 分块，隔离运行挂载整个运行目录；不能只复制 Worker 入口文件。具体合同见 [开发、重载与诊断](apps.md#开发重载与诊断)。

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

准备与实际执行使用同一授权和 Runner。强制隔离时包和通用运行组件只读挂载，自有数据按合法数据层挂载；只有宿主准备阶段可以写共享运行时。运行时、浏览器、搜索工具和其它受管组件都走这条宿主准备路径，Skill 或 App 不会因为声明了某个语言、命令或目录就获得共享运行时写入权。准备阶段需要的临时联网权限只绑定这次安装，最终扩展进程仍使用原来的网络和文件范围。失败不退回宿主执行，不通过换目录规避隔离。下载、依赖安装仍受执行环境网络与目录限制。

## 统一准备与启动

Agent 调用 Skill 脚本、App/插件启动受管命令、MCP stdio 和进程后端均使用宿主的扩展命令准备器。它生成一份不可变执行计划，固定本次选中的 Runner、授权快照、目标系统与架构、解释器、环境变量及只读/可写挂载。最终启动必须通过 `extensionExecutionRequest` 从这份计划生成 Runner 请求；不能在调用点重新挑 Runner、重新拼挂载或丢掉可写数据目录。运行时和依赖准备、最终进程因此使用同一目标环境和路径映射。

依赖按 Runner 实际运行的平台选择锁文件与 wheelhouse。严格隔离下，Linux 容器使用安装级 Linux runtime，并把扩展依赖写到扩展自己的数据目录；Windows 宿主环境不会被拿来充当 Linux 依赖。网络安装仍受项目网络授权和容器网络/DNS配置控制；离线资产可直接使用。准备失败会报告所处阶段（运行时安装、依赖环境创建、pip 引导或依赖安装）；检测到 DNS 解析或连接错误时会指出容器网络/DNS检查方向，不会把它伪装成扩展代码错误，也不会换到宿主机重试。

## 协议与语言

App 当前只接受真实协商成功的 MCP `2026-07-28`；SDK 包版本号不是协议日期。插件保留旧协议接入，新服务优先新版。禁止替换旧协议响应日期冒充支持。某语言 SDK 尚未支持新版时，使用真正支持新版的薄适配层调用业务程序。

推荐使用[HTTP 进程 App 示例](examples/http-process-app/README.md)：UI 与 MCP 共用 Python 或编译后的 Go 业务进程，MCP 由通用官方适配器提供，Host API 不限定后端语言。[一次性子命令示例](examples/polyglot-app/README.md) 仅演示一次性业务程序，不作为常驻业务后端的推荐模板。

后台登记和数据锁同样通过 Host API v1 提供，不要求业务语言直接连接调度数据库。当前 scheduled 清单入口使用 Node 导出，其他语言由包内薄适配入口调用统一受管后端；等待期不需要维持该业务进程。持续监听、项目身份、取消和退出合同见[后台工作](extension-background.md)。

# 多语言与扩展运行环境

Pinory 将语言环境、编译工具、扩展依赖和用户数据分开管理。App 与插件共用这套机制，Agent 命令也使用同一解析器。语言不限于 Node、Python、Go 或 Rust；可使用明确的其它可执行文件，或提供固定版本、平台资产和 SHA-256 的分发声明。每份安装的范围和数据层上限仍由实际目录决定，详见[扩展合同](extension-contract.md#安装配置与身份)。界面继续是 Web；后端直接实现[HTTP 进程合同](extension-backends.md)，无需自己实现 MCP 或编写 Node 胶水。

## 目录职责

| 内容 | 默认位置 | 所有者 |
| --- | --- | --- |
| 共享解释器、编译器/工具链、Git 和浏览器 | `<installation>/runtime` | 整个安装共享 |
| 宿主自身的 Node 依赖 | `<installation>/node_modules` | Pinory 构建/发布 |
| 包内代码、UI、预先打包的依赖 | 扩展安装包 | 扩展作者 |
| 自动准备的扩展私有依赖 | `<extensionData>/dependencies/<language>/<hash>` | 单个扩展及数据层 |
| 下载缓存 | `PINORY_HOME/.pi/cache` | 用户，可重建 |
| 第三方 HOME/AppData/配置/临时文件 | `PINORY_HOME/runtime-home` | 用户 |

`PINORY_HOME` 可指向安装目录之外。运行期间，除明确管理的 `runtime` 外，安装目录的源码、资源和文档保持只读；构建、安装宿主依赖和发布属于开发/维护动作。第三方配置、证书及已安装工具不是缓存，不能把整个 `runtime-home` 清空。

## Docker 运行环境

Pinory 的基础是 Node.js。Docker 镜像携带 Linux Node、Git、必要系统库和随包依赖，不将 Python 作为宿主基础环境；Windows 的 `runtime` 不会被复制进 Linux 镜像。启动时将镜像提供的 Node 注册到 `/app/runtime/node/<version>-linux-<arch>`，宿主、Agent、插件和 App 通过共享目录使用它。

解释器和工具链是可选组件。首次调用相应环境时才准备，已有兼容版本直接复用；Node 业务不会下载 Python，运行预编译二进制也不会下载编译器。Windows 运行组件不能作为 Linux 容器的环境使用。

`/app/runtime` 挂载宿主机上与 `userdata` 同级的 `runtime` 目录，保存后续安装的解释器、浏览器和工具。更新镜像保留这些组件，避免重复下载；`userdata` 仍挂载到 `/data`。扩展私有依赖、配置和用户数据继续放在各自的数据目录，不混入共享解释器目录。

历史命名卷或匿名卷由 NAS 更新脚本在停机后复制、核验到同级 `runtime`，新容器通过健康和挂载检查后才清理原来不再被引用的运行环境卷。失败时恢复原卷。操作入口见 [NAS 更新](release-packaging.md#nas-update)。

## 解释器选择

受管 Node/Python 命令按以下顺序查找，并实际执行版本检查：

1. 扩展显式指定的兼容 `environment.executable`。
2. 安装级 `runtime` 中兼容的便携解释器。
3. 下载固定版本，校验 SHA-256 后安装进 `runtime`。

显式路径无效时报错，不悄悄换解释器。没有兼容解释器且固定下载版本不满足声明时也报错，应提供兼容发行版或调整要求。当前自动发行版为 Node `22.21.1`、Python `3.12.15`；Python 使用完整的 python-build-standalone（发布批次 `20261013`），支持 venv/pip，不使用 Windows embeddable 裁剪版。下载使用锁和临时目录，验证成功后才提交安装；离线或不可写时报告失败原因。

支持 `runtime/node`、`runtime/python` 的直接布局，以及 `runtime/<language>/<version>-<platform>-<arch>` 的版本布局。支持平台以发行版实际资产为准，不支持的平台不猜测下载地址。Git 沿用便携优先、系统回退，不自动安装 Git。

Agent 的 `python`、`python3`、`pip`、`pip3`、`go`、`cargo`、`rustc`、`rustdoc` 通过 `runtime/commands` 的按需入口使用同一解析器。版本化环境不全部加入公共 PATH，每次操作只把选中的工具目录加入自己的环境。其它语言可通过 `pinory-runtime <language> ...` 使用 `runtime/catalog/<language>.json` 中的环境声明；不自动借用不明来源的系统解释器，已安装的系统环境可用 `executable` 明确指定。

当前执行宿主/调度器的 Node 目录保留在 PATH，用于启动环境解析器；不生成再次调用 `node` 的同名调度脚本。Node 后端仍可通过 `environment` 选择兼容版本，或用 `pinory-runtime node ...` 显式执行受管版本。

Go 使用官方发布清单选择符合版本要求的稳定版及当前平台归档，验证官方 SHA-256。Rust 使用官方 channel 清单选择版本，校验 rustup 引导程序后安装 minimal 工具链，不修改系统 PATH。`environment.target` 可指定 Rust 目标三元组：准备目标标准库后实际编译链接探针；缺少链接器或系统 SDK 会报告具体失败，不能因为找到 cargo 就声称可交叉编译。Windows MSVC SDK、Apple SDK 等系统组件不由一个语言编译器替代；本机制不自动下载系统 SDK。

宿主、Agent、受管扩展和启动器使用同一个布局解析器。不会把扩展的私有 vendor 环境放进公共 PATH。Windows Git Bash 的 GNU 工具只在 Bash 环境中生效，不覆盖公共 PowerShell/System32 命令。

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

该片段只示意字段，发布前必须替换 URL 与校验和。当前平台必须有对应资产，归档路径不能越界。下载、校验、解压和版本执行检查成功后原子发布到 `runtime/<language>/<version>-<platform>-<arch>`；相同目标的并发准备共用锁，失败清理临时目录。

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
    "dependencies": {"lockFile": "./requirements.lock"}
  }
}
```

Node 服务使用 `command: "node"`、`language: "node"`，依赖锁为包内 `package-lock.json`。相对入口按包目录解析。`version` 支持单一版本、`=`、`>=`、`^` 或 `~` 前缀，不支持组合范围。不声明 `environment` 的简单 `node`、`python`、`python3` 命令也使用统一解释器选择；自动准备私有依赖需要显式声明。

原生程序声明 `command: "./bin/server-win32-x64.exe"`，省略 `environment`。扩展自己选择平台入口，不使用开发机绝对路径。远端 HTTP MCP 的运行环境由服务部署方管理。

## 私有依赖

Node 根据 lockfile、包内容和解释器生成依赖标识，在自己的数据目录准备包副本，运行 `npm ci --omit=dev --ignore-scripts`。入口从该副本执行，使 ESM 正确解析私有 `node_modules`。不修改原安装包、不使用 `NODE_PATH`，不借用宿主或其它扩展的依赖。需要 native addon 或安装脚本的包应预构建并随包发布。

Python 在自己的数据目录建立 venv，以 `pip --require-hashes` 安装锁文件。所有依赖，包括间接依赖，需固定版本并带发行文件的真实 SHA-256 哈希。准备结果含完成标记，中断安装不会被当作可用环境。锁文件和资源必须位于包内，越界路径或指向包外的符号链接会被拒绝。

Windows 的 Python 私有环境使用扩展长度路径，数据仍在原分配目录，不要求修改系统注册表或搬迁项目。宿主先创建 venv，再用该环境的解释器独立初始化 pip 和安装锁定依赖；这样保留长路径，并能报告真实安装错误。完成标记只在所有步骤成功后写入。

升级后内容变化使用新依赖目录；旧目录不在执行期间自动删除。卸载保留数据时保留依赖，选择删除相应数据层时一并删除；下载缓存可独立清理。默认项目数据意味着全局安装包也可为各项目建立独立环境；跨项目共享自己的依赖需具备并选择全局数据层，见 [数据作用域](plugin-data-scopes.md)。

预先打包的 `node_modules`、vendor、平台二进制仍然支持，它们属于扩展。Node handler 使用随包携带的依赖，不能在宿主根目录执行安装来解决某个扩展的依赖。

## 托管 Node 入口的加载

Worker 是 Node 模块的可选执行优化；独立进程是各语言共用的另一种执行适配方式。两者共用宿主能力和授权，不各自维护模型、会话、配置或权限实现。保留 Worker 的理由、HTTP 能力范围及同步维护规则见[后端合同](extension-backends.md#一套能力两种执行方式)。现有模块入口无需迁移为进程入口。

App 和插件的包内 JSON/HTTP/MCP handler、项目服务由同一套扩展运行层托管。可信本机模式使用当前 Node 进程中的 Worker 线程；严格隔离使用受管 Runner。Worker 有自己的模块缓存和生命周期，但不是为每个业务请求安装或启动一套 Node 环境。相同项目、安装包和执行约束复用模块；不同执行边界不合并。纯后台项目服务不预先监听 HTTP 端口，业务请求到来时才初始化内部监听。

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

准备与实际执行使用同一授权和 Runner。强制隔离时包和通用运行组件只读挂载，自有数据按合法数据层挂载；只有宿主准备阶段可以写共享运行时。失败不退回宿主执行，不通过换目录规避隔离。下载、依赖安装仍受执行环境网络与目录限制。

## 协议与语言

App 当前只接受真实协商成功的 MCP `2026-07-28`；SDK 包版本号不是协议日期。插件保留旧协议接入，新服务优先新版。禁止替换旧协议响应日期冒充支持。某语言 SDK 尚未支持新版时，使用真正支持新版的薄适配层调用业务程序。

推荐使用[HTTP 进程 App 示例](examples/http-process-app/README.md)：UI 与 MCP 共用 Python 或编译后的 Go 业务进程，MCP 由通用官方适配器提供，Host API 不限定后端语言。旧[子命令示例](examples/polyglot-app/README.md) 仅演示一次性业务程序，不作为常驻业务后端的推荐模板。

后台登记和数据锁同样通过 Host API v1 提供，不要求业务语言直接连接调度数据库。当前 scheduled 清单入口使用 Node 导出，其他语言由包内薄适配入口调用统一受管后端；等待期不需要维持该业务进程。持续监听、项目身份、取消和退出合同见[后台工作](extension-background.md)。

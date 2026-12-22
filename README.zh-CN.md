# Pinory｜元栖

[English](README.md) · **简体中文**

**Pinory 不仅能帮你做应用，还能和你一起用它把事情做完。**

你在对话里说想要什么应用，AI 做好后，你就能直接打开用。

比如，你让 AI 做个报价工具。它把客户的需求整理成报价单，你给其中两项打个折。你确认后，AI 就按你改好的价格导出 PDF。下次报价，直接打开这个工具就行。

Pinory 是开源的 AI 操作系统，装在自己的电脑或服务器上，应用不用单独部署。

[一条命令安装](#一条命令安装) · [下载发行包](https://github.com/pinory-labs/Pinory/releases/latest) · [Docker 部署](docs/public/docker.zh-CN.md) · [开发应用](docs/public/apps.zh-CN.md) · [使用手册](docs/public/README.zh-CN.md) · [MIT 许可证](LICENSE)

## 你和 AI 用的是同一套应用

你可以让 AI 读一遍项目里的发布清单，把没做完的事加进「任务」。关掉对话，待办还在。你可以直接改内容、设定执行时间，或者做完后打个勾。

每个项目都有自己的应用、文件和后台任务。你决定每个 Agent 能用哪些工具。内置的[文件管理器](resources/apps/pinory-files/)、[任务](resources/apps/pinory-tasks/)和[浏览器](resources/apps/pinory-browser/)也都是应用，可以换成你自己写的版本，不用重新编译 Pinory。

## 界面预览

### 工作台

![Pinory 工作台：左侧是任务列表，右侧是与 AI 的对话](.github/images/release-tasks-zh-CN.webp)

### 桌面和手机

左边是[元栖桌面](docs/public/workspace-themes.zh-CN.md)，右边是手机 Web App。两边打开的都是[星环弹球](resources/apps/pinory-starbreaker/)。

<p align="center">
  <a href=".github/images/desktop-zh-CN.webp"><img src=".github/images/desktop-zh-CN.webp" width="76%" alt="元栖桌面：星环弹球在独立窗口中运行，左侧是项目和助手，底部是任务栏"></a>
  <a href=".github/images/webapp-zh-CN.webp"><img src=".github/images/webapp-zh-CN.webp" width="22%" alt="手机 Web App：星环弹球的竖屏球场、触控操作和底部导航"></a>
</p>

## 用你熟悉的编程语言做应用

前端和后端可以自由搭配。比如，你已经有一套 Python 报价脚本，就可以告诉 AI：「保留原来的报价逻辑，用 Vue 做个表单，再让 Agent 也能查价。」

- **[前端](docs/public/apps.zh-CN.md)**：可以用原生 HTML、CSS 和 JavaScript，也可以用 React、Vue 等框架。应用自带前端依赖，不依赖 Pinory 内部的 React。
- **[后端](docs/public/extension-backends.zh-CN.md)**：可以用 Node.js 模块，也可以用 Python、C#/.NET 等语言写独立的 HTTP 服务。Go、Rust 等语言编译的程序也能按同一套接口接入。
- **[运行环境](docs/public/runtime-environments.zh-CN.md)**：在应用清单里声明所需的运行时和版本。直接分发编译好的程序时，随包提供适用于目标系统和处理器架构的版本。

### 一套后端，既给人用，也给 AI 用

以报价应用为例，用户在手机上点「计算」，Agent 在对话里查价，走的是同一个接口。[示例项目](docs/public/examples/http-process-app/README.zh-CN.md)提供了 [Python](docs/public/examples/http-process-app/backend.py) 和 [Go](docs/public/examples/http-process-app/backend.go) 两种后端实现：

```text
Web 表单 ── HTTP ──────────────────┐
                                   ├── POST /calculate ── 你的后端
Agent    ── MCP ── Pinory 适配器 ──┘
```

[表单](docs/public/examples/http-process-app/client.ts)直接请求后端。你在[应用清单](docs/public/examples/http-process-app/app.json)里声明 `calculate` 工具的参数和对应接口，Pinory 就能把工具调用转给同一个后端。你不用再写一套 MCP 服务，报价规则变了也只改一处。

应用还可以让 AI **直接在你正在用的界面里工作**。比如在[笔记应用示例](docs/public/examples/notes-app/README.zh-CN.md)里，让 AI 精简草稿，改动就出现在当前输入框里。要是你在它改稿期间又写了两行，应用会拒绝用旧稿覆盖新内容。最后由你决定是否保存。平时编辑、保存笔记都不需要调用模型。

## 哪些事不用自己从头做？

| 需求 | Pinory 怎么处理 |
| --- | --- |
| 同一个应用，分开管理几套数据 | 全局安装一次，按[项目](docs/public/projects.zh-CN.md)启用。各项目有自己的文件、配置和应用数据。需要共用某份原件时，可以单独授权[只读或编辑](docs/public/collaboration.zh-CN.md)。 |
| 关掉网页后，任务照常跑 | [定时插件](docs/public/examples/scheduled-plugin/README.zh-CN.md)返回下次运行时间，宿主到点唤醒。两次执行之间不需要插件常驻，也不需要调用模型。 |
| 让不同项目的工具分开运行 | 每个[隔离项目](docs/public/sandbox-adapters.zh-CN.md)使用自己的 Docker 容器。同一项目里的应用和 Agent 共用这套环境，不用给每个工具单独部署容器。 |
| 自动化跑到一半，需要人工操作 | 在[浏览器应用](docs/public/browser.zh-CN.md)里查看实时画面，接管操作，处理完再交还控制权，全程使用同一个浏览器会话。 |

## 跑起来

### 一条命令安装

装有 [GitHub CLI](https://cli.github.com/)（`gh`）时，在想存放 Pinory 的位置运行下面的命令，就会把最新版装到新建的 `Pinory` 文件夹里。安装包自带 Node。如果 `gh` 提示登录，先运行 `gh auth login`。已有安装请按[更新说明](docs/public/releasing.zh-CN.md#更新)操作。

**Windows x64 · 命令提示符（`cmd.exe`）**

```bat
mkdir Pinory && gh release download -R pinory-labs/Pinory -p "*-windows-x64.zip" -O Pinory.zip && tar -xf Pinory.zip -C Pinory --strip-components=1
```

双击 `Pinory\Pinory.exe` 启动。解压完成后可以删除 `Pinory.zip`。

**Linux x64 · 终端**

```sh
mkdir Pinory && gh release download -R pinory-labs/Pinory -p '*-linux-x64.tar.gz' -O - | tar -xz -C Pinory --strip-components=1 && ./Pinory/install.sh
```

**Linux ARM64** 使用同一条命令，先把 `linux-x64` 换成 `linux-arm64`。**macOS** 使用 `macos-arm64`（仅 Apple 芯片）。安装后运行 `pinory start`，如果终端找不到命令，就运行 `~/.local/bin/pinory start`。

### 手动下载或使用 Docker

没有 `gh`？可以直接[下载发行包](https://github.com/pinory-labs/Pinory/releases/latest)，支持 Windows x64、Linux x64/ARM64、macOS Apple 芯片和 Docker x64。文件校验和各平台安装步骤见[安装与更新](docs/public/releasing.zh-CN.md)。

也可以在源码仓库根目录用 Docker Compose 构建并启动：

```sh
docker compose up --build
```

打开 `http://127.0.0.1:30143`，创建本机所有者账号，无需注册云端账号。通过局域网或代理首次设置时，还要输入主机上 `userdata/.pi/pinory/owner-setup-code` 里的初始化码。使用[仓库的 Compose 配置](docker-compose.yml)时，路径是 `docker-data/userdata/.pi/pinory/owner-setup-code`。

可以先试试[定时插件](docs/public/examples/scheduled-plugin/README.zh-CN.md)，不用安装额外依赖，也不用配置模型。需要 Agent 时，再到设置里[接入模型](docs/public/model-configuration.zh-CN.md)。使用远程模型时，发给模型的内容会交给相应服务商处理。

### 应用和 AI 能读写哪些文件？

- **本机完整访问**：第一个本地项目默认用这种模式。选了「工作」文件夹，不代表只能访问它。应用和 AI 执行的命令还可能读写「工作」以外的文件，具体取决于运行 Pinory 的系统账号有什么权限。
- **项目隔离**：如果只想让它们接触这个项目的资料，请选这种模式。其他项目的文件需要你明确共享才能访问。

从第二个本地项目开始，[隔离环境](docs/public/projects.zh-CN.md)就绪时默认选「项目隔离」，否则仍选「本机完整访问」。用 Docker 部署 Pinory 服务本身不会自动开启项目隔离。

## 开发者资源

- [Core](app/core/) 管理项目、权限和进程生命周期，[Pi](docs/public/pi-runtime.zh-CN.md) 负责运行 Agent 会话。
- 从[内置应用](resources/apps/)和[插件](resources/extensions/)看实际项目怎么使用[扩展接口](docs/public/extension-contract.zh-CN.md)。
- [应用开发](docs/public/apps.zh-CN.md) · [跨语言后端](docs/public/extension-backends.zh-CN.md) · [Host API 定义](docs/public/schemas/host-api-v1.openapi.json) · [运维命令](docs/public/cli.zh-CN.md)

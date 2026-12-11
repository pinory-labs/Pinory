# Pinory｜元栖

[English](README.md) · **简体中文**

Pinory 是一个轻量图形界面和后端适配层，自带用户数据目录和绿色运行时目录，不依赖外部旧安装。

由 Pi 出发，让应用与智能能力共同栖居的本地运行空间。应用与智能，共栖一处。

当前内核为 Pi 1.9.0。Pinory Runtime｜元栖运行时提供宿主能力，Pinory Studio｜元栖工作台沿用现有 Web 工作界面；Pinory SDK｜元栖开发套件提供可纳入独立包构建的扩展 SDK，跨语言后端通过版本化 Host API 接入。升级详情见 [Pi 运行时契约](docs/public/pi-runtime.zh-CN.md)。

## 目录

```text
app\          Pinory 程序代码
resources\    Pinory 内置 prompt / skill / extension / theme 默认资源
docs\         Pinory 文档
node_modules\ 程序主体依赖，pnpm hoisted 布局，未纳入 Git
patches\      pnpm 依赖补丁源码，随 Git 保存，安装时应用到 node_modules
runtime\      绿色运行时，未纳入 Git
userdata\     用户配置、会话、插件数据，未纳入 Git
```

## 安装与启动

从 [Pinory 最新发行版](https://github.com/pinory-labs/Pinory/releases/latest)下载 Windows、Linux、macOS 或 Docker 安装包。

Windows 发行包解压后双击 `Pinory.exe`，就绪后自动打开浏览器。Windows、Linux、macOS 和 Docker 均可用 `pinory start` 启动、`pinory status` 查看状态、`pinory logs --follow` 看日志、`pinory stop` 停止。发行版默认地址为 `http://127.0.0.1:30143`。详见[安装与更新](docs/public/releasing.zh-CN.md)。

以下为 Windows 源码开发环境的启动方式。

```cmd
start.cmd
```

启动后打开：

```text
http://127.0.0.1:30142
```

启动脚本会先确认后端 `30143` 可用，再启动前端。后端启动失败时查看：

```text
userdata\logs\server-current.out.log
userdata\logs\server-current.err.log
```

局域网访问使用本机 IP：

```text
http://<本机IP>:30142
```

iPhone / iPad 可用 Safari 打开地址，通过「分享 → 添加到主屏幕」添加 Pinory 图标；Android 可用 Chrome 菜单中的「添加到主屏幕」或「安装应用」添加。以后点图标即可在独立窗口中使用，无需开发者账号。页面内「设置 → 添加到主屏幕」提供操作说明，详见 [iPhone / iPad 主屏幕应用](docs/public/iphone.zh-CN.md) 和 [Android 主屏幕应用](docs/public/android.zh-CN.md)。

开发时也可以分开启动：

```cmd
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-pinory.ps1 -Development
```

启动器会从 `runtime/node/<版本>/win32-<架构>` 选择最高的已安装版本，至少需要 Node 22.21.1；没有可用版本时会下载并校验该默认版本。Agent 的 `node` 命令跟随当前 Pinory 进程使用的 Node，App、插件和 Skill 的显式版本要求由运行环境解析器单独匹配。

默认地址：

```text
前端：http://0.0.0.0:30142
后端：http://0.0.0.0:30143
```

## 登录

首次启动先设置本机所有者账号和密码（至少 6 个字符）。本机与远程访问都使用同一登录会话，没有默认账号、固定口令或本机免登录入口。身份、会话摘要和项目登记保存在：

```text
userdata\.pi\pinory\control.sqlite
```

从远程页面首次初始化时，还需输入 Pinory 所在机器上 `userdata/.pi/pinory/owner-setup-code` 中的一次性初始化码。直接在服务所在机器的回环地址访问可完成初始化；经代理访问仍需要初始化码。设置完成后该文件自动删除。

登录 Cookie 有效期为 30 天；关闭页面或重启服务不使它失效，主动退出、撤销设备会话或修改密码会使对应会话失效。设置中的“本机账号”可查看和撤销登录会话。临时网络断开不清空已打开的工作区。

忘记本机密码时，先用 `pinory account-status` 核对数据目录，再运行 `pinory recover-owner` 重设密码。恢复后旧会话失效。Windows 和 SSH 的调用方式见[运维 CLI 手册](docs/public/cli.zh-CN.md)。身份库应连同整个用户数据目录一起备份，复制运行中的 SQLite 数据库时不能漏掉 WAL。

## 文档

Pinory 的使用和开发规则从这里进入：

[公开文档入口](docs/public/README.zh-CN.md)

核心规则：

```text
resources < userdata\.pi < 当前项目\.pi
```

插件目录存在不等于加载，只有 Pinory 启用清单里的插件才会加载。

## 已接入能力

- 项目列表、项目切换、项目改名、工作目录扫描。
- 会话列表、切换会话、新建会话、当前会话改名、安全归档会话。
- 真实 RPC 聊天、引导、停止、总结、分叉、克隆、导出 HTML。
- 模型选择、思考等级、模型 provider/models 配置保存和重载。
- Skill/Prompt/Extension 资源扫描。
- 文件/图片附件上传、工作目录文件引用，按默认打开方式交给文件 App 或其它查看器。
- 自动总结、自动重试动作、引导/跟进队列模式。

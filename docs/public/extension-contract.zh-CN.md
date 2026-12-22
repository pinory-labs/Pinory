# 扩展架构：插件、App、权限与目录

[English](extension-contract.md) · **简体中文**

本文是 Pinory 扩展开发的总入口。App 是插件能力的超集：两者共用发现、配置、Pi 工具注册、Skill、MCP、后台服务、业务 API、授权和生命周期；App 额外提供主工作区 UI 和标准 MCP Apps 交互。App 和插件仍是不同资源，拥有独立安装目录、身份和配置命名空间。App 只接受 MCP 核心协议 `2026-07-28`；插件保留已有版本支持。MCP Apps UI 协议由官方 SDK 独立协商。

## 从这里开始

| 用户需要什么 | 做成什么 | 从哪里开始 |
| --- | --- | --- |
| 让 Agent 按同一套步骤反复做事 | 独立 Skill；不需要服务或界面 | [编写 Skill](#编写-skill) |
| 提供工具、设置或后台工作，不需要主工作区页面 | 插件（`plugin.json`） | [定时插件](examples/scheduled-plugin/README.zh-CN.md)是无需构建的完整包；注册工具另看 [Pi 运行时](pi-runtime.zh-CN.md) |
| 提供主工作区页面，后端可选 | App（`app.json`） | [纯页面 App](apps.zh-CN.md#先做一个纯页面-app)；需要界面工具和 Node HTTP 看[笔记](examples/notes-app/README.zh-CN.md)，使用 Python 或原生程序看 [HTTP 进程示例](examples/http-process-app/README.zh-CN.md) |
| 改变整个工作区的布局或操作方式 | 主题（`theme.json`），不是 App 或插件 | [主题制作路线](workspace-themes.zh-CN.md#制作路线) |

在普通可写目录开发，不在安装副本里改。照着示例做新产品时换成自己的 ID，更新原产品时保持 ID。`sdk/theme/` 是主题 SDK；`sdk/app/` 和 `sdk/plugin/` 是开发入口目录，不是可导入的 npm 包。App 和插件可以直接使用文档中的协议，也可以把 `resources/extension-runtime/` 中实际用到的 helper 构建进成品；安装后不能从宿主源码目录导入。

整体定位与运行边界见[架构](architecture.zh-CN.md)，当前开放给扩展的数据与操作见[接口清单](extension-api.zh-CN.md)；清单区分 Node、HTTP 和 iframe 的实际可用范围。

## 编写 Skill

在工作目录建 `my-workflow/SKILL.md`。头部的 `name` 会成为安装后的 Skill ID，应使用 Pinory 接受的字符并保持稳定。`description` 要写清楚**什么时候**该用它。正文写步骤、输入、输出和失败检查；引用文件相对于 `SKILL.md`，不要保存开发机器上的绝对路径。

```markdown
---
name: my-workflow
description: 当用户要求把会议笔记整理成待办清单时使用。
---

1. 读取用户指定的会议笔记。
2. 列出每条待办、负责人和截止时间；缺少的信息写「未确定」。
3. 逐条核对笔记，确认每条待办都有依据再交付。
```

带脚本或参考资料时安装**整份目录**，不要只导入 Markdown。按下方流程用 `kind: "skill"` 安装，在目标项目和助手里确认可选，再手动选择或让助手试跑一条匹配的任务。脚本需要 Python、Node 或 .NET 时，用 [`pinory.runtime.json`](runtime-environments.zh-CN.md) 声明受管解释器和依赖锁；纯文字 Skill 不需要运行时。随 App 或插件交付的 Skill 放在所属包中，并在顶层 `skills` 声明包内路径。

## 构建、安装与验收

1. **构建成品。** 清单或 `SKILL.md` 放在包根。保留入口、构建后的界面、资源、许可和必要的[生产依赖锁](runtime-environments.zh-CN.md)，不要带 `node_modules`、本地虚拟环境、凭据或用户数据。
2. **先预览，再安装。** 到 **设置 → 扩展** 选择资源类型，导入成品目录。下载的 App、插件和 Skill ZIP 要先解压；主题 ZIP 不解压，走[主题设置](workspace-themes.zh-CN.md#制作路线)。也可以在当前项目调用 `manage_resource`，传入 `{"action":"preview","kind":"app","scope":"project","sourcePath":"build/my-app"}`。插件和 Skill 分别用 `plugin` 和 `skill`。把成品目录放在项目里，不能和安装目标相同。核对 ID 和目标后用相同参数改为 `"action":"install"`。只有确认要替换时才传 `overwrite: true`。
3. **启用并实际试用。** 安装成功不代表已启用或能运行。用目标运行模式新建测试项目，启用或选择资源，打开 App 或调用工具、Skill。按承诺的功能分别测试：页面桥、业务 HTTP、Agent 工具、关闭界面后的后台执行。将成品放到源码仓库外验证，排除宿主源码和依赖兜底；同时验证拒绝授权和错误提示。
4. **验收清理并交付。** 确认停用或卸载会停止服务，业务数据按用户选择保留或删除。报告实测过的环境和操作。上架默认用[轻量包](marketplace-offline-dependencies.zh-CN.md)，构建和试装不等于获得发布授权。

## 哪些约定是必需的

| 范围 | 作者需要做什么 |
| --- | --- |
| 安装和运行 | 提供对应包类型可识别的入口。有清单的 App 和插件提供包 ID 和英文显示名；App 的视图和服务须能按声明打开。遵守授权、隔离和数据目录边界。 |
| 选用的宿主能力 | 用到哪项才实现哪项协议。例如要在宿主目录显示译名才提供展示语言包；要使用宿主加载遮罩才发送加载通知。 |
| 推荐体验 | 跟随宿主语言、保留草稿、提示等待和错误。界面框架、翻译库、加载提示样式由作者选；单语扩展也可以安装使用。 |
| 商城发布 | 声明支持的运行目标，按[商城发布与离线打包](marketplace-offline-dependencies.zh-CN.md)准备成品和锁文件。本地开发无需先上架。 |

## Core 与扩展的边界

公共运行库的源码放在 `resources/extension-runtime/`，只包含可随扩展运行的共享实现；Core 可复用它，但运行库不能反向加载 `app/` 源码。这是源码位置，不是安装后扩展的固定导入地址。项目/全局包直接使用官方 SDK，或将所需共享 helper 纳入自己的发布成品；不得导入宿主源码的相对路径或开发机器绝对路径。宿主能力由运行上下文注入，包资产用 `packageDir` 定位。授权、隔离、会话与模型编排属于 Core，文件预览、下载和任务调度属于各自 App。发布包不包含 `app/` 源码，因此构建检查传递运行依赖，并在没有源码的环境里验证 App 的 MCP 初始化与业务调用。

| 归属 | 职责 |
| --- | --- |
| Core | 项目与会话、模型运行、扩展发现与加载、工具分发、认证与授权、隔离执行、通用传输、生命周期 |
| 插件 | 自己实现工具、命令、Skill、MCP、服务、业务 API，可声明设置面板与辅助面板 |
| App | 插件的全部能力，加主工作区视图和 MCP Apps UI 交互；MCP 接入必须使用新版 |

首次加载耗时时，建议 App 让用户看得出正在等待。可显示自己的加载状态，也可用前端 SDK 的 `withLoading` 请求宿主显示遮罩。该通知不经过后端，不启动 MCP、不增加轮询，见[业务数据加载状态](apps.zh-CN.md#业务数据加载状态)。

文件管理、文件预览和任务调度是扩展业务，代码在各自 App 包内。宿主执行扩展注册的工具，不能依赖某个 App 的业务模块或固定包 ID。聊天附件属于会话的输入输出能力，Core 自己维护它，不依赖文件 App。

扩展专属依赖由扩展声明，不能加入 Pinory 主包或依赖宿主提升安装。Node 用 `package.json` 和 npm 锁，Python 用带版本和摘要的目标锁，其他语言按[运行环境](runtime-environments.zh-CN.md)交付成品。

源码开发先安装宿主依赖。开发服务器和构建命令在重建内置 App 界面前，会检查 App 自己的依赖。优先使用 `ui/package.json`，没有时使用 App 根目录的 `package.json`；依赖缺失或过期时，按同目录的 `package-lock.json` 自动安装，禁用 npm 生命周期脚本。React 和 MobX 必须来自 App 自身，不能借用宿主的版本。需要提前准备所有内置扩展时，运行 `node scripts/install-bundled-extension-dependencies.mjs`；`--production` 只安装运行依赖。已安装的 App 自带构建好的界面。

可选的宿主业务能力通过明确的服务接口装配；例如浏览器能力由宿主装配浏览器服务，Core 的公共 Host API 只依赖该接口。未装配的宿主返回能力不可用，不要求其他扩展安装或加载浏览器实现。授权、调用上下文和生命周期仍由受信任宿主维护，服务接口不向 App 转交授权权力。

App 可以按需使用宿主提供的文件选择、项目文件读写和 App 间分享接口；项目文件操作仍受当前目录访问范围约束，单文件上限可从能力信息读取。插件后台不使用这些浏览器界面接口，应使用自己的业务实现和宿主注入能力。文件管理、预览、格式处理和下载仍由 App 实现；宿主不提供可任意读写磁盘的通用文件接口。直接在宿主 Node 进程运行的扩展属于受信任代码；清单和审批不能自动拦截任意 `fs`、网络、子进程调用。强制隔离需要受管执行环境，无法满足隔离的入口应拒绝执行。

扩展合同先定义发现、注册、执行、生命周期和业务归属，权限作为这些执行入口的策略接入。扩展可以使用普通 Node 能力实现业务，不要求每次内部文件或网络操作都先调用宿主授权 API。使用 Pinory 托管的命令、MCP、浏览器等能力时，由对应宿主入口检查该能力；注册给 Agent 的工具可以通过 Pi 的 `tool_call` hooks 接入调用策略。API 传输与操作审批是两个职责。

项目隔离模式下，用户直接交给项目 Agent 的工作可使用整个项目，包括项目本地的 `.pi/pinory`；宿主控制数据库 `userdata/.pi/pinory/control.sqlite` 位于项目目录外，不进入普通任务的文件视图。Supervisor 按 App/插件身份建立进程文件与网络视图，默认开放项目业务文件、自身包和自身数据，隐藏其余 `.pi` 与其他扩展数据。“修改项目配置”授权开放当前项目整个 `.pi`，包括 `.pi/pinory` 项目运行状态。项目执行模式、来源策略、长期授权和共享关系等真正的授权数据保存在宿主控制数据库；扩展修改项目本地状态最多影响当前项目，不会直接修改宿主授权或其他项目。扩展直接操作文件和扩展调用 Agent，都会保留 App/插件身份；没有该授权时不能借 Agent 扩权。Skill 沿用调用它的 Agent 或扩展身份。本机完整访问下，受管 API 仍执行这些授权，但普通宿主进程的直接系统调用具有当前系统账号的权限，不能宣称与隔离进程同等受限。

受控能力共用 [统一权限系统](security.zh-CN.md#来源目标能力与边界)：普通权限按真实来源、能力类别和授权范围匹配，不绑定业务文本、目标扩展、网站或工具参数。凭据授权另绑定具体引用、字段、用途、调用链和可选网站，不能用一次账号确认取得整个 Provider 的秘密。宿主启动扩展服务与扩展自身业务分别归属各自来源，调用链上的显式拒绝不能被后续执行者覆盖。高级模式省去普通操作审批，目录、隔离、启用状态、运行身份和具体凭据授权仍然有效；扩展 manifest 不需要声明自己可以使用哪些凭据或其它扩展。审批控制记录属于宿主，写项目配置不能自批权限。不得在包内增加另一套审批或来源豁免。

## 安装、配置与身份

创建有清单的 App 或插件时，用稳定 `id` 标识包，`name` 填一次英文显示名。即使插件没有主界面，它在扩展管理页的译名、介绍和设置字段也来自包根 `pinory-locales/`。交付前按[作者步骤和验收方法](interface-language.zh-CN.md#为-app-或插件制作语言包)检查成品；同一份包用于所有界面语言。

| 安装层 | App | 插件 |
| --- | --- | --- |
| 系统 | `resources/apps/<id>/app.json` | `resources/extensions/<id>/plugin.json` |
| 全局 | `userdata/.pi/apps/<id>/app.json` | `userdata/.pi/extensions/<id>/plugin.json` |
| 项目 | `<project>/.pi/apps/<id>/app.json` | `<project>/.pi/extensions/<id>/plugin.json` |

`resources` 是 Pinory 安装资源目录。运行时数据目录可由部署环境指定，上表 `userdata` 表示默认位置。

同一个扩展发布包可以分别安装到任一符合其清单声明的合法层，安装层不改变代码、包内导入路径或构建产物；宿主按实际安装位置注入包目录、项目目录和可用数据目录。系统安装可供该 Pinory 安装下的各项目发现，全局安装可供当前用户的各项目发现，项目安装仅当前项目可见，不会向上注册为全局或系统扩展。数据层声明仍需符合安装层上限，不能通过移动安装包获取超出上限的数据层。

选择键是 `(kind, id)`，同类资源按 **项目 > 全局 > 系统** 选择一个安装。高层包停用或无效时仍遮蔽低层包，不能悄悄加载另一版本。插件支持 Pi 原生独立 `.ts/.js` 入口；App 需要声明 HTML 视图清单。同名 App 与插件可以同时存在，不共享配置、私有数据或后台服务实例。

App 配置在 `apps.entries.<id>`，插件在 `plugins.entries.<id>`。两者共用 `configSchema`、`uiHints`、`configPanel` 和配置合并代码。所有安装层按清单默认值 → 全局设置 → 项目设置合并；项目安装读取上层默认值不扩大其写入范围。App 不放进插件设置。

扩展管理页只编辑当前项目最终生效的配置，不提供项目／全局编辑范围切换。表单显示三层合并结果，保存仅写当前项目相对上层默认值的差异；未修改的继承值不会固化为项目配置。启用和后台运行也只修改当前项目，后台运行开关放在启用开关前。安装位置、宿主配置和扩展业务数据范围是独立概念；业务面板需要管理多个数据层时由扩展明确提供内容选择，不使用宿主配置范围切换。停用的扩展仍可编辑通用配置，业务面板在启用并保存后加载。

`enabled` 与 `backgroundEnabled` 分别控制使用和自动后台工作。定时工作使用持久登记和并行队列；持续消息连接单独声明接收器，不能借用 MCP 或前台页面保活。执行身份、账号绑定、取消和资源回收见 [后台工作](extension-background.zh-CN.md)。

多 Agent 的差异在身份、指令、模型与整包扩展选择，安装、业务配置、数据及项目运行环境仍共用。Agent 名单只收窄可用工具和 Skill，不授予新权限。扩展调用 Agent 应固定 `agentId` 或业务会话绑定；当前会话和捕获来源保留原 Agent，不能跟随浏览器切换。内建合作只在同项目进行。接口与升级合同见 [多 Agent](agents.zh-CN.md)。

宿主扩展配置与扩展内部设置分别管理。接入和运行默认参数使用共享 `configSchema`、`uiHints`、`configPanel` 合同；扩展自己维护的业务设置和数据存放在声明的私有数据层，由包自己的工具、API 或 UI 校验和读写。业务保存不得顺带改写宿主配置，私有数据也不自动套用配置的全局、项目合并规则。这条边界对 App 和插件相同，具体规则见 [配置接入](apps.zh-CN.md#配置接入)。

## 安装、数据与权限

| 概念 | 决定什么 | 不能决定什么 |
| --- | --- | --- |
| 代码安装层 | 从哪里发现代码、选哪份安装、可声明的数据层上限 | 不代表可以访问整个磁盘 |
| `dataScopes` | 私有数据在哪些层存放 | 不限制全部业务文件只能放在数据目录 |
| 项目权限与隔离 | 收窄扩展受控操作的工作目录，挂载自有数据，决定是否需审批 | 批准不能扩大业务目录硬边界；扩展清单不自设目录权限 |

私有数据直接放在 `.pi/data/` 下：

```text
<project>/.pi/data/app.<id>/       <project>/.pi/data/plugin.<id>/
userdata/.pi/data/app.<id>/        userdata/.pi/data/plugin.<id>/
resources/.pi/data/app.<id>/       resources/.pi/data/plugin.<id>/
```

项目安装最多声明 `project`；全局安装可声明 `project/global`；系统安装可声明 `project/global/system`。系统数据只读。默认声明为 `["project"]`。全局记忆插件可同时存放项目记忆和全局记忆；项目记忆插件没有全局私有数据层。

宿主统一分配数据路径，App 和插件不区分：原生模块读取 `pinory.data`；独立进程通过 `PINORY_DATA_DIRS` 接收同一结构的 JSON，Node 可用共享 helper 读取。包不必自己拼接规则路径。默认写入优先项目、其次全局；系统层不成为写入默认值。合法声明的自有数据在项目限制和隔离下仍可用，隔离执行时显式挂载；准备或挂载失败就报错，不跨层改写，详见 [数据作用域](plugin-data-scopes.zh-CN.md)。

App、插件和 Skill 的一般工作目录由宿主权限设置决定。受控的一般工作目录最终边界是：

```text
项目访问范围
  ∩ 父调用的约束
  ∩ 实际隔离环境的目录根
```

扩展自有数据由宿主按身份和 `dataScopes` 分配，读写无需逐次审批；命令、网络和秘密使用独立授权。同项目的业务文件按项目文件权限开放；其余 `.pi` 内容需要“修改项目配置”授权，其他扩展的私有数据及宿主控制记录不因此开放。App/插件的“项目文件/跟随项目 Agent”由宿主用户设置，不在清单中自批。共享原件、版本提交及项目内合作见 [共享原件与 Agent 合作](collaboration.zh-CN.md)。

聊天输入框的文件引用与文件 App 当前浏览目录只是操作目标，不增加权限。用户设置项目访问范围和操作确认。细节见 [数据作用域](plugin-data-scopes.zh-CN.md) 和 [安全与隔离](security.zh-CN.md)。

## 一条加载与执行流程

```mermaid
flowchart TD
  A[扫描系统、全局、项目安装] --> B[按 kind 和 ID 选择一份安装]
  B --> C[验证清单、入口路径、数据层上限]
  C --> D[读取启用状态与有效配置]
  D --> E[通过 Pi 加载工具、命令、hooks 和 Skill]
  D --> F[注册 MCP、项目服务与声明的业务 API]
  D --> G[App 打开视图并建立绑定项目的连接]
  E --> H[Pi 事件与工具调度策略]
  F --> I[验证启用状态并绑定真实身份、项目和父调用]
  G --> I
  H --> J[匹配运行环境并执行扩展自己的业务实现]
  I --> J
  J --> M[调用受控宿主能力时授权实际操作]
  D --> K[停用、更新或卸载]
  K --> L[关闭连接、停止服务、撤销运行资源并刷新注册]
```

项目级和全局第三方 Pi runtimeEntries 在本机模式由项目进程内的扩展 Worker 执行，在严格隔离模式由项目容器内该扩展的授权 Runner 进程执行。可信代理向原生 Pi 注册可序列化工具、命令及限定事件；执行、更新和取消通过 RPC，排序和结果聚合继续由 Pi 管理。扩展代码不导入 Core。当前 JSON 子集、权限及上下文限制见[Pi 运行合同](pi-runtime.zh-CN.md#新版入口取舍)：不支持的 API 明确报错，不回退 Core 执行，不宣称完整 ExtensionAPI。两种模式使用同一项目相对路径合同，详见[项目路径](project-paths.zh-CN.md)。

App、插件和 Skill 的项目相对路径写法一致：扩展进程以当前项目根作为工作目录，因此直接使用 `data/result.csv` 等相对路径。本机模式的当前目录是宿主项目目录，严格 Docker 隔离模式是 `/workspace`；同一包无需识别运行模式或拼接 `PINORY_PROJECT_DIR`。该变量只供确实需要当前环境绝对路径的代码使用。带前导 `/` 的路径仍是系统绝对路径，不是项目根标记。调用 Host 文件接口时，应使用项目相对路径或宿主分配的 `pinory-data://`、`pinory-share://` 稳定引用，并由 Host 按扩展身份授权；不要把一端的宿主绝对路径传给另一端。

Agent、App、插件、Skill 和宿主文件接口对项目文件采用同一含义：`reports/result.csv` 与 `./reports/result.csv` 都相对于当前项目根，指向同一文件；`./` 不代表不同授权或兼容模式。宿主生成的引用、设置页位置和持久参数统一输出 `reports/result.csv`，项目根为 `.`，不保存 `/workspace` 或宿主项目绝对路径。内部资源身份同时绑定当前项目 ID，不允许调用参数借路径切换到其它项目。

扩展 Worker、配置面板 RPC、默认业务进程和受管 Skill 脚本以项目根启动。依赖准备可以生成目标平台的包副本，但模块从准备好的绝对入口加载，不能把业务 `cwd` 改成该副本目录。显式子进程 `cwd` 只对该次启动生效；下一次工具调用仍从项目根开始。包资产通过 `context.packageDir`／独立业务进程的 `PINORY_PACKAGE_DIR`，私有数据通过 `pinory.data`／`PINORY_DATA_DIRS` 获取，不从默认工作目录猜测。

共享引用可通过既有文件服务操作原件：Agent 使用 `workspace_read`、`workspace_commit`、`workspace_create_folder`，扩展使用 `pinory.files.request()`。需要原生目录的绑定执行调用 `pinory.files.path({direction:'native',paths:[reference]})`，获得当前进程可用的已授权路径后直接使用标准文件 API；保存前转换回稳定引用。隔离 HTTP 没有原生执行视图时明确返回不支持。普通项目文件继续直接使用系统文件 API，不逐文件调用 Core。路径解析、跨模式绑定与文件授权是独立步骤，不能因换算成功而获得新权限。具体边界见[文件来源](file-sources.zh-CN.md)。

两种资源都使用顶层 `runtimeEntries`、`projectServices`、`serverApis`；App 额外声明 `apps`。不支持另一套嵌套 `runtime` 字段。工具随已启用扩展自动进入可用能力，不另设工具预设。

`lifecycle: "project"` 配合 `projectServices` 声明由宿主管理的后台工作。宿主为已登记项目中有效启用且允许后台运行的扩展安排登记或监听，与界面打开、会话加载和 MCP 连接独立。全局设置提供默认值，项目可以覆盖；定时执行器可复用兼容的实际包，每次执行仍使用各自项目身份，不自动共享业务数据。完整声明和清理规则见[后台工作](extension-background.zh-CN.md)。

`serverApis` 的 Node 模块入口与通用进程入口是同一架构的执行适配器，共用身份、权限、宿主能力和生命周期调度。新增通用能力不得按语言另建实现；两种接入方式的更新与测试要求见[一套能力，两种执行方式](extension-backends.zh-CN.md#一套能力两种执行方式)。HTTP v1 的已发布方法范围以该页为准，不假定覆盖所有 Node 本地辅助接口。

插件的 `configPanel`、静态辅助 `uiPanels` 和通道声明也适用于 App，按资源类型与包 ID 隔开。MCP 的启动与后续工具调用都保留扩展身份、父调用链和连接授权约束，停用后不能继续通过旧 Host API 发起调用。

业务 API 可用 JSON 或 HTTP。App 的标准 MCP 工具、资源及 HTTP URL 都绑定连接的包和项目，界面不能通过参数切到另一 App 或项目。浏览器连接后端的 URL、WebSocket 和流传输必须遵守[托管页面的地址与传输规则](extension-backends.zh-CN.md#托管页面的地址与传输规则)。每次请求检查连接、启用状态、声明的入口并传播调用上下文，不再次申请 `app.load/plugin.load`。HTTP 是通用传输，下载、媒体与预览逻辑由扩展实现。包内 MCP handler 使用标准 Web Request/Response，不增加文件或任务专用 API。

App 自身数据读写使用业务 HTTP API，MCP 用于 Agent 协作。静态视图打开、页面就绪和 HTTP 操作不建立后台 MCP 连接；实际协作或显式 MCP 调用时才连接，并复用同包多视图正在建立或已建立的连接。视图使用的 MCP 连接连续空闲 5 分钟回收，实际调用时恢复；连接失败不使 UI 失效，不在后台重试。动态资源入口因需要 MCP 返回 HTML，仍需连接才能加载页面。业务、后台服务和 Agent 工具写入后可调用绑定自身身份的 `pinory.extensions.notifyDataChanged()`，由页面事件连接通知同项目、同 App 的视图，不依赖 MCP 订阅或保活。具体接口及执行中的调用保护见 [App 开发与接入](apps.zh-CN.md#界面自身的数据操作)。

本机完整访问（`host-unrestricted`）下，JSON、HTTP、包内 MCP handler 与项目服务共用可销毁的本地 Worker 模块图；这个 Worker 只负责模块生命周期，不是安全沙箱。`isolated-strict` 下，JSON、HTTP 和包内 MCP handler 都先完成运行授权，再由受管 Runner 启动 Worker；宿主在 Runner 成功建立并完成数据挂载前不会导入包代码。Runner 不可用、挂载失败或进程退出时直接失败，不回退到宿主进程。外部 stdio MCP 和项目服务沿用同一个受管执行流程。设置面板 RPC 也使用受管进程，启动检查 `process.exec`，不把设置请求当作重新加载扩展。安装包内随 Pinory 发布的系统入口是宿主信任代码；项目层和全局层入口在严格模式下不会进入 Core 的原生加载器。

Worker 只加载当前执行入口需要的能力，并在其生命周期内复用模块。纯项目服务不要求 HTTP 端口；首次 HTTP、JSON 或包内 MCP 请求才建立内部监听。模块共享仅限同项目、同安装包和相同执行约束，不跨权限边界合并。扩展顶层应保持轻量，可选重依赖在业务函数内加载；启动、取消、停止和重载仍使用原合同，无需新增清单字段。第三方 runtimeEntries 的工具声明进入 Pi 会话，工厂和回调留在项目 Worker 或 Runner；外部 stdio MCP 使用独立命令。详见[开发、重载与诊断](apps.zh-CN.md#开发重载与诊断)。

共享 Host SDK 的 `ai.generate` 提供独立模型推理，`agent.start/read/cancel` 提供完整项目 Agent 工作。异步业务用 `agent.capture/release` 保存和释放原会话的回报地址，`agent.start({originId, text})` 提交固定来源的结果。两者都提供给 App 和插件；复用实际扩展身份、模型配置和已有执行策略。UI 通过标准 MCP Apps 消息提交工作、更新上下文或调用工具；[会话归属与回报合同](apps.zh-CN.md#pinory-宿主补充约定) 说明立即发送和异步回报的区别。Core 只处理通用路由与运行，业务流程由包实现。

`host.extensions.discoverResources({ cwd, agentDir, kind?, includeDisabled? })` 可通过 `kind: "app"` 或 `"plugin"` 只查询需要的资源类型；省略时查询两者。查询每次读取当前安装、清单和启用设置；这个筛选不授予权限，也不改变配置和数据边界。

## 等待用户与私密输入

App 和插件共用 `host.interaction.request()`。它只负责收集输入和等待响应，不定义保险库、登录或其他业务。原生工具、包内 handler 和受管 Worker 均通过已注入的 Host API 调用；独立安装包不得为此导入宿主源码。

```ts
const values = await host.interaction.request({
  title: "输入本次操作的密码",
  message: "仅用于本次操作，不保存。",
  fields: [{ id: "password", label: "密码", type: "password", required: true }],
  timeoutMs: null,
  signal
});
try {
  await performLocalAction(values.password);
} finally {
  values.password = "";
}
```

`fields` 支持 1–16 个字段，`type` 为 `text` 或 `password`，默认 `text`；`required` 默认 `true`，`maxLength` 默认 4096，最大 131072。字段 ID 在同一请求内唯一。输入通过已认证、禁止缓存的提交接口只交给发起请求的扩展；待处理列表只包含表单说明，不含答案。扩展负责使用和清除结果，不得把秘密写进工具结果、日志、聊天、模型提示或持久数据。

调用必须 `await`：响应前当前工具保持 pending，不向 Agent 提交虚假的完成结果，也不自动运行依赖它的后续操作。`timeoutMs` 省略为 **30 秒**，正整数为指定毫秒数，`null` 为等待到响应或取消。这个参数控制人工响应期限；人工等待不消耗宿主管理的工具、MCP 和 Codemode 执行预算。扩展自己设置的内部计时器需遵循相同原则，不能让外层仍在等人、内部已经超时。等待只影响对应调用和会话，其他会话继续工作。

请求继承当前项目、扩展、会话和取消信号；显式 `sessionId` 不能切换到另一会话。停止会话、取消调用、停用或卸载扩展会取消请求；拒绝、取消或到期以错误结束当前调用。不限时不代表忽略这些取消事件，也不跨宿主重启恢复。权限审批和 Provider 解锁复用同一等待机制；解锁的具体实现仍属于 Provider，见 [凭据协议](secrets.zh-CN.md)。

## 停用与重载

关闭标签结束该 UI 连接；最后一个页面关闭后，没有活动请求、未读完的响应或后台工作时，会回收对应的业务进程和 Worker。项目后台服务随启用与配置生命周期运行，不随页面关闭而误停。停用或卸载回收连接、服务、模块缓存和工具注册。卸载代码默认保留业务数据；删除业务数据是另一项明确操作。无页面持有的空闲模块也有时间和数量上限，详见 [生命周期与资源所有权](extension-backends.zh-CN.md#生命周期与资源所有权)。

手动刷新界面只替换当前视图连接；整包重载停止该包业务服务与 MCP、销毁模块依赖图并失效工具缓存，下一次真实调用按需启动。只恢复该包显式开启的项目后台服务，不为刷新元数据跨项目启动 MCP。有未保存草稿、活动请求或 Agent 工作时拒绝整包重载。包修订未变化时保留其它设备的页面及资源地址，包内容变化、停用或卸载才使相关旧页面失效。不自动重放业务写入。详细操作与诊断见[开发、重载与诊断](apps.zh-CN.md#开发重载与诊断)。

服务的 stop 回调完成表示该服务拥有的活动工作已结束：先停止接收新工作，取消并等待任务、子进程和连接，再返回。宿主协调生命周期，不替扩展处理业务。缓存清理只针对扩展拥有的数据，不能删除共享临时目录或其他所有者的文件。数据规则见 [数据作用域](plugin-data-scopes.zh-CN.md)；源码到独立安装成品的构建流程见 [App 开发与接入](apps.zh-CN.md#服务与发布)。

## 开发入口

- [跨语言后端与 Host API v1](extension-backends.zh-CN.md)：开放语言的业务进程、标准 HTTP、通用 MCP 适配器与版本化宿主接口。
- [运行环境与工具链](runtime-environments.zh-CN.md)：共享解释器/编译器、私有依赖与其它语言的环境分发。
- [App 开发与接入](apps.zh-CN.md)：清单、MCP Apps、配置面板与业务 API 示例。
- [插件管理](plugin-management.zh-CN.md)：安装、配置与生命周期。
- [Pi 运行时](pi-runtime.zh-CN.md)：原生工具和事件接入。
- `resources/extension-runtime/pinory-host.ts`：共用 Node SDK。
- `resources/extension-runtime/app-client.ts`：官方 MCP Apps 浏览器 SDK 的薄封装。
- `resources/extension-runtime/app-server.ts`：官方 MCP Server 的可选包内 helper。
- [可安装笔记示例](examples/notes-app/README.zh-CN.md)：独立 App 的完整源码。

新增扩展先遵循这些规则。规则不足时修改通用契约和验证，不在 Core 添加包 ID、业务类型或内置 App 专属分支。

## 发现、授权和局部刷新

宿主可以缓存扩展清单的解析结果，但不能缓存授权结论。索引核对安装根、清单、声明入口与页面资产、项目和全局设置的文件修订；停用、损坏的高层安装和外部文件修改在下一次访问时生效。高层安装无效时不得回退执行同名低层扩展。

扩展自定义面板写入项目数据后，刷新请求携带扩展路径，只刷新本项目的工具与会话准备状态。项目设置变更只停止该项目的 MCP 和业务实例，公共后台实例通过该项目的服务引用释放。全局安装或公共源码变更才按实际影响范围重载其它项目。

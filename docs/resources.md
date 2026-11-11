# 资源

Pinory 资源包括 skill、prompt template、theme、内置插件声明等。

## 资源层级

```text
resources                  内置默认
userdata\.pi         用户全局
<cwd>\.pi                  当前项目
```

优先级：

```text
项目 > 用户全局 > resources
```

`resources` 只提供默认值，不写用户数据。

设置页的全局编辑权限取决于当前项目的执行模式：本机完整访问可编辑全局设置，项目隔离只可修改项目设置。Agent 规则页始终可选择“当前项目”或“全局”；隔离模式下全局规则只读，可查看和复制，不能编辑或保存到全局。全局规则仍参与正常继承，主题选择也遵循全局不可写的边界。

默认情况下，扩展和隔离运行中的代码不能修改随 Pinory 发布的资源。执行模式为“本机完整访问”时，项目 Agent 可直接修改本机文件，包括 `resources`；文件写入和命令仍遵循审批设置。App、插件和 Agent 共用项目执行边界；本机完整访问模式沿用系统账号的文件权限。

## 扩展数据作用域

App、插件和 Skill 共用扩展规则；App 额外提供 UI 和交互。扩展代码、安装级运行组件、全局用户资产和项目数据是不同内容，不能共享一个 `dataRoot`：

```text
resources/extensions/<extension-id>     系统插件代码，扩展只读
resources/apps/<package-id>             系统应用代码，扩展只读
userdata/.pi/apps/<package-id>           全局安装应用
<cwd>/.pi/apps/<package-id>              项目安装应用
runtime/<component>                     当前安装共享、可重新下载的运行组件
userdata/.pi/data/app.<package-id>     用户全局 App 数据
userdata/.pi/data/plugin.<plugin-id>   用户全局插件数据
userdata/.pi/data/skill.<skill-id>     用户全局 Skill 数据
<cwd>/.pi/data/app.<package-id>          当前项目 App 数据
<cwd>/.pi/data/plugin.<plugin-id>        当前项目插件数据
<cwd>/.pi/data/skill.<skill-id>          当前项目 Skill 数据
resources/.pi/data/<kind>.<id>          系统扩展数据，扩展只读（kind 为 app、plugin 或 skill）
```

项目扩展只拥有项目数据；全局扩展可声明项目和全局数据；系统扩展可声明项目、全局和系统数据。
未声明 `dataScopes` 时默认只有项目层，全局安装不会自动共享全局数据。清单声明受安装范围封顶；合法自有数据在项目限制和隔离下仍可用，隔离执行显式挂载，失败则报错。默认写入目录先在声明中选择项目层，其次全局层；写入失败不跨层回退。扩展写入系统层仍被禁止；本机完整访问的项目 Agent 可按项目审批设置直接修改宿主文件。详见 [扩展数据规则](plugin-data-scopes.md)。

`pinory-browser` 的 fingerprint-chromium 安装在
`${PINORY_RUNTIME_DIR}/browsers/fingerprint-chromium/<版本>/<系统>-<架构>`（未设置时为安装目录的 `runtime` 下），整个 Pinory 安装只下载一次。当前正式支持 Windows x64 和 Linux x64；账号和 Profile 默认写入当前项目；
未指定作用域的账号读取按项目、全局顺序查找，并保留命中层；显式 `accountScope` 只查指定层。
新建账号默认写项目层，只有明确选择全局才新建全局账号；同名账号不合并、不覆盖，写入失败不跨层回退。

所有平台的普通 `chrome` 模式均按以下顺序选择：账号明确指定的 `browserPath` → `${PINORY_RUNTIME_DIR}/browsers/chromium` 中已有的 Chromium → 系统已经安装的 Chrome/Chromium。三者都不存在时，首次确认 `browser_launch` 会自动下载 Playwright 提供的 Chromium 到该 runtime 目录，后续启动优先复用。明确指定的路径无效时报错，不静默回退；明确指定 CDP URL 时使用 `browser_connect(cdpUrl)` 直接连接已有浏览器。下载组件属于安装级运行时，不写入项目或插件数据目录；Docker 或隔离运行时由 Core 注入独立的 `PINORY_RUNTIME_DIR`，因此浏览器会下载到该运行时的 `browsers` 目录。

Workflow、运行记录、任务、截图、下载、控制状态和运行锁都属于当前项目。App 和插件的原生模块共用 `pinory.data`；独立进程用 `PINORY_DATA_DIRS` 传递这份对象的 JSON 序列化，Node 进程也可使用同一个 SDK helper。浏览器运行组件另外通过 `PINORY_RUNTIME_DIR` 定位。不可用的数据层不提供路径，扩展不得根据代码安装位置重新计算可写目录。

## Skills

内置：

```text
resources\skills
```

用户全局：

```text
userdata\.pi\skills
```

项目：

```text
<cwd>\.pi\skills
```

Pinory 不扫描 `<cwd>\skills`。外部项目如果带有这种 Skill 目录，应在导入时迁移到 `<cwd>\.pi\skills`。

导入 Skill 时会复制完整 Skill 目录，而不是只复制 `SKILL.md`。这样 `scripts`、`references`、`assets` 等相对路径资源可以继续使用。

单个 skill 推荐结构：

```text
skills\<skill-name>\
  SKILL.md
  scripts\
  references\
  assets\
```

`SKILL.md` 推荐包含 frontmatter：

```markdown
---
name: my-skill
description: 说明这个 skill 解决什么问题，什么时候使用。
---
```

系统插件自带 Skill 也遵循渐进加载：`SKILL.md` 只保留触发条件、最短可靠流程、关键边界和参考文档路由；详细 API、平台差异、操作手册和扩展案例放入同级 `references`，由 Agent 在具体任务需要时读取。Pinory 的回归测试只检查 manifest 实际声明的系统 Skill，不扫描插件 vendor 里的依赖文档。

## Prompt Templates

内置：

```text
resources\prompts
```

用户全局：

```text
userdata\.pi\prompts
```

项目：

```text
<cwd>\.pi\prompts
```

Prompt template 文件名就是命令名，例如：

```text
review.md -> /review
```

常见参数：

```text
$1
$2
$@
$ARGUMENTS
```

## Themes

内置主题以每主题一个目录保存，目录中使用 `theme.json`：

```text
resources\themes\<theme-id>\theme.json
```

用户全局：

```text
userdata\.pi\themes
```

项目：

```text
<cwd>\.pi\themes
```

用户全局主题和项目主题也使用相同目录结构：

```text
userdata\.pi\themes\<theme-id>\theme.json
<cwd>\.pi\themes\<theme-id>\theme.json
```

每份 `theme.json` 是一套完整皮肤，包含 `schemaVersion: 1`、目录同名的 `id`、`name`，以及同时定义 `colors.light` 和 `colors.dark` 的 `colors`。每种模式都必须提供主题合同中的全部颜色字段，包括侧栏表面、文字、悬停和选中颜色。主题选择和界面模式是两个独立设置：选择主题只确定使用哪套皮肤，当前日间/夜间模式再决定使用该皮肤里的哪组颜色；切换主题不会改变模式。

主题以 `id` 合并显示：项目目录中的同 ID 主题覆盖全局，全局覆盖内置；不同 ID 的主题同时列出。主题设置展示一份合并列表，并在每个主题项标明“系统内置”“全局”或“项目”来源；全局范围不能选择仅存在于当前项目的主题。当前项目显式选中的主题优先于全局选择；项目选择“跟随全局”时继承全局选中的 ID，主题文件仍按项目、全局、内置的优先级解析；全局也未选择时使用 `default`。隔离项目只提供项目主题选择，服务端同时拒绝修改全局选择。主题列表和范围选择位于宿主“设置 > 外观”。

每种模式的颜色字段如下，值均为六位十六进制颜色（如 `#3568c6`）：

| 用途 | 必需字段 |
| --- | --- |
| 文字、表面与边界 | `text`、`textMuted`、`surface`、`surfaceSoft`、`canvas`、`hover`、`border` |
| 强调色 | `accent`、`accentStrong`、`accentSoft`、`accentText` |
| 危险操作 | `danger`、`dangerSoft`、`dangerHover` |
| 侧栏 | `sidebarSurface`、`sidebarText`、`sidebarTextMuted`、`sidebarHover`、`sidebarActive`、`sidebarActiveText` |

当前只加载各主题目录中的 `theme.json`，不会递归扫描或执行目录内的其他文件。未来的图片、字体或其他设计资源可以在主题目录内扩展，但本版尚不提供这些资源的加载合同，不应提前依赖。

主题不影响会话逻辑。App 不读取主题文件，也不接收整份 Pinory 主题；仅在声明可选 `theme` 能力后，Host 才会把当前日间/夜间模式和精简 MCP 标准颜色变量发送给 App，见[App 主题接口](apps.md#可选宿主主题)。主题文件组织方式不进入 App 接口，后续扩展主题资源无需 App 跟随修改目录处理代码。

## 资源启用声明

系统插件放在：

```text
resources\extensions
```

目录存在只代表插件可用，不代表自动加载。系统插件、全局插件、项目插件的启用状态统一写在对应作用域 `settings.json` 的：

```text
plugins.entries.<plugin-id>.enabled
```

Pinory 不再通过 `settings.extensions` 或 `resources\settings.json` 的 `extensions` 字段加载插件。所有插件都必须放在系统、全局或项目插件目录，并通过 `plugins.entries.<plugin-id>.enabled` 启用。

## 插件 Manifest

运行时只读取插件根目录的 `plugin.json`。导入来源还可识别 `openclaw.plugin.json`，转换后仍按 Pinory 清单加载，不能直接加载上游运行时。

当前内置且声明 Skill 的系统插件包括：

```text
pinory-browser  浏览器控制与 Workflow；MCP worker 首次调用时才启动
```

Pinory 读取其中的：

```text
id
name
description
version
skills
configSchema
uiHints
```

`skills` 是相对插件根目录的 Skill 目录。只有插件启用后，这些 Skill 才会进入会话运行环境。进入环境后，`disable-model-invocation: true` 的 Skill 仍只接受本轮显式选择；其他 Skill 默认对模型可见。deferred MCP 工具由模型按需搜索激活，用户无需为了加载工具重复选择已启用插件的 Skill。详见 [`capability-loading.md`](capability-loading.md)。

`configSchema` 和 `uiHints` 用来生成插件配置表单。配置值不写进 manifest，而是写进对应作用域的 `settings.json`。

资源和 Skills 目录查询只读取发现结果及 Pi Skill 元数据，不刷新 MCP 工具缓存、不写运行计划，也不执行插件入口或宿主扩展工厂。显式启停、刷新工具和真正建会话仍使用原有运行准备路径。现有 `get_tools` 为列举动态注册工具仍可能恢复 AgentSession，不能把它视为纯静态目录查询。

## 本地导入

资源管理入口支持本地导入：

在“扩展”的应用或插件分类中选择对应的导入入口。Skill 的“添加 Skill”提供“在线搜索”和“本地导入”两种方式。选择安装到“当前项目”或“全局”，填写运行 Pinory 的设备上已解压的目录或受支持的文件路径，点击“检查并预览”，核对后确认导入。手机远程访问时，填写的仍是服务器上的路径。

```text
App -> userdata\.pi\apps 或 <cwd>\.pi\apps
插件 -> userdata\.pi\extensions 或 <cwd>\.pi\extensions
Skill -> userdata\.pi\skills 或 <cwd>\.pi\skills
```

OpenClaw 来源只作为导入来源。导入后必须落到 Pinory 目录规则，不作为运行时额外扫描路径。

Agent 可直接获取和准备安装包，再使用通用导入流程；安装不依赖专用插件。导入接口、启用及运行中覆盖的规则见 [Agent 安装资源](plugin-management.md#agent-安装资源)。

导入、启停或修改资源，以及修改模型和运行配置时，需要让已有 Agent 会话重新加载运行时。空闲会话可以立即销毁并按需重建；正在生成、执行工具或总结的会话只能标记为待刷新，不能中断当前轮次。忙碌会话在本轮完成后继续保留稳定结果，并在下一次 Agent 命令前重建，新资源从该命令开始生效。

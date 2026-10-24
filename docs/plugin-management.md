# 插件管理

插件和 App 是并列的扩展身份。目录、清单和设置命名空间不同，但共享授权、数据作用域、配置面板、Skill、工具、server API、项目服务、后台服务、频道和生命周期合同。

插件：`plugin.json`，设置位于 `plugins.entries.<id>`。App：`app.json`，设置位于 `apps.entries.<id>`。目录决定身份，不能互相声明或互相加载。

任务功能作为 `pinory-tasks` App 提供。App 与插件并列发现、配置和授权，后台服务与 server API 通过通用扩展运行时接入，监督器、权限系统和 server 不包含任务专用判断。

## 安装和启用

| 层级 | 插件目录 | 配置 |
| --- | --- | --- |
| 系统 | `resources/extensions/<id>/` | 清单默认值 |
| 全局 | `userdata/.pi/extensions/<id>/` | `userdata/.pi/settings.json` |
| 项目 | `<project>/.pi/extensions/<id>/` | `<project>/.pi/settings.json` |

项目资源优先于全局资源，全局资源优先于系统资源。目录存在只代表可发现；在“扩展”的“插件”分类启用后才参与运行环境。所有安装范围都可读取同 ID 的全局配置默认值，由项目明确设置覆盖。不会把项目目录当作系统资源目录。

```json
{
  "plugins": {
    "entries": {
      "my-plugin": {"enabled": true, "config": {"limit": 10}}
    }
  }
}
```

配置按清单默认值、全局配置、项目配置合并。保存启用和配置后重载对应扩展资源；忙碌中的会话在安全的命令边界应用变更，参见 [能力加载](capability-loading.md)。

详情的“启用”控制当前项目能否使用；声明了项目服务的扩展另有“后台运行”。项目/全局 tab 决定编辑当前项目值还是全局默认值，项目明确设置始终优先。后台开关不等于 MCP 保活，只改后台开关不重载聊天和前台页面，详见 [后台工作](extension-background.md)。

## 卸载

在“扩展”中选择全局或项目安装的插件、应用、独立 Skill，点击详情顶部的“卸载”。系统内置扩展只支持启停；包内附带的 Skill 随所属插件或应用卸载，不能单独卸载。

默认保留数据。选择“删除选中的数据目录”后，可逐项勾选 `.pi/data/<kind>.<id>/`：项目安装仅列出当前项目的数据；全局安装列出全局数据和所有已登记项目中存在的数据目录，不扫描未登记的项目。应用按包卸载，包中的多个界面一起移除。

同种类、同 ID 的不同安装可能共享数据目录，界面会提示并默认不勾选这些共享目录。删除不会影响其他扩展的数据、系统只读数据或规则目录外的业务文件。设置与授权记录保留；重新安装可继续使用。

所有扩展使用统一卸载事务：先停止相关运行资源，再暂存安装包和选中数据，刷新运行环境后删除暂存内容；刷新失败则一起恢复安装包与数据。清理失败会显示仍保留的备份路径，不会声称数据已完全删除。具体数据边界见 [数据作用域](plugin-data-scopes.md)。

## 清单与设置表单

插件声明位于包根目录 `plugin.json`；OpenClaw 插件的声明、商店和迁移规则见 [plugin-stores.md](plugin-stores.md)。Pinory 使用的最小配置声明示例：

```json
{
  "id": "my-plugin",
  "name": "示例插件",
  "version": "1.0.0",
  "dataScopes": ["project"],
  "configSchema": {
    "type": "object",
    "properties": {"limit": {"type": "integer", "minimum": 1, "default": 10}},
    "additionalProperties": false
  },
  "uiHints": {"limit": {"label": "记录数量"}}
}
```

`configSchema` 与 `uiHints` 生成宿主通用表单。复杂设置可声明 `configPanel` 的 HTML 入口和可选 Node RPC 入口。App 与插件使用同一个表单和面板执行器，保留各自身份及路由。完整共享字段和面板输入输出规则见 [App 配置接入](apps.md#配置接入)。

这些字段用于宿主的接入和运行配置。插件自己维护的业务设置和数据由包校验、读写，放在声明的私有数据层；不能通过业务保存顺带改写宿主配置。App 沿用同一边界，主工作区 UI 不改变配置与业务数据的归属。

## Skill、工具与运行时

`skills` 使用包内相对 Skill 目录。启用后参与统一资源发现；Skill 的详细 API 和示例应放在同目录 `references/`，入口保持简短。工具由已加载扩展和 MCP 自动提供，用户无需额外配置工具预设。MCP 的声明、缓存和连接方式见 [mcp.md](mcp.md)。Agent 工具、命令和事件注册使用 [pi-runtime.md](pi-runtime.md) 的运行时合同。

插件与 App 共用 [多语言运行环境](runtime-environments.md)：解释器优先选择安装级便携环境，缺少时选择系统或校验下载；锁文件依赖准备到该扩展自己的 `.pi/data/plugin.<id>/dependencies`，不借用其他插件的 venv 或宿主 `node_modules`。内置新版浏览器与记忆服务的协议适配也属于各自包。插件可继续连接旧 MCP，新增服务优先真实支持新版，不能修改旧握手日期冒充新版。

宿主业务 API 使用顶层 `serverApis`，后台项目服务使用顶层 `projectServices`，Pi 原生入口使用 `runtimeEntries`。两类扩展共用处理器签名和服务生命周期，参见 [后端 API 与项目服务](apps.md#后端-api-与项目服务)。Server API 的 `context.extensionKind` 区分 `"plugin"` 和 `"app"`，`context.extensionId` 表示包 ID。

项目后台服务需要同时声明 `lifecycle: "project"` 和 `projectServices`。宿主后端启动后，为已登记项目中有效启用且允许后台运行的插件安排登记或监听，不要求先打开项目、插件面板或建立 MCP 连接。所有安装层都继承全局默认设置，项目可以覆盖；项目包不能借此写入上层配置。定时工作等待时只保留登记，到期绑定原项目身份执行；持续监听按项目保留接收器。数据层另按 `dataScopes` 决定。单纯启用一个未声明项目服务的插件，不会使它获得常驻后台调度。

后台计时、记忆整理等工作不依赖 MCP 保活。关闭面板、切换聊天或 MCP 空闲断开不停止项目服务；后台调用 `pinory.agent.start` 也无需先连接 MCP。停用、卸载、项目移除、整包重载或宿主退出时，才由统一生命周期协调停止服务和资源回收。具体声明、启动和停止责任见上面的共享章节。

包内 JSON/HTTP/MCP 处理器及项目服务使用通用扩展 Worker，按实际入口加载宿主能力；纯后台服务不会预先监听业务 HTTP 端口。相同项目、包和执行约束下的入口共享模块缓存，不同项目或约束分别运行。插件入口的顶层避免扫描、索引和加载尚未使用的大型 SDK，把这些工作放进可取消、可清理的业务函数；服务 `stop` 必须等待自身工作结束。`runtimeEntries` 仍交给 Pi，外部 stdio MCP 仍启动声明的命令；不要为复用 Worker 改变这两类入口。具体缓存、重载及发布约定见 [开发、重载与诊断](apps.md#开发重载与诊断)。

Node 宿主 SDK 的源码位于 `resources/extension-runtime/pinory-host.ts`，该路径不是扩展安装后的导入入口。使用宿主能力时，处理器和项目服务优先使用注入的 `pinory`；其他运行入口可将 helper 纳入本包构建后使用 `getPinoryHostApi(pluginId, cwd)`。同一个发布包可安装到不同作用域，不能通过相对路径跨出安装包寻找宿主源码。插件业务可以直接使用普通 Node 能力，不必将内部文件操作改成宿主 API。需要 Pinory 托管执行、授权或生命周期的进程、命令和 MCP 使用对应 SDK；这些入口按实际能力检查权限。JSON/HTTP 业务请求不重复申请插件加载权限。扩展停止时释放自己创建的计时器、连接和进程，项目移除、扩展停用、重载及 Pinory 退出由宿主协调生命周期。

## 权限和数据

安装层级决定可声明的数据上限；一般业务文件访问统一由宿主项目权限和隔离环境决定。插件不能因已启用就绕过文件、执行、网络或凭据授权。宿主 Node 处理器是受信任代码；任意直接系统调用不会自动被操作系统隔离。

私有数据由宿主分配到 `.pi/data/plugin.<id>/`，不声明 `dataScopes` 时所有安装层都默认使用项目数据。全局插件可显式声明全局和项目数据；项目插件只能拥有项目数据；系统资源数据只读。原生入口使用 `pinory.data`，受管 MCP 使用注入的目录变量；合法自有数据在项目限制与隔离下仍可用，准备或挂载失败则报错，不跨层改写。自有数据文件读写无需逐次审批，命令、网络和秘密使用继续统一授权。使用方式和删除规则见 [plugin-data-scopes.md](plugin-data-scopes.md)，宿主权限与隔离见 [security.md](security.md)，凭据见 [secrets.md](secrets.md)。

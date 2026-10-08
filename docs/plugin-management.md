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

项目资源优先于全局资源，全局资源优先于系统资源。目录存在只代表可发现；在“扩展”的“插件”分类启用后才参与运行环境。项目插件只使用项目配置；其他安装范围可以使用全局默认与项目覆盖。不会把项目目录当作系统资源目录。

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

## 清单与设置表单

插件声明位于包根目录 `plugin.json`；OpenClaw 插件的声明、商店和迁移规则见 [plugin-stores.md](plugin-stores.md)。Pinory 使用的最小配置声明示例：

```json
{
  "id": "my-plugin",
  "name": "示例插件",
  "version": "1.0.0",
  "directoryAccess": "data",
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

宿主业务 API 使用顶层 `serverApis`，后台项目服务使用顶层 `projectServices`，Pi 原生入口使用 `runtimeEntries`。两类扩展共用处理器签名和服务生命周期，参见 [后端 API 与项目服务](apps.md#后端-api-与项目服务)。Server API 的 `context.extensionKind` 区分 `"plugin"` 和 `"app"`，`context.extensionId` 表示包 ID。

Node 宿主 SDK 位于 `resources/plugin-runtime/pinory-host.ts`。使用宿主能力时，处理器和项目服务优先使用注入的 `pinory`；其他运行入口可用 `getPinoryHostApi(pluginId, cwd)`。插件业务可以直接使用普通 Node 能力，不必将内部文件操作改成宿主 API。需要 Pinory 托管执行、授权或生命周期的进程、命令和 MCP 使用对应 SDK；这些入口按实际能力检查权限。JSON/HTTP 业务请求不重复申请插件加载权限。扩展停止时释放自己创建的计时器、连接和进程，项目移除、扩展停用、重载及 Pinory 退出由宿主协调生命周期。

## 权限和数据

安装层级决定可声明的数据上限，`directoryAccess` 默认 `unrestricted`，项目权限和隔离环境继续收窄。插件不能因已启用就绕过文件、执行、网络或凭据授权。宿主 Node 处理器是受信任代码；任意直接系统调用不会自动被操作系统隔离。

私有数据直接放在 `.pi/data/plugin.<id>/`。全局插件可以同时拥有全局和项目数据；项目插件只能拥有项目数据；系统资源数据只读。具体路径 helper 和删除规则见 [plugin-data-scopes.md](plugin-data-scopes.md)，目录权限见 [directory-access.md](directory-access.md)，凭据见 [secrets.md](secrets.md)。

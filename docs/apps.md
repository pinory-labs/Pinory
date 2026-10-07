# Applications

App 是带 UI 的扩展。App、插件和 Skill 遵循同一套作用域、设置、授权、数据和生命周期规则；目录和身份分开，能力合同统一。

## 目录与身份

- 系统 App：`resources/apps`
- 全局 App：`userdata/.pi/apps`
- 项目 App：`<project>/.pi/apps`
- 插件目录仍为 `resources/extensions`、`userdata/.pi/extensions`、`<project>/.pi/extensions`

App 使用 `app.json`，插件使用 `plugin.json`。清单只能声明能力，最终能力由权限策略和隔离环境决定。App 不放进插件目录，插件不声明 App。

## App 清单最小示例

```json
{
  "id": "example-app",
  "name": "Example",
  "directoryAccess": "project",
  "dataScopes": ["project"],
  "apps": [{
    "id": "main",
    "label": "Example",
    "entry": "./ui/index.html",
    "adapterVersion": 1,
    "instanceScope": "project",
    "storageVersion": 1,
    "stateSchema": {"type": "object"},
    "initialState": {}
  }],
  "configSchema": {"type": "object"},
  "skills": ["skills/example"]
}
```

## UI 与设置

UI 使用 `/api/apps/open`、`read`、`save`、`action`、`dirty`。保存必须带 `revision` 与 `requestId`，冲突返回 409。设置使用 `configSchema`/`uiHints`/`configPanel`，写入 `apps.entries.<id>`；插件使用同样的设置实现但写入 `plugins.entries.<id>`。

当前代码已支持 UI App、配置和私有状态。后台服务、server API、工具、频道等能力正在统一到 `ExtensionContext` 合同；在合同落地前，不得把 App manifest 中的能力写成已支持，也不得为单个业务添加特殊路由。

## 数据与目录权限

宿主计算数据根，扩展只拿到授权后的根路径。项目 App 不能声明全局数据；全局 App 可声明项目和全局数据。有效目录是 manifest、安装作用域、项目权限和隔离根的交集。

## 开发流程

1. 选择安装作用域和唯一 ID。
2. 编写 `app.json`、UI、Skill 和配置 schema。
3. 只通过通用扩展 Context 注册 API、工具或服务。
4. 验证权限拒绝、隔离、重载、设置冲突和卸载。
5. 不修改 `AppHost`、core 或 server 为业务增加分支。

# 扩展数据作用域

App、插件和 Skill 共享数据作用域规则。安装位置决定上限，manifest 只能在上限内声明；权限策略和隔离环境继续收窄，不能扩大。

## 根目录

```text
resources/apps/<id>                    系统 App 代码
resources/extensions/<id>              系统插件代码
userdata/.pi/apps/<id>                 全局 App 代码
userdata/.pi/extensions/<id>           全局插件代码
<project>/.pi/apps/<id>                项目 App 代码
<project>/.pi/extensions/<id>          项目插件代码
userdata/.pi/data/app.<id>/            全局 App 数据
userdata/.pi/data/plugin.<id>/         全局插件数据
userdata/.pi/data/skill.<id>/          全局 Skill 数据
<project>/.pi/data/app.<id>/           项目 App 数据
<project>/.pi/data/plugin.<id>/         项目插件数据
<project>/.pi/data/skill.<id>/          项目 Skill 数据
```

## 可声明范围

| 安装作用域 | 可声明数据 |
|---|---|
| project | `project` |
| global | `project`, `global` |
| system | `project`, `global`, `system` |

`system` 是随 Pinory 发布的只读资源层。全局扩展可以同时拥有项目数据和全局数据，适合记忆、账号索引等跨项目能力；项目扩展永远不能获得全局数据。

有效目录是：

```text
manifest.directoryAccess
∩ dataScopes
∩ installation scope
∩ project permission roots
∩ isolated runner roots
```

`isolated-strict` 的交集结果优先级最高。扩展不能通过绝对路径、`directoryRoot`、环境变量或符号链接越界。

## 数据类型

业务数据、运行状态、缓存和密钥必须分别声明。可重建缓存可以清理；记忆、账号、任务记录和用户配置不能按缓存处理。跨作用域读取必须在 API 中显式携带 `scope`，禁止项目不存在时隐式回退到全局。

## 删除和迁移

卸载代码不自动删除全局数据。删除数据必须是单独、明确、可审计的操作。新项目不提供旧目录或旧字段兼容迁移；版本升级使用扩展自己声明的 storage migration。

具体 App/插件不得自行计算根路径，统一通过 `ExtensionContext.data.root(scope)` 获取。
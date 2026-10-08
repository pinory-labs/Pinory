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

合法私有数据层由 `dataScopes` 和安装层上限决定，非法清单会被拒绝。一般工作目录另外计算：

```text
directoryAccess 解析得到的目录根
∩ project permission roots
∩ inherited caller roots
∩ isolated runner roots
```

`directoryAccess: "data"` 使用合法私有数据根；`project` 使用项目根；`unrestricted` 不额外限制业务目录。严格隔离继续收窄实际挂载范围，全局数据声明不能扩大隔离。受控调用拒绝路径绕过，同进程任意 Node 调用的限制见 [扩展架构](extension-contract.md)。

## 数据类型

扩展应区分业务数据、运行状态、可重建缓存和凭据；清单当前只声明数据作用域，没有数据类型注册接口。记忆、账号、任务记录和用户配置不能按缓存处理，凭据遵循 [Secret Broker](secrets.md)。跨作用域读取应由扩展 API 显式指定 `scope`，项目数据不存在时不要隐式回退全局。

## 删除和迁移

卸载代码不自动删除全局数据。删除数据必须是单独、明确、可审计的操作。宿主不提供旧目录、旧字段兼容或自动 storage migration。App 状态版本不匹配时保留原数据并拒绝打开；业务数据升级由扩展自己的明确流程处理。

扩展只能清理自己拥有的运行状态和缓存。不要按文件年龄扫描并删除共享 `.pi/tmp`、其他扩展的数据目录或用户业务目录；Core 聊天附件由 Core 维护。需要私有临时文件时放到自身 `.pi/data/<kind>.<id>/` 并按自己的记录清理。用户明确选择的上传、编辑等业务目标与私有缓存分开处理。

## 路径 SDK 与授权

共享路径 helper 位于 `resources/plugin-runtime/extension-data.ts`：

```ts
extensionDataPath(ownerRoot, extensionId, "app" | "plugin" | "skill")
ensureExtensionDataDirectory(ownerRoot, extensionId, "app" | "plugin" | "skill")
```

`ownerRoot` 的项目值是宿主注入的 `projectDir`，全局值是 `dirname(agentDir)`，系统值是 Pinory `resources` 目录。创建 helper 会拒绝链接目录；系统资源只读，不使用创建 helper。

helper 只计算路径和检查目录，不能授予访问权。清单发现阶段验证声明与安装上限；使用宿主管理的能力时，对应入口检查具体操作。可信 Node 后端可直接调用普通文件、网络和子进程能力，不要求逐次申请宿主授权，这些直接调用也不会被 SDK 路径策略强制拦截。强制隔离由受管执行环境实现。不要从包代码所在位置推测可写数据根。主界面 App 的结构化状态由宿主负责持久化，后端业务数据由扩展负责。

# 目录权限规则

Pinory 只保留一套目录权限模型。界面里的不同入口描述的是不同问题，不能互相代替：

| 概念 | 回答的问题 | 典型设置 |
| --- | --- | --- |
| 工作项目 | 这次会话默认在哪个目录工作？ | 项目的 `cwd` |
| 项目访问边界 | AI、命令、App、插件和 Skill 最多能访问哪里？ | 权限页的“访问范围” |
| 扩展私有数据 | App、插件或 Skill 自己的数据放在哪里？ | 清单的 `dataScopes` |
| 操作确认 | 这一次读、写、执行是否需要用户确认？ | 权限页的“哪些操作先问你” |

文件 App 当前浏览的目录、聊天输入框里引用的文件目录，都是用户选择的目标，不会扩大项目访问边界。它们最终仍然经过同一套授权和隔离检查。

## 最终边界

一般工作目录由 `directoryAccess` 决定，再与项目、父调用和执行隔离边界取交集：

```text
扩展声明的 directoryAccess
  ∩ 当前项目的访问范围
  ∩ 父调用约束
  ∩ isolated-strict 等运行隔离边界
```

交集为空就拒绝操作。用户点击“允许”只能批准当前操作，不能扩大任何一层边界。

数据层上限独立验证：安装层级决定合法 `dataScopes`，只有 `directoryAccess: "data"` 才使用这些私有数据根限制一般文件操作。`unrestricted` 的业务文件访问不被限制到 `.pi/data`。这些是受控调用的授权规则；同进程 Node 代码不是操作系统沙箱，强制隔离需要受管执行环境。总流程见 [扩展架构](extension-contract.md)。

## 项目访问范围

权限页的“访问范围”是项目级硬边界：

- **项目外可访问**：不额外收窄路径，默认行为保持不变。
- **仅当前项目**：AI、命令、App、插件和 Skill 的文件、脚本和命令操作只能落在当前项目及其子目录。

`isolated-strict` 会继续提供更窄的运行时边界。它不是审批开关，也不会因为某个扩展声明了全局或系统数据就自动放行。

## 扩展的目录声明

App、插件和 Skill 使用相同的清单字段：

- `directoryAccess: "data"`：只能访问自己的私有数据目录。
- `directoryAccess: "project"`：只能访问当前项目目录。
- `directoryAccess: "unrestricted"`：扩展声明本身不增加目录限制，但仍受项目访问范围和运行隔离限制。

私有数据始终按扩展身份隔离，路径固定为：

```text
<project>/.pi/data/app.<id>/...
<project>/.pi/data/plugin.<id>/...
<project>/.pi/data/skill.<id>/...
```

扩展不能通过路径参数、`directoryRoot` 或相邻扩展目录绕过这个身份边界。App 的结构化状态也始终由宿主写入自己的 `.pi/data` 目录。

## 数据层级

`dataScopes` 只表示扩展需要哪些私有数据层，不表示可以访问整个 `.pi/data`：

| 安装层级 | 最多可用的数据层 | 用途 |
| --- | --- | --- |
| 项目扩展 | `project` | 只保存当前项目数据 |
| 全局扩展 | `project`、`global` | 同时保存项目数据和跨项目数据，例如全局记忆 |
| 系统扩展 | `project`、`global`、`system` | 使用随 Pinory 发布的系统数据；`system` 数据只读 |

全局扩展可以同时拥有项目数据和全局数据；项目扩展永远不能申请全局数据。系统数据位于 `resources/.pi/data/app.<id>/`、`plugin.<id>/` 或 `skill.<id>/`，属于只读资源。

## 用户只需要记住什么

日常只需要在权限页设置两件事：

1. 选择“项目外可访问”或“仅当前项目”。这是路径边界。
2. 选择哪些操作先问你。这是操作确认。

App、插件和 Skill 的私有数据层由扩展清单和安装层级决定，用户不需要在聊天输入框、文件 App 或每个扩展入口重复设置。

相关实现和协议见 [apps.md](apps.md)、[plugin-data-scopes.md](plugin-data-scopes.md)、[projects.md](projects.md) 和 [security.md](security.md)。

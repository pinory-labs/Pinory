# 插件数据作用域契约

插件的安装位置、配置作用域、数据作用域和运行生命周期是四个独立维度。插件位于
`resources/extensions`，不代表它的数据属于全局；插件全局启用，也不代表所有业务数据必须全局共享。

## 标准目录

```text
resources/extensions/<plugin-id>          随程序发布的只读插件代码和固定依赖
runtime/<component>                       当前安装共享、可重新下载或重建的运行组件
userdata/.pi/data/<plugin-id>             用户全局数据
<cwd>/.pi/data/<plugin-id>                当前项目数据
userdata/runtime-home                     通用命令行工具的可清理 HOME、缓存和临时文件
```

插件不得根据自己的安装路径反推可写目录。PiAgentUI 内运行的插件使用 Host API；MCP worker 使用宿主注入的
`PIAGENTUI_RUNTIME_DIR`、`PIAGENTUI_AGENT_DIR` 和 `PIAGENTUI_PROJECT_DIR`。

## 数据分类

| 类型 | 默认读取 | 默认写入 | 全局访问规则 | 示例 |
| --- | --- | --- | --- | --- |
| 分层配置 | 全局后项目覆盖 | 当前编辑作用域 | 自动继承全局 | 超时、模型选择、功能开关 |
| 可叠加知识 | 项目 + 全局，项目优先 | 项目 | 读取可默认包含全局；写全局必须显式 | 长期记忆 |
| 身份与敏感状态 | 项目 | 项目 | 必须显式指定 global，禁止 fallback | 浏览器 Profile、账号绑定 |
| 密钥保险库 | 只按完整 SecretRef | 全局保险库 | 不按名称自动搜索；每次消费还需授权 | `pi-secrets-local` |
| 项目业务与执行状态 | 项目 | 项目 | 不读取全局业务状态 | Task、Workflow、Channel、索引、运行记录 |
| 安装组件与缓存 | 安装 runtime | 安装 runtime | 所有项目共享，不属于用户业务数据 | 下载的 Chromium、语言 runtime |

安装级组件可以按需获取，但必须由真正需要该组件且已经确认的操作触发。只读状态查询不得触发下载。
`pi-browser-automation` 在第一次确认启动 fingerprint 浏览器时自动下载固定版本、校验 SHA-256，并写入
`${PIAGENTUI_RUNTIME_DIR}/browsers/fingerprint-chromium`（未设置时为安装目录的 `runtime/browsers/fingerprint-chromium`）；Windows x64 使用 ZIP，Linux x64 使用 TAR.XZ，之后所有项目复用当前平台的同一份安装。

## 合并与命名

可叠加知识允许默认混合读取，但每条结果必须保留来源，顺序固定为项目优先、全局补充；项目结果不能被
全局同名内容覆盖。写入默认项目，只有用户或调用方明确要求 global 才写全局。

身份、Profile、Workflow、Task 等非叠加数据不做隐式合并。名称只在自己的作用域内唯一；如果 API 同时
支持项目和全局数据，必须提供显式 `scope` 字段。裸名称固定表示项目作用域，禁止“项目不存在就回退全局”。

## 删除与迁移

- 删除项目时，只删除该项目 `.pi/data` 中的数据，不删除全局数据和安装组件。
- 卸载全局插件代码时，不默认删除其全局数据；数据清理必须是独立、明确的操作。
- 可重建索引和缓存可以直接清理；账号、Profile、记忆、保险库等用户资产不能按缓存处理。
- 从旧单根布局迁移时，先按数据语义分类；无法判断归属的身份数据保留为 global，执行数据迁入实际项目。

## 内置插件审计

| 插件 | 数据模型 | 结论 |
| --- | --- | --- |
| `harness-creator` | Harness 文件仅在 `<cwd>/.pi/data/harness` | 合理，严格项目级 |
| `mempalace` | 默认搜索项目记忆 + 全局记忆；写入默认项目、global 显式 | 合理，符合可叠加知识规则 |
| `pi-browser-automation` | 浏览器在 `runtime`；项目账号/Profile 默认；global 显式；执行数据项目级 | 合理，已整改 |
| `pi-channels` | 绑定、消息状态、附件和运行记录按项目/channel 隔离 | 合理，不应自动读取全局绑定 |
| `pi-knowledge` | 源和索引均按项目；索引可重建 | 合理，全局知识应通过独立全局源功能实现，不能隐式串库 |
| `pi-plugin-manager` | 配置分层继承；安装目标 scope 必须显式 | 合理，安装位置不等于数据作用域 |
| `pi-secrets-local` | 单一全局加密保险库；通过完整 SecretRef 和 Broker 授权消费 | 合理，禁止项目按名称自动读取 |
| `pi-tasks` | Task、状态和运行记录完全项目级；项目枚举使用宿主的 `userdata/projects.json` | 合理；已删除旧文档虚构的插件全局登记表 |

新增或修改插件时，评审必须逐项回答：数据是否可叠加、是否含身份或秘密、是否可重建、删除项目时是否应删除、
是否允许跨项目共享，以及读取全局是否需要显式授权。没有这些答案，不得只提供一个含糊的 `dataRoot`。

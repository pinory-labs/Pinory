# Pinory 文档

这里说明产品用法和 App、插件的公开接入约定。研究资料是背景记录，不取代当前的产品与接口合同。

## 使用 Pinory

通用、权限、模型、扩展设置分别在中栏打开，侧栏设置菜单也分别提供通用、权限入口。顶部返回或关闭会回到原来的聊天或 App；Web App 也可用底栏“关闭”或系统返回关闭当前设置页。有未保存的修改时会先询问，原 App 保持打开。

| 要做什么 | 阅读 |
| --- | --- |
| 安装、启动与部署 | [项目说明](../README.md)、[启动与运行](startup-runtime.md)、[Docker](docker.md) |
| 在手机主屏幕使用 | [iPhone / iPad](iphone.md)、[Android](android.md) |
| 管理项目与文件入口 | [项目](projects.md) |
| 聊天、附件、历史与总结 | [聊天流程](chat-flow.md)、[会话](sessions.md) |
| 配置模型与输入预算 | [模型配置](model-configuration.md)、[模型与媒体接口参考](models.md) |
| 理解 Token 和缓存 | [提示词缓存](prompt-caching.md)、[模型配置](model-configuration.md) |
| 配置角色、规则和 Skill | [提示词](prompts.md)、[资源](resources.md)、[能力加载](capability-loading.md) |
| 安装和使用扩展 | [插件管理](plugin-management.md)、[App](apps.md) |
| 设置权限与保护凭据 | [安全](security.md)、[凭据](secrets.md) |
| 共享原文件与多个 Agent 合作 | [共享与合作](collaboration.md) |
| 使用任务、记忆和知识库 | [任务](tasks.md)、[记忆](memory.md)、[知识库](knowledge.md) |
| 使用浏览器自动化 | [浏览器](browser.md) |

## 开发 App 或插件

按下面顺序阅读，避免把业务数据、Agent 工具连接与后台工作混在一起：

1. [扩展总约定](extension-contract.md)：安装层级、项目身份、依赖与生命周期。
2. [App 接入](apps.md)或[插件接入](plugin-management.md)，以及[通用接口](app-platform.md)和[配置表单与自定义面板](configuration-panels.md)。App 自身的数据操作走业务 HTTP；需要 Agent 调用时才建立 MCP；页面与宿主通过 UI 桥交互。
3. [数据作用域](plugin-data-scopes.md)、[安全](security.md)、[后台工作](extension-background.md)：分层数据、授权、定时执行、持续监听和资源回收。
4. [跨语言后端与 Host API](extension-backends.md)、[运行环境](runtime-environments.md)、[MCP](mcp.md)。接入 Pi 原生扩展和工具时再读 [Pi 运行时](pi-runtime.md)与[能力加载](capability-loading.md)。

业务 HTTP 和后台 MCP 不会自动暴露页面操作。Agent 要操作可见界面，还需实现 [UI 工具声明、发现和调用](apps.md#agent-操作界面)，并完成 [UI 工具验收](apps.md#ui-工具验收与排查)。

发布包必须独立携带依赖，不能导入宿主源码。同一个包按清单允许的范围安装，无需修改导入路径；项目安装只对该项目可见。发布前按[安装后的验证](apps.md#安装后的验证)检查实际安装包。

| 示例 | 适用场景 |
| --- | --- |
| [便笺 App](examples/notes-app/README.md) | Node 后端、业务 HTTP、页面工具与文件接收 |
| [HTTP 进程 App](examples/http-process-app/README.md) | 独立业务进程、通用 MCP 适配器和 Host API |
| [跨语言 App](examples/polyglot-app/README.md) | Python、原生可执行文件与运行环境准备 |
| [定时插件](examples/scheduled-plugin/README.md) | 宿主登记计划、按时唤醒和回收 |
| [定时 Agent 插件](examples/scheduled-agent-plugin/README.md) | 用项目身份发起 Agent 工作 |

[Host API v1 OpenAPI](schemas/host-api-v1.openapi.json)是业务后端反向调用宿主的机器可读接口，不是 Pinory 全部管理 HTTP API 的清单。

## 维护实现

| 范围 | 阅读 |
| --- | --- |
| 安装目录、数据目录和运行环境 | [目录](directories.md)、[运行环境](runtime-environments.md)、[启动](startup-runtime.md) |
| 配置或接入沙箱 | [沙箱适配器](sandbox-adapters.md) |
| Pi 原生能力与宿主责任 | [Pi 运行时](pi-runtime.md)、[外部资源接入边界](compatibility.md) |
| 模型选择、路由和媒体能力 | [模型路由](model-routing.md)、[模型与媒体接口参考](models.md) |
| 消息事件与上下文 | [聊天流程](chat-flow.md)、[会话](sessions.md)、[提示词缓存](prompt-caching.md) |

修改接口时同步更新对应规范、示例和 OpenAPI。运行 `node scripts/check-docs.mjs` 可检查本地文档链接、JSON 示例和 Host API 方法清单；行为正确性仍需相应测试。

## 研究资料

以下资料用于了解候选方案和历史决策；具体产品行为以本页列出的现行安全、部署和接入文档为准。

| 范围 | 资料 |
| --- | --- |
| 隔离后端选型记录 | [沙箱方案比较](research/sandbox-comparison-2026-10-27.md) |
| 已被当前项目隔离决策取代的方案 | [未来隔离架构规划](research/future-isolation-architecture.md) |
| 路径和容器映射问题 | [沙箱路径研究](research/sandbox-paths.md) |
| 内部商业决策参考 | [商业计划书](research/business-plan-2026.md) |

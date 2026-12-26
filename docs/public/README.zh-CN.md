# Pinory 文档

[English](README.md) · **简体中文**

这里供 Agent 和用户查阅 Pinory 的用法、配置、运行限制及 App 和插件的公开接口。

## 使用 Pinory

通用、权限、模型、扩展设置分别在中栏打开，侧栏设置菜单也分别提供通用、权限入口。顶部返回或关闭会回到原来的聊天或 App；Web App 也可用底栏“关闭”或系统返回关闭当前设置页。有未保存的修改时会先询问，原 App 保持打开。

| 要做什么 | 阅读 |
| --- | --- |
| 安装、启动与部署 | [启动与运行](startup-runtime.zh-CN.md)、[安装包与更新](releasing.zh-CN.md)、[Docker](docker.zh-CN.md) |
| 在本机或远程维护宿主 | [运维 CLI](cli.zh-CN.md) |
| 在手机主屏幕使用 | [iPhone / iPad](iphone.zh-CN.md)、[Android](android.zh-CN.md) |
| 管理项目与文件入口 | [项目](projects.zh-CN.md) |
| 选择宿主界面语言、为扩展制作译文 | [界面语言](interface-language.zh-CN.md) |
| 让 AI 制作主题、安装或恢复布局 | [工作区主题](workspace-themes.zh-CN.md) |
| 聊天、附件、历史与总结 | [聊天流程](chat-flow.zh-CN.md)、[会话](sessions.zh-CN.md) |
| 配置模型与输入预算 | [模型配置](model-configuration.zh-CN.md)、[模型与媒体接口参考](models.zh-CN.md) |
| 理解 Token 和缓存 | [提示词缓存](prompt-caching.zh-CN.md)、[模型配置](model-configuration.zh-CN.md) |
| 配置角色、规则和 Skill | [提示词](prompts.zh-CN.md)、[资源](resources.zh-CN.md)、[能力加载](capability-loading.zh-CN.md) |
| 安装和使用扩展 | [插件管理](plugin-management.zh-CN.md)、[App](apps.zh-CN.md) |
| 连接消息平台 | [通道插件配置](messaging-channels.zh-CN.md) |
| 绑定在线账号与使用商城 | [账号系统与商城](service-accounts.zh-CN.md) |
| 创建、推荐和运行 Bot | [Bot 运行与数据边界](bots.zh-CN.md) |
| 设置权限与保护凭据 | [安全](security.zh-CN.md)、[凭据](secrets.zh-CN.md) |
| 共享原文件与多个 Agent 合作 | [共享与合作](collaboration.zh-CN.md) |
| 使用任务、记忆和知识库 | [任务](tasks.zh-CN.md)、[记忆](memory.zh-CN.md)、[知识库](knowledge.zh-CN.md) |
| 使用浏览器自动化 | [浏览器](browser.zh-CN.md) |

## 制作 App、插件、Skill 或主题

先看[制作入口](extension-contract.zh-CN.md#从这里开始)选包类型。只需要可重复的操作步骤时，[编写 Skill](extension-contract.zh-CN.md#编写-skill)；要重做工作区页面和交互时，走[主题制作路线](workspace-themes.zh-CN.md#制作路线)。开发 App 或插件可按下列顺序阅读：

1. [扩展总约定](extension-contract.zh-CN.md)：先选 App 或插件，再确定安装层级、项目身份、依赖与生命周期。清单填写英文显示名；需要宿主显示译名或介绍时，再按[语言包示例](interface-language.zh-CN.md#为-app-或插件制作语言包)接入。
2. [App 接入](apps.zh-CN.md)或[插件接入](plugin-management.zh-CN.md)，以及[通用接口](app-platform.zh-CN.md)和[配置表单与自定义面板](configuration-panels.zh-CN.md)。App 自身的数据操作走业务 HTTP；需要 Agent 调用时才建立 MCP；页面与宿主通过 UI 桥交互。
3. [数据作用域](plugin-data-scopes.zh-CN.md)、[安全](security.zh-CN.md)、[后台工作](extension-background.zh-CN.md)：分层数据、授权、定时执行、持续监听和资源回收。
4. [跨语言后端与 Host API](extension-backends.zh-CN.md)、[运行环境](runtime-environments.zh-CN.md)、[MCP](mcp.zh-CN.md)。接入 Pi 原生扩展和工具时再读 [Pi 运行时](pi-runtime.zh-CN.md)与[能力加载](capability-loading.zh-CN.md)。

业务 HTTP 和后台 MCP 不会自动暴露页面操作。Agent 要操作可见界面，还需实现 [UI 工具声明、发现和调用](apps.zh-CN.md#agent-操作界面)。

Agent 为商城打包时默认制作**轻量包**，除非用户明确要求带依赖。参见[商城发布与离线打包](marketplace-offline-dependencies.zh-CN.md)。发布包不能导入宿主源码。同一个包按清单允许的范围安装，无需修改导入路径；项目安装只对该项目可见。参见[安装成品与连接排查](apps.zh-CN.md#安装成品与连接排查)。

| 示例 | 适用场景 |
| --- | --- |
| [便笺 App](examples/notes-app/README.zh-CN.md) | Node 后端、业务 HTTP、页面工具与文件接收 |
| [多语言 App](examples/localized-app/README.zh-CN.md) | 从源码构建、安装，验证宿主显示名、App 跟随语言、独立语言和项目补译 |
| [HTTP 进程 App](examples/http-process-app/README.zh-CN.md) | 独立业务进程、通用 MCP 适配器和 Host API |
| [跨语言 App](examples/polyglot-app/README.zh-CN.md) | Python、原生可执行文件与运行环境准备 |
| [定时插件](examples/scheduled-plugin/README.zh-CN.md) | 宿主登记计划、按时唤醒和回收 |
| [定时 Agent 插件](examples/scheduled-agent-plugin/README.zh-CN.md) | 用项目身份发起 Agent 工作 |
| [独立 Web App](examples/standalone-web-app/README.zh-CN.md) | 将已有 Web 前端打包接入 |
| [WebAssembly Worker](examples/wasm-worker-app/README.zh-CN.md) | 在浏览器 Worker 中执行任务 |
| [WASI Worker 编辑器](examples/wasi-worker-app/README.zh-CN.md) | 复用 WASI 实例并编辑授权的项目文件 |
| [只读浏览器提供方](examples/browser-provider/README.zh-CN.md) | 验证宿主选择提供方，不会启动浏览器 |

[Host API v1 OpenAPI](schemas/host-api-v1.openapi.json)是业务后端反向调用宿主的机器可读接口，不是 Pinory 全部管理 HTTP API 的清单。

## 运行与部署参考

| 范围 | 阅读 |
| --- | --- |
| 产品与运行层的职责 | [架构与产品边界](architecture.zh-CN.md)、[项目路径](project-paths.zh-CN.md) |
| 安装目录、数据目录和运行环境 | [目录](directories.zh-CN.md)、[运行环境](runtime-environments.zh-CN.md)、[启动](startup-runtime.zh-CN.md) |
| 配置或接入沙箱 | [沙箱适配器](sandbox-adapters.zh-CN.md) |
| Pi 原生能力与宿主责任 | [Pi 运行时](pi-runtime.zh-CN.md)、[外部资源接入边界](compatibility.zh-CN.md) |
| 模型选择、路由和媒体能力 | [模型路由](model-routing.zh-CN.md)、[模型与媒体接口参考](models.zh-CN.md) |
| 品牌与图标规范 | [品牌](brand.zh-CN.md) |
| 消息事件与上下文 | [聊天流程](chat-flow.zh-CN.md)、[会话](sessions.zh-CN.md)、[提示词缓存](prompt-caching.zh-CN.md) |

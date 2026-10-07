# 架构边界

Pinory core 是扩展宿主，不承载具体业务。App、插件和 Skill 使用统一的扩展运行时合同；App 通过 `app.json` 和独立目录拥有 UI，插件通过 `plugin.json` 提供可选 UI 或 headless 能力。

core 负责资源发现、配置、授权、执行隔离、状态持久化、生命周期、服务监督、工具/API 路由、会话运行、模型配置、通知和审计。业务扩展负责业务模型、业务 UI、业务 API 和业务数据。扩展 SDK 的实际开放范围见 [apps.md](apps.md#后端-api-与项目服务)，不能把宿主内部能力当成已经开放的扩展 API。

任务的 UI、API、调度和数据代码位于 `resources/apps/pinory-tasks/`。项目服务监督器按通用扩展 principal 工作，App 与插件使用同一套能力合同。文件 App 当前使用系统保留的宿主 renderer；外部 App 使用隔离 iframe 和 Bridge，不能选择该 renderer。

详细规则见：[App](apps.md)、[资源与扩展](resources.md)、[目录规范](directories.md)、[目录权限](directory-access.md)、[插件数据作用域](plugin-data-scopes.md)、[启动与运行时](startup-runtime.md)和[安全与权限](security.md)。这些文档共同构成对外架构说明，不再另维护一份重复的内部架构文档。

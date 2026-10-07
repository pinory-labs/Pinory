# 架构边界

Pinory core 是扩展宿主，不承载具体业务。App、插件和 Skill 使用统一的扩展运行时合同；App 通过 `app.json` 和独立目录拥有 UI，插件通过 `plugin.json` 提供可选 UI 或 headless 能力。

core 负责发现、配置、授权、隔离、数据根、生命周期、服务监督、工具/API 注册、会话/模型门面、事件、通知和审计。业务扩展负责业务模型、业务 UI、业务 API 和业务数据。

任何任务、文件、记忆等业务专用分支都不应进入 core。项目服务监督器按通用扩展 principal 工作，App 与插件使用同一套能力合同。内部设计记录位于仓库的 `design/extension-runtime.md`。

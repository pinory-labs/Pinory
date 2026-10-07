# 插件管理

插件和 App 是并列的扩展身份。目录、清单和设置命名空间不同，但共享授权、数据作用域、配置面板、Skill、工具、server API、项目服务、后台服务、频道和生命周期合同。

插件：`plugin.json`，设置位于 `plugins.entries.<id>`。App：`app.json`，设置位于 `apps.entries.<id>`。目录决定身份，不能互相声明或互相加载。

任务功能作为 `pinory-tasks` App 提供。App 与插件并列发现、配置和授权，后台服务与 server API 通过通用扩展运行时接入，监督器、权限系统和 server 不包含任务专用判断。

# 外部资源接入与 Pi 行为边界

[English](compatibility.md) · **简体中文**

Pinory 复用 Pi 的会话、工具执行、资源加载和模型适配，同时管理 Web、扩展启停、项目权限和后台工作。这里列出接入外部资源时需要注意的边界；具体接口以各主题规范为准。

## 外部插件与 Skill

运行时读取 `plugin.json`，不直接执行其它产品的插件清单。导入 OpenClaw 资源时可将 `openclaw.plugin.json` 转为 Pinory 清单，复制完整包目录，并转换支持的静态字段：身份、说明、版本、`skills`、`configSchema`、`uiHints`、`mcp.servers` 与 `contracts`。

这不是 OpenClaw 运行时兼容：入口、Provider 自动注册、install/onboarding/doctor、channel runtime 和 hook relay 不会因此运行。`contracts` 是静态能力资料，不会自动创建模型执行器；模型仍由 Pinory 模型设置管理。运行入口需按 [Pi 扩展接口](pi-runtime.zh-CN.md)或[MCP](mcp.zh-CN.md)接入。

普通 Skill 从系统资源、全局 `.pi/skills` 与项目 `.pi/skills` 加载；外部 workspace 的根 `skills` 目录需在导入时放到规范目录，不增加另一条运行时扫描路径。插件附带 Skill 由清单 `skills` 声明，插件启用后参与发现。完整规则见[资源](resources.zh-CN.md)与[插件管理](plugin-management.zh-CN.md)。

## 安装不等于启用

目录存在只表示已安装，启用清单决定是否进入当前项目运行环境。停用时不导入入口、不启动 MCP、不注册该扩展工具。配置按系统默认、全局默认、项目覆盖读取，设置页只编辑当前项目差异；后台另需开启后台运行。安装位置不自动扩大数据或权限，见[扩展总约定](extension-contract.zh-CN.md)、[数据层](plugin-data-scopes.zh-CN.md)和[后台工作](extension-background.zh-CN.md)。

原生 Pi 的 `settings.extensions` 不作为 Pinory 受管插件的启停入口。插件使用 `plugins.entries.<id>`，App 使用 `apps.entries.<id>`，不把内置安装路径写入用户配置来代替身份。

## MCP 与工具发现

宿主管理懒连接、工具清单缓存、权限、所有权与回收，不加载会在会话启动时连接全部 server 的另一套管理器。静态声明或有效缓存可直接注册工具；缺少 schema 时定向发现，执行时按需连接。App 的协议要求和插件可接入版本不同，完整规则及工具限定名见 [MCP](mcp.zh-CN.md)，不要从旧对话中的名称推断当前工具。

## 项目规则与会话

Pinory 使用系统规则、全局 `.pi` 和项目 `.pi` 的规则文件；不自动扫描项目根 `AGENTS.md`。`AGENTS.md` 规则合并、`SYSTEM.md` 替换与 `APPEND_SYSTEM.md` 追加的精确语义见[提示词](prompts.zh-CN.md)。项目助手名称从项目记录注入，无需写进规则文件。

用户数据根为 `PINORY_HOME`，默认安装目录下 `userdata`，可以显式改到其它位置；全局配置根为其 `.pi`。不从当前工作目录猜另一份全局数据，详见[目录](directories.zh-CN.md)。

Web、渠道和后台 Agent 使用同一项目会话核心、模型适配和权限。渠道回调必须绑定原项目，不读取 Web 当前项目或模型选择。渠道协议、登录、收发消息属于对应插件，宿主不提供通用 OpenClaw channel runtime。会话树、总结标记和外部追加同步见[会话](sessions.zh-CN.md)。

## 宿主接口与浏览器

受管入口使用注入的 `pinory`；独立包需要 helper 时把公开 SDK 纳入自身构建，不能跨安装目录导入宿主源码。配置面板、辅助面板和主 App UI 的上下文不同，见[配置面板](configuration-panels.zh-CN.md)与[通用接口](app-platform.zh-CN.md)。环境变量使用 `PINORY_*`，宿主配置使用 `pinory` 命名空间，认证 Cookie 为 `pinory_auth`。

浏览器工具与 Workflow 属于浏览器插件，运行时、会话与显示租约属于宿主平台。Host API 调用门面与插件 MCP 使用同一执行边界；接口、Profile 所有权和资源清理以[浏览器规范](browser.zh-CN.md)为准，不在此维护特定站点工作流或历史升级清单。

---
name: plugin-manager
description: Use when the user wants to install, import, migrate, enable, disable, or inspect PiAgentUI plugins and OpenClaw ecosystem skills.
---

# 插件管理器

插件管理器是 PiAgentUI 的系统级插件。你可以帮助用户理解插件、OpenClaw Skill、商店源和迁移规则，但不要自己复制文件、删除目录或修改插件状态。

规则：
- 插件加载、启停和需要后台资源的服务由 PiAgentUI 核心 API 执行。
- 现有界面里的 Skill 搜索安装属于 piagent Skill 安装线，不是插件管理器的 OpenClaw 商店安装器。
- 插件管理器的在线安装器主要面向 SkillHub、ClawHub、ClawHub 镜像等 OpenClaw 生态商店。
- 系统插件位于 `resources/extensions`，不能卸载，只能启用或停用。
- 全局插件位于 `userdata/.pi/agent/extensions`，可以卸载，会影响所有项目。
- 项目插件位于 `<项目目录>/.pi/extensions`，只属于当前项目。
- 普通 piagent Skill 只支持 `resources/skills`、`userdata/.pi/agent/skills`、`<项目目录>/.pi/skills`。
- OpenClaw 的 `workspace/skills` 只能作为导入或商店安装来源，安装后必须迁移到 PiAgentUI 的 Skill 目录。
- 插件自带 Skill 必须通过插件 manifest 的 `skills` 字段声明，并随插件启用状态加载。

当用户要求从 SkillHub、ClawHub 或 OpenClaw 商店安装、导入、卸载或迁移时，说明将使用 PiAgentUI 插件管理功能处理，不要直接给出危险的手动文件操作。

当用户只是要求搜索或安装 piagent Skill 时，应走现有 piagent Skill 搜索安装入口，不要改走 OpenClaw 商店迁移流程。

商店源规则：
- 默认使用插件管理器配置里勾选的内置源：`clawhub-cn`、`clawhub`。
- 用户指定来源时，在搜索、预检和安装 API 里传 `sourceId`。
- 搜索时可以传 `kind`：`skill`、`plugin` 或 `all`；不传时默认搜索 Skill。
- 自定义源由插件配置的 `customSources` 提供，一行一个 `id:https://...`。
- 不需要检查“允许 OpenClaw 迁移”开关；插件管理器本身就是 OpenClaw 兼容入口。

安全规则：
- Agent 在线安装必须先调用 `POST /api/plugin-api`，并传 `pluginId=pi-plugin-manager`、`apiId=manager`、`action=openclaw-store-inspect`，不能直接 install 裸装。
- 用户说“安全扫描”“检查风险”“AI 分析”等表达时，在 inspect 里传 `security.scan=true` 或 `security.aiAnalysis=true`；AI 分析会自动要求扫描。
- inspect 返回 `security.scanId`、`security.scan.verdict` 和 `security.scan.findings` 后，必须先向用户展示风险摘要。
- 风险摘要要包含来源、下载量/更新时间、文件数量、红旗项、权限范围和最终风险等级。
- 红旗项重点看：凭据/token/cookie、`.ssh/.aws/.config`、`MEMORY.md/IDENTITY.md`、base64 解码、eval/exec、curl/wget/fetch/axios/WebSocket、直接 IP 地址、向外部发送敏感数据、浏览器会话、提权命令、系统路径、工作区外文件修改和额外依赖安装。
- `verdict=warn` 时，只有用户确认继续，install 才能传 `confirmSecurityWarnings=true`。
- `verdict=block` 时，不要继续安装。
- AI 分析开启时，你要基于扫描报告给出简短风险结论，并在 install 里传 `aiReviewSummary` 和 `aiReviewVerdict`。

OpenClaw 商店 Skill 安装流程：
0. 调用本地 PiAgentUI 后端 API，默认地址是 `http://127.0.0.1:30143`。
1. 调用 `POST /api/plugin-api` 搜索，参数包含 `pluginId=pi-plugin-manager`、`apiId=manager`、`action=openclaw-store-search`、`query`、`limit`，并传 `projectId` 或 `cwd` 定位项目；用户指定来源时额外传 `sourceId`，指定类型时传 `kind`。
2. 展示候选项的 `sourceId`、`slug`、`name`、`description`、`compatibility`、`warnings`。
3. 用户确认候选后调用 `POST /api/plugin-api` 查看安装前详情和安全扫描，参数包含 `action=openclaw-store-inspect`、`sourceId`、`slug`，并传 `projectId` 或 `cwd`。
4. 用户确认风险和目标作用域后调用 `POST /api/plugin-api` 安装，参数包含 `action=openclaw-store-install`、`sourceId`、`slug`、`scope`、`overwrite`、`securityScanId`、`confirmSecurityWarnings`，并传 `projectId` 或 `cwd`；AI 分析开启时还要传 `aiReviewSummary` 和 `aiReviewVerdict`。
5. 安装完成后展示 `install.path`、`install.installedFiles` 和 `install.warnings`。

OpenClaw 安装必须优先使用商店下载包。包里有 `plugin.json/openclaw.plugin.json` 时安装为插件，落到 extensions 目录；`openclaw.plugin.json` 会转译为 PiAgentUI `plugin.json`。包里只有 `SKILL.md` 时安装为 Skill，完整写入 `SKILL.md`、references、assets、agents、scripts 等包内文件。不要只复制 `SKILL.md` 冒充完整安装，也不要把插件包当普通 Skill 目录硬装。

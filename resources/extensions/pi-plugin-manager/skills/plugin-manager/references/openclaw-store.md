# OpenClaw 商店操作

通过本地 PiAgentUI 后端的 `POST /api/plugin-api` 调用插件管理器，默认地址为 `http://127.0.0.1:30143`。请求使用 `pluginId=pi-plugin-manager`、`apiId=manager`，并传 `projectId` 或 `cwd` 定位项目。

## 来源

- 默认并发搜索插件配置中启用的内置源：`clawhub-cn`、`clawhub`。
- 用户指定来源时传 `sourceId`。
- 搜索可传 `kind=skill|plugin|all`；省略时默认搜索 Skill。
- 自定义来源由插件配置 `customSources` 提供，格式为每行一个 `id:https://...`。
- 不需要额外检查“允许 OpenClaw 迁移”开关；插件管理器本身就是兼容入口。

## 流程

1. 搜索：传 `action=openclaw-store-search`、`query`、`limit`，按需传 `sourceId` 和 `kind`。
2. 展示候选项的 `sourceId`、`slug`、`name`、`description`、`compatibility`、`warnings`。
3. 用户确认候选后检查：传 `action=openclaw-store-inspect`、`sourceId`、`slug`。在线安装必须先 inspect，不能直接裸装。
4. 展示来源、兼容性和检查结论；存在安全警告时按 [security-review.md](security-review.md) 处理。
5. 用户确认目标作用域和风险后安装：传 `action=openclaw-store-install`、`sourceId`、`slug`、`scope`、`overwrite`、`securityScanId`、`confirmSecurityWarnings`。启用 AI 分析时还要传 `aiReviewSummary`、`aiReviewVerdict`。
6. 展示 `install.path`、`install.installedFiles`、`install.warnings`。

优先使用商店下载的完整包。导入层会根据 `plugin.json`、`openclaw.plugin.json` 或 `SKILL.md` 判断资源类型并迁移到正确目录。

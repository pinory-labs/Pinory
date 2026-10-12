---
name: plugin-manager
description: 当用户要安装、导入、迁移、启用、停用、卸载或检查 Pinory 插件、普通 Skill 或 OpenClaw 生态资源时使用。
---

# 插件管理器

通过 Pinory 插件管理功能处理资源，不要直接复制、覆盖或删除受管理目录。

## 先判断资源类型

- Pinory 插件：包内有 `plugin.json`，安装到 extensions 目录。
- OpenClaw 插件：包内有 `openclaw.plugin.json`，导入时转译为 Pinory `plugin.json`。
- 普通 Skill：包内只有 `SKILL.md`，完整安装 Skill 目录及其 `references`、`assets`、`agents`、`scripts`。
- 现有界面的 Skill 搜索安装属于普通 piagent Skill 安装线，不要改走 OpenClaw 商店流程。

不要只复制 `SKILL.md` 冒充完整 Skill，也不要把插件包安装进 Skills 目录。插件自带 Skill 必须由 manifest 的 `skills` 声明，并随插件启用状态加载。

## 作用域

- 系统插件：`resources/extensions`，只能启用或停用。
- 全局插件：`userdata/.pi/extensions`，影响所有项目，可以卸载。
- 项目插件：`<项目目录>/.pi/extensions`，只影响当前项目。
- 普通 Skill 仅使用 `resources/skills`、`userdata/.pi/skills`、`<项目目录>/.pi/skills`。

插件启停、覆盖、卸载和后台资源关闭必须走 Pinory 核心 API。不要用 shell 绕过事务与生命周期管理。

卸载默认保留数据。删除数据须让用户明确选择；项目安装只处理当前项目数据，全局安装可选择全局及已登记项目的数据。同名安装可能共享数据，不能擅自清理。卸载入口和事务规则见 Pinory `docs/plugin-management.md` 的“卸载”。

## 按需读取

- 从 SkillHub、ClawHub 或 OpenClaw 商店搜索、检查和安装时，读取 [openclaw-store.md](references/openclaw-store.md)。
- 用户要求安全扫描、AI 风险分析，或检查结果包含警告时，读取 [security-review.md](references/security-review.md)。

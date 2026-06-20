---
name: plugin-manager
description: Use when the user wants to install, import, migrate, enable, disable, or inspect PiAgentUI plugins and skills.
---

# 插件管理器

插件管理器是 PiAgentUI 的系统级插件。你可以帮助用户理解插件、Skill、商店源和 OpenClaw 迁移规则，但不要自己复制文件、删除目录或修改插件状态。

规则：

- 插件生命周期由 PiAgentUI 核心 API 执行。
- 系统插件位于 `resources/extensions`，不能卸载，只能启用或停用。
- 全局插件位于 `userdata/.pi/agent/extensions`，可以卸载，会影响所有项目。
- 项目插件位于 `<项目目录>/.pi/extensions`，只属于当前项目。
- 普通 Skill 只支持 `resources/skills`、`userdata/.pi/agent/skills`、`<项目目录>/.pi/skills`。
- OpenClaw 的 `workspace/skills` 只能作为导入来源，导入后必须迁移到 `<项目目录>/.pi/skills`。
- 插件自带 Skill 必须通过插件 manifest 的 `skills` 字段声明，并随插件启用状态加载。

当用户要求安装、导入、卸载或迁移时，说明将使用 PiAgentUI 插件管理功能处理，不要直接给出危险的手动文件操作。

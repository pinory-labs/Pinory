# 资源

PiAgentUI 资源包括 skill、prompt template、theme、内置插件声明等。

## 资源层级

```text
resources                  内置默认
userdata\.pi         用户全局
<cwd>\.pi                  当前项目
```

优先级：

```text
项目 > 用户全局 > resources
```

`resources` 只提供默认值，不写用户数据。

## Skills

内置：

```text
resources\skills
```

用户全局：

```text
userdata\.pi\skills
```

项目：

```text
<cwd>\.pi\skills
```

PiAgentUI 不扫描 `<cwd>\skills`。外部项目如果带有这种 Skill 目录，应在导入时迁移到 `<cwd>\.pi\skills`。

导入 Skill 时会复制完整 Skill 目录，而不是只复制 `SKILL.md`。这样 `scripts`、`references`、`assets` 等相对路径资源可以继续使用。

单个 skill 推荐结构：

```text
skills\<skill-name>\
  SKILL.md
  scripts\
  references\
  assets\
```

`SKILL.md` 推荐包含 frontmatter：

```markdown
---
name: my-skill
description: 说明这个 skill 解决什么问题，什么时候使用。
---
```

系统插件自带 Skill 也遵循渐进加载：`SKILL.md` 只保留触发条件、最短可靠流程、关键边界和参考文档路由；详细 API、平台差异、操作手册和扩展案例放入同级 `references`，由 Agent 在具体任务需要时读取。PiAgentUI 的回归测试只检查 manifest 实际声明的系统 Skill，不扫描插件 vendor 里的依赖文档。

## Prompt Templates

内置：

```text
resources\prompts
```

用户全局：

```text
userdata\.pi\prompts
```

项目：

```text
<cwd>\.pi\prompts
```

Prompt template 文件名就是命令名，例如：

```text
review.md -> /review
```

常见参数：

```text
$1
$2
$@
$ARGUMENTS
```

## Themes

内置：

```text
resources\themes
```

用户全局：

```text
userdata\.pi\themes
```

项目：

```text
<cwd>\.pi\themes
```

主题属于界面或终端表现，不应该影响会话逻辑。

## 资源启用声明

系统插件放在：

```text
resources\extensions
```

目录存在只代表插件可用，不代表自动加载。系统插件、全局插件、项目插件的启用状态统一写在对应作用域 `settings.json` 的：

```text
plugins.entries.<plugin-id>.enabled
```

PiAgentUI 不再通过 `settings.extensions` 或 `resources\settings.json` 的 `extensions` 字段加载插件。所有插件都必须放在系统、全局或项目插件目录，并通过 `plugins.entries.<plugin-id>.enabled` 启用。

## 插件 Manifest

插件根目录可以放：

```text
plugin.json
openclaw.plugin.json
```

当前内置且声明 Skill 的系统插件包括：

```text
pi-browser-automation  浏览器控制与 Workflow；MCP worker 首次调用时才启动
harness-creator       Harness 创建与审计，并提供会话 Hook
pi-plugin-manager     插件、普通 Skill 与 OpenClaw 商店资源管理
```

`harness-creator` 的项目 Harness 数据固定放在：

```text
<cwd>\.pi\data\harness
```

插件启用时通过 `before_agent_start` 动态加载 `<cwd>\.pi\data\harness\agents.md`；停用后不加载。该文件只是 Harness 数据，与 PiAgentUI 自动加载的 `<cwd>\.pi\AGENTS.md` 不同。Harness 不创建、修改或删除项目助手规则文件。

PiAgentUI 读取其中的：

```text
id
name
description
version
skills
configSchema
uiHints
```

`skills` 是相对插件根目录的 Skill 目录。只有插件启用后，这些 Skill 才会进入会话运行环境。

`configSchema` 和 `uiHints` 用来生成插件配置表单。配置值不写进 manifest，而是写进对应作用域的 `settings.json`。

## 本地导入

资源管理入口支持本地导入：

```text
插件 -> userdata\.pi\extensions 或 <cwd>\.pi\extensions
Skill -> userdata\.pi\skills 或 <cwd>\.pi\skills
```

OpenClaw 来源只作为导入来源。导入后必须落到 PiAgentUI 目录规则，不作为运行时额外扫描路径。

导入、启停或修改资源，以及修改模型和运行配置时，需要让已有 Agent 会话重新加载运行时。空闲会话可以立即销毁并按需重建；正在生成、执行工具或总结的会话只能标记为待刷新，不能中断当前轮次。忙碌会话在本轮完成后继续保留稳定结果，并在下一次 Agent 命令前重建，新资源从该命令开始生效。

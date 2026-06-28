# 资源

PiAgentUI 资源包括 skill、prompt template、theme、内置插件声明等。

## 资源层级

```text
resources                  内置默认
userdata\.pi\agent         用户全局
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
userdata\.pi\agent\skills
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

## Prompt Templates

内置：

```text
resources\prompts
```

用户全局：

```text
userdata\.pi\agent\prompts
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
userdata\.pi\agent\themes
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
插件 -> userdata\.pi\agent\extensions 或 <cwd>\.pi\extensions
Skill -> userdata\.pi\agent\skills 或 <cwd>\.pi\skills
```

OpenClaw 来源只作为导入来源。导入后必须落到 PiAgentUI 目录规则，不作为运行时额外扫描路径。

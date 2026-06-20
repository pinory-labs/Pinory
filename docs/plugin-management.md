# 插件管理

本文档定义 PiAgentUI 的插件管理边界。插件生命周期归 PiAgentUI 核心管理，插件管理器只是系统插件入口。

## 插件级别

```text
系统插件：resources\extensions
全局插件：userdata\.pi\agent\extensions
项目插件：<cwd>\.pi\extensions
```

系统插件跟随 PiAgentUI 发布，不能删除或卸载，只能启用或停用。全局插件由用户安装，可以卸载，卸载会影响所有项目。项目插件只属于当前项目，只能在当前项目启用或停用，删除项目时可以随项目数据一起删除。

## 管理边界

```text
PiAgentUI 核心：扫描、启停、安装、卸载、权限、依赖、目录写入
插件管理器系统插件：界面入口、商店入口、导入入口、轻量 Skill
普通插件：声明配置、Skill、工具和运行能力
```

插件管理器位于 `resources\extensions\pi-plugin-manager`，属于系统插件，不能删除或卸载。它不能另起一套插件生命周期规则。

## 启用规则

系统插件和全局插件可以有两个开关：

```text
全局启用：默认所有项目可加载
项目启用：当前项目明确启用
```

项目插件没有全局开关，只能当前项目启用或停用。后端必须拒绝把项目插件写入全局 settings。

插件目录存在不等于加载。只有启用清单里的插件才会进入会话运行环境。禁用插件应做到不 import、不进内存、不注册工具。

## Skill 边界

普通 Skill 和插件附带 Skill 是两条通道：

```text
普通 Skill：resources\skills、userdata\.pi\agent\skills、<cwd>\.pi\skills
插件附带 Skill：插件 manifest 的 skills 字段
```

OpenClaw 的 `workspace\skills` 不作为 PiAgentUI 运行时扫描目录。需要兼容时，只能作为导入来源，导入后迁移到 `<cwd>\.pi\skills`。

## OpenClaw 兼容

PiAgentUI 可以吸收 OpenClaw 的声明格式，但不能照搬 OpenClaw 的运行时目录和生命周期。

当前支持：

```text
plugin.json
openclaw.plugin.json
configSchema
uiHints
manifest skills
mcp.servers
```

不直接支持：

```text
workspace\skills 运行时扫描
runtime hook 自动接管
provider 自动注册
channel 自动注册
安装管理和权限策略自动接管
```

OpenClaw 插件和 Skill 的兼容应该发生在安装或导入阶段。导入后必须转成 PiAgentUI 自己的目录规则。

MCP 是例外：PiAgentUI 直接采用 `mcp.servers` 声明格式，但加载行为仍由 PiAgentUI 接管。插件未启用时，MCP server 不启动、不连接、不注册工具；插件启用并重载后只注册缓存里的工具名，真正调用工具时才连接 MCP server。连接默认空闲 3 分钟关闭，会话销毁或重载时立即关闭。

Provider、channel、hook 不自动接管 OpenClaw 插件语义：

```text
provider：模型供应商统一由 PiAgentUI 模型设置管理。
channel：作为 PiAgentUI 后台运行层能力单独设计，不直接加载 OpenClaw channel 插件。
hook：只按具体需求开放明确事件，不做通用 hook relay。
```

## 导入和迁移

插件管理器提供本地导入入口，执行逻辑由 PiAgentUI 核心 API 完成：

```text
导入插件：复制到 userdata\.pi\agent\extensions 或 <cwd>\.pi\extensions
导入 Skill：复制到 userdata\.pi\agent\skills 或 <cwd>\.pi\skills
```

导入前会先预检来源、目标、manifest 类型和目标冲突。目标已存在时必须显式确认覆盖。

插件导入支持：

```text
插件目录，目录内包含 plugin.json
OpenClaw 插件目录，目录内包含 openclaw.plugin.json
单文件 .ts 或 .js 插件
```

Skill 导入支持：

```text
SKILL.md 文件
包含 SKILL.md 的完整 Skill 目录
OpenClaw workspace\skills 下的 Skill 目录作为迁移来源
```

OpenClaw 迁移只发生在导入阶段。迁移后会落到 PiAgentUI 自己的目录规则里，不会把 OpenClaw workspace 作为运行时扫描目录。插件管理器配置项 `allowOpenClawMigration` 控制是否允许这类迁移，默认允许；关闭后后端会拒绝 OpenClaw 来源导入。

## 配置保存

插件配置不是简单全量保存。PiAgentUI 按三层计算插件配置：

```text
系统默认：plugin.json 的 configSchema.default
全局覆盖：userdata\.pi\agent\settings.json
项目覆盖：<cwd>\.pi\settings.json
```

界面编辑的是当前作用域的生效值。保存时后端会压缩成差异：

```text
全局只写相对系统默认不同的字段
项目只写相对“系统默认 + 全局覆盖”不同的字段
```

这样系统默认变化时，全局和项目不会因为保存过完整配置而被无意义固定住。

## 后续功能

插件管理器后续可以承载：

```text
商店源管理
在线安装插件
在线安装 Skill
冲突处理
依赖检查
卸载和数据清理确认
```

这些能力的执行逻辑必须放在 PiAgentUI 核心 API，不放在普通插件脚本里。

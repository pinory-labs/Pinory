# 插件管理

本文档定义 PiAgentUI 的插件管理边界。插件加载、启停和少数后台服务由 PiAgentUI 核心管理，插件管理器只是系统插件入口。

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

插件管理器位于 `resources\extensions\pi-plugin-manager`，属于系统插件，不能删除或卸载。它不能另起一套插件加载或后台服务规则。

## 启用规则

系统插件和全局插件可以有两个开关：

```text
全局启用：默认所有项目可加载
项目启用：当前项目明确启用
```

项目插件没有全局开关，只能当前项目启用或停用。后端必须拒绝把项目插件写入全局 settings。

插件目录存在不等于加载。只有启用清单里的插件才会进入会话运行环境。禁用插件应做到不 import、不进内存、不注册工具。

## 运行注册规则

普通插件不需要声明后台生命周期。插件启用并进入会话运行环境后，可以注册配置、Skill、MCP、命令和会话事件等能力：

```text
配置界面：plugin.json configPanel
Skill：plugin.json skills
MCP：plugin.json mcp.servers
命令和会话事件：插件入口代码注册
```

后台服务不是 `plugin.json` 字段，也不是用户配置项。它是少数内置系统插件使用的内部入口，只有确实需要监听、长连接或调度时才应该接入；服务必须提供可停止的 `stop`，并用配置签名控制是否需要重启。禁用插件时仍然必须做到不加载、不监听、不连接、不占用资源。用户调用和注册细则见 `background-services.md`。

## Skill 边界

普通 Skill 和插件附带 Skill 是两条通道：

```text
普通 Skill：resources\skills、userdata\.pi\agent\skills、<cwd>\.pi\skills
插件附带 Skill：插件 manifest 的 skills 字段
```

OpenClaw 的 `workspace\skills` 不作为 PiAgentUI 运行时扫描目录。需要兼容时，只能作为导入来源，导入后迁移到 `<cwd>\.pi\skills`。

## OpenClaw 兼容

PiAgentUI 可以吸收 OpenClaw 的声明格式，但不能照搬 OpenClaw 的运行时目录、hook 或后台服务生命周期。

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
OpenClaw channel runtime 自动接管
安装管理和权限策略自动接管
```

OpenClaw 插件和 Skill 的兼容应该发生在安装或导入阶段。导入后必须转成 PiAgentUI 自己的目录规则。

MCP 是例外：PiAgentUI 直接采用 `mcp.servers` 声明格式，但加载行为仍由 PiAgentUI 接管。插件未启用时，MCP server 不启动、不连接、不注册工具；插件启用并重载后只注册缓存里的工具名，真正调用工具时才连接 MCP server。连接默认空闲 3 分钟关闭，会话销毁或重载时立即关闭。

Provider、channel、hook 不自动接管 OpenClaw 插件语义：

```text
provider：模型供应商统一由 PiAgentUI 模型设置管理。
channel：作为 PiAgentUI 项目级外部消息入口单独设计；内置 channel 监听由轻量 supervisor 管理，不直接加载 OpenClaw channel runtime。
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

OpenClaw 迁移只发生在导入阶段。迁移后会落到 PiAgentUI 自己的目录规则里，不会把 OpenClaw workspace 作为运行时扫描目录。插件管理器本身就是 OpenClaw 生态兼容入口，不再提供额外的“允许迁移”开关。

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

## OpenClaw 在线商店

现有界面里的 Skill 搜索安装属于 piagent Skill 安装线，继续走 `/api/skills/search` 和 `/api/skills/install`。插件管理器的在线安装器主要面向 SkillHub、ClawHub、ClawHub 镜像等 OpenClaw 生态商店。

插件管理器负责 OpenClaw 商店入口，但不直接执行任意外部脚本。在线安装应统一走 PiAgentUI 核心 API：

```text
配置商店源
搜索 Skill 或插件
安装前预检
下载到临时目录
校验 manifest 和目录结构
必要时执行 OpenClaw 转译
写入全局或项目目录
选择是否启用
保存并重载
```

当前后端已补齐 OpenClaw 商店安装闭环：`/api/openclaw-store/search`、`/api/openclaw-store/inspect`、`/api/openclaw-store/install`。商店源由插件管理器配置：`enabledSources` 多选内置 ClawHub 源，`customSources` 按行填写自定义源。安装时使用商店下载包；包内有 `plugin.json/openclaw.plugin.json` 就安装为插件，只有 `SKILL.md` 就安装为完整 Skill。SkillHub API 和插件安装界面还需要继续补齐。完整方案见 `plugin-stores.md`。

插件管理器后续可以承载：

```text
商店源管理
在线安装插件
在线迁移安装 OpenClaw Skill
兼容级别检查
OpenClaw 转译预览
冲突处理
依赖检查
卸载和数据清理确认
```

这些能力的执行逻辑必须放在 PiAgentUI 核心 API，不放在普通插件脚本里。

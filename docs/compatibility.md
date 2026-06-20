# 行为差异

本文档记录 PiAgentUI 对底层默认行为做过包装、限制或改造的地方。用户使用时以 PiAgentUI 行为为准。

## 插件加载

底层默认行为可能会扫描 extensions 目录并加载插件。

PiAgentUI 行为：

```text
目录存在不等于加载
启用清单存在才加载
```

目的：禁用插件时不 import、不进内存、不注册工具。

## 插件配置 Manifest

PiAgentUI 优先读取 `plugin.json`，没有时读取 OpenClaw 原生的 `openclaw.plugin.json`。

兼容范围：

```text
id/name/description/version
skills
configSchema
uiHints
mcp.servers
```

普通 Skill 和插件附带 Skill 是两条通道：

- 普通 Skill 只按 PiAgentUI 目录规则加载：`resources\skills`、`userdata\.pi\agent\skills`、`<cwd>\.pi\skills`。
- 插件附带 Skill 由 manifest 的 `skills` 字段声明，插件启用后才进入运行环境。

OpenClaw 常见的 `<workspace>\skills` 不作为 PiAgentUI 运行时扫描目录。需要兼容时，只能在安装或导入阶段迁移到 `<cwd>\.pi\skills`，不能让运行时直接扫描项目根目录的 `skills`。

当前导入工具支持把 OpenClaw 插件目录和 OpenClaw workspace Skill 目录迁移到 PiAgentUI 目录规则：

```text
openclaw.plugin.json -> plugin.json
<workspace>\skills\<skill-name> -> <cwd>\.pi\skills\<skill-name>
```

迁移时会复制完整目录。插件附带 Skill 仍由 manifest 的 `skills` 字段声明，普通 Skill 仍只按 PiAgentUI 的 Skill 目录加载。

不兼容范围：

```text
OpenClaw runtime entrypoint
OpenClaw provider/contracts 自动注册
OpenClaw install/onboarding/doctor 机制
OpenClaw channel MCP
OpenClaw hook relay
```

这些“不兼容”只表示不直接接管 OpenClaw 插件运行时，不表示 PiAgentUI 不做对应能力。PiAgentUI 的模型供应商统一走模型设置和 `models.json`；hook 不接入 PiAgent 原生 `ExtensionAPI` hook，也不做通用 OpenClaw hook relay。

## Channel

当前方向：Web 前端独立于 core，通过 HTTP/API 接入 core。channel 先作为插件可以实现的一类外部入口能力处理，例如微信、飞书、HTTP webhook。

当前阶段不预置 core ChannelService，不提供 `/api/channels`，也不直接加载 OpenClaw channel runtime。以后如果迁移 OpenClaw channel 插件，优先通过插件管理器转换成 PiAgentUI 插件。channel 插件必须使用明确的项目 cwd、项目会话 id 或自己创建的项目会话投递消息，不能依赖 Web 当前选中的项目。

配置保存路径采用 OpenClaw 风格：

```text
plugins.entries.<plugin-id>.enabled
plugins.entries.<plugin-id>.config
```

这样做的目的不是把 PiAgentUI 变成 OpenClaw，而是让以后迁移 OpenClaw 插件和 Skill 时，配置声明、字段 UI 和一部分目录结构可以复用。配置值仍按 PiAgentUI 的三层差异语义保存：系统默认来自 manifest，全局和项目只保存覆盖差异。

MCP 采用 OpenClaw 风格的 `mcp.servers` 声明，但运行时由 PiAgentUI 接管。停用插件时不启动进程、不连接 HTTP/SSE、不列工具、不注册工具。启用插件并重载会话后，只根据缓存注册工具；真正调用 MCP 工具时才连接 MCP server。连接默认空闲 3 分钟关闭，会话销毁或重载时立即关闭。当前支持 `stdio`、`sse`、`streamable-http`，工具名格式为 `mcp__<plugin-id>__<server-name>__<tool-name>`。

## AGENTS.md

底层默认行为可能读取项目根目录 `AGENTS.md` 并包装成项目上下文。

PiAgentUI 行为：

```text
忽略项目根 AGENTS.md
读取 userdata\.pi\agent\AGENTS.md
读取 <cwd>\.pi\AGENTS.md
作为普通追加提示注入
```

目的：减少冗长包装，保持提示词清爽。

## 项目助手名称

PiAgentUI 不把项目助手名称写入规则文件。

运行时单独追加：

```text
你的名字是：<项目助手名>。
```

目的：改名只改 PiAgentUI 项目列表，不污染项目规则。

## 数据目录

PiAgentUI 便携版把用户全局数据固定到：

```text
userdata\.pi\agent
```

目的：程序可迁移，用户数据集中备份。

## 会话总结标记

PiAgentUI 从原始 session entry 生成总结标记。

标记显示在对应 compaction entry 的时间线位置，不在底部额外显示。

## 运行通道

PiAgentUI 只保留一套当前会话运行通道，不保留隐藏全局 client。

目的：避免消息流、分叉、总结、模型切换走不同实现导致行为不一致。

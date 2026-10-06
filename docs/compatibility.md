# 行为差异

本文档记录 Pinory 对底层默认行为做过包装、限制或改造的地方。用户使用时以 Pinory 行为为准。

## 插件加载

底层默认行为可能会扫描 extensions 目录并加载插件。

Pinory 行为：

```text
目录存在不等于加载
启用清单存在才加载
```

目的：禁用插件时不 import、不进内存、不注册工具。

## 插件配置 Manifest

Pinory 运行时只读取 `plugin.json`。OpenClaw 包须先经安装或导入转换，不能以 `openclaw.plugin.json` 直接进入运行时。

兼容范围：

```text
id/name/description/version
skills
configSchema
uiHints
mcp.servers
contracts -> capabilities.contracts
```

普通 Skill 和插件附带 Skill 是两条通道：

- 普通 Skill 只按 Pinory 目录规则加载：`resources\skills`、`userdata\.pi\skills`、`<cwd>\.pi\skills`。
- 插件附带 Skill 由 manifest 的 `skills` 字段声明，插件启用后才进入运行环境。

OpenClaw 常见的 `<workspace>\skills` 不作为 Pinory 运行时扫描目录。需要兼容时，只能在安装或导入阶段迁移到 `<cwd>\.pi\skills`，不能让运行时直接扫描项目根目录的 `skills`。

当前导入工具支持把 OpenClaw 插件目录和 OpenClaw workspace Skill 目录迁移到 Pinory 目录规则：

```text
openclaw.plugin.json -> plugin.json
<workspace>\skills\<skill-name> -> <cwd>\.pi\skills\<skill-name>
```

迁移时会复制完整目录。插件附带 Skill 仍由 manifest 的 `skills` 字段声明，普通 Skill 仍只按 Pinory 的 Skill 目录加载。

OpenClaw manifest 的 `contracts` 会迁移为 Pinory `plugin.json.capabilities.contracts`。这只是静态能力声明，例如 `embeddingProviders`、`imageGenerationProviders`、`videoGenerationProviders`、`textToSpeechProviders`、`speechToTextProviders`，便于插件管理和后续工具选择；不会自动运行 OpenClaw provider runtime。

不兼容范围：

```text
OpenClaw runtime entrypoint
OpenClaw provider runtime 自动注册
OpenClaw install/onboarding/doctor 机制
OpenClaw channel MCP
OpenClaw hook relay
```

Pinory 的模型供应商统一走模型设置和 `models.json`；插件使用 Pi 原生 `ExtensionAPI` hook，宿主不提供通用 OpenClaw hook relay。静态 `plugin.json.runtimeEntries` 可声明 Pinory 插件入口，读取清单不执行入口代码。

## Channel

当前方向：Web 前端独立于 core，通过 HTTP/API 接入 core。channel 是项目级外部消息入口能力，例如微信、飞书、HTTP webhook。

Pinory 不提供完整 OpenClaw channel runtime，也不做通用 hook relay。channel 平台逻辑由 `pi-channels` 这类插件实现；内部只保留项目会话回复和任务通知需要的共享桥。channel 回复必须走对应项目的会话运行路径，提示词、Skill、插件、MCP、目录限制和 Web 项目会话一致，不能依赖 Web 当前选中的项目。更细边界见 `plugin-management.md`。

配置保存路径采用 OpenClaw 风格：

```text
plugins.entries.<plugin-id>.enabled
plugins.entries.<plugin-id>.config
```

Pinory 管理的系统、全局、项目插件只使用 `plugins.entries` 保存启用状态和配置。`settings.extensions` 不再作为插件加载入口；系统插件来自 `resources\extensions`，不会以绝对路径写入用户或项目 `settings.json`。

现有 `plugins.entries` 契约继续保留。配置值按 Pinory 的三层差异语义保存：系统默认来自 manifest，全局和项目只保存覆盖差异。

MCP 采用 OpenClaw 风格的 `mcp.servers` 声明，但运行时由 Pinory 接管。停用插件时不启动进程、不连接 HTTP/SSE、不列工具、不注册工具。启用插件并重载会话后，只根据缓存注册工具；真正调用 MCP 工具时才连接 MCP server。连接默认空闲 3 分钟关闭，会话销毁或重载时立即关闭。当前支持 `stdio`、`sse`、`streamable-http`，工具名格式为 `mcp__<plugin-id>__<server-name>__<tool-name>`。

## AGENTS.md

底层默认行为可能读取项目根目录 `AGENTS.md` 并包装成项目上下文。

Pinory 行为：

```text
忽略项目根 AGENTS.md
读取 userdata\.pi\AGENTS.md
读取 <cwd>\.pi\AGENTS.md
作为普通追加提示注入
```

目的：减少冗长包装，保持提示词清爽。

## 项目助手名称

Pinory 不把项目助手名称写入规则文件。

运行时单独追加：

```text
你的名字是：<项目助手名>。
```

目的：改名只改 Pinory 项目列表，不污染项目规则。

## 数据目录

Pinory 便携版把用户全局数据固定到：

```text
userdata\.pi
```

目的：程序可迁移，用户数据集中备份。

## 会话总结标记

Pinory 从原始 session entry 生成总结标记。

标记显示在对应 compaction entry 的时间线位置，不在底部额外显示。

## 运行通道

Pinory 只保留一套当前会话运行通道，不保留隐藏全局 client。

目的：避免消息流、分叉、总结、模型切换走不同实现导致行为不一致。

## 品牌迁移

对外名称为 Pinory｜元栖。`PINORY_*` 环境变量优先，旧 `PIAGENTUI_*` 仍可读取；插件 worker 在同一宿主边界获得两种拼写。旧配置命名空间 `piagentui` 合并到 `pinory`，已有新配置优先，JSON 原子保存。

运行状态统一到 `userdata/.pi/pinory`，应用缓存统一到 `userdata/.pi/cache`；旧 `.piagentui` / `.pinory` 的 MCP 清单、运行计划和 worker 归属记录，以及 `runtime-home` 的指定缓存，在旧服务停止后的首次启动迁移。新位置已有数据优先，旧冲突内容归档到 `.pi/pinory/migration-conflicts`，相同内容去重。浏览器主题、草稿等本地状态和旧认证 Cookie 有兼容读取。Pi 的会话 ID、SecretRef、历史工具名及插件数据格式继续使用原契约。

## 浏览器核心升级契约

保留 58 个 schema、旧限定名、账号/Profile、参数集、32 位十六进制 runId 和原 `distributionResults`/finish-order 结果契约。微店业务 workflow 和脚本不改；只修复已审阅的登录 workflow hash 引用。Windows 原无头后端继续使用，Linux 显式有头会话按 Hermes Screen 使用 Xvnc/noVNC；不能把打开面板当作切换执行模式，也不能用另一份 Profile 伪装接管。

fingerprint-chromium 固定为官方 150.0.7871.186，下载校验对应平台 SHA-256；Chrome 仍可配置。升级在没有活动浏览器使用安装目录时激活并保留旧程序；回退不删除 Profile，不重新执行已写入订单。实际平台验证与限制见 `reports/browser-core-service-implementation-2026-10-06.md` 和 [browser.md](browser.md)。

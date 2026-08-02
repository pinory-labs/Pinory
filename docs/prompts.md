# 提示词

PiAgentUI 合成运行时提示词，不直接让用户理解底层原始包装格式。

## 内置提示词

```text
resources\prompts\SYSTEM.md
resources\prompts\AGENTS.md
resources\prompts\APPEND_SYSTEM.md
```

`SYSTEM.md` 是基础系统提示词。运行时提示词应尽量短，把规则沉到 docs。

PiAgentUI 始终使用合成后的自定义 `SYSTEM.md`。Pi 在自定义系统提示词模式下不会自动拼接工具的 `promptSnippet` 和 `promptGuidelines`；需要影响工具选择的必要规则由对应扩展在 `before_agent_start` 中只注入一次，工具参数和功能说明保留在 tool schema 的 `description` 中。

PiAgentUI 会在运行时独立追加真实文档入口路径。这个注入不依赖 `SYSTEM.md`，也不把 docs 规则并入 `SYSTEM.md` 内容本身。Docker 镜像内通常是 `/app/docs/README.md`，Windows 正常安装包则是安装目录下的 `docs\README.md`。

## 用户全局提示词

```text
userdata\.pi\AGENTS.md
userdata\.pi\SYSTEM.md
userdata\.pi\APPEND_SYSTEM.md
```

用户全局规则适用于所有项目。

## 项目提示词

```text
<cwd>\.pi\AGENTS.md
<cwd>\.pi\SYSTEM.md
<cwd>\.pi\APPEND_SYSTEM.md
```

项目规则只对当前项目生效。

项目根目录 `AGENTS.md` 在 PiAgentUI 中忽略。

## AGENTS.md 规则

AGENTS 加载规则：

```text
有全局：加载全局
有项目：再加载项目
全局和项目都没有：加载内置默认
```

AGENTS 不走冗长的 context 包裹，而是作为普通追加提示注入。

## 项目助手名称

项目助手名称不写入 AGENTS。

运行时单独追加：

```text
你的名字是：<项目助手名>。
```

这句应放在 AGENTS 内容之前，保证助手先知道自己的称呼。

## SYSTEM.md

读取顺序：

```text
resources\prompts\SYSTEM.md
userdata\.pi\SYSTEM.md
<cwd>\.pi\SYSTEM.md
```

`SYSTEM.md` 适合放稳定的运行基础规则。不要把大量文档检索流程写进去。
PiAgentUI 行为文档入口不写死在 `SYSTEM.md`，由运行时按当前安装路径注入绝对路径。

## APPEND_SYSTEM.md

读取顺序：

```text
resources\prompts\APPEND_SYSTEM.md
userdata\.pi\APPEND_SYSTEM.md
<cwd>\.pi\APPEND_SYSTEM.md
```

`APPEND_SYSTEM.md` 适合放补充规则。旧版本写入的身份块在注入时忽略，不自动删除原文件。

## 去重

多个层级内容完全相同时，PiAgentUI 应按内容去重，避免重复注入。
同一工具规则不得同时出现在 tool schema、工具提示元数据和运行时注入中；schema 说明“工具和参数是什么”，运行时提示只说明无法由 schema 推导的调用条件。

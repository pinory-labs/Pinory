# 提示词

[English](prompts.md) · **简体中文**

Pinory 的内置提示词、文档入口指引和隔离项目的文件访问说明使用英文。Agent 的名称、职责和自定义规则按填写时的语言注入。

会话的“提示词”面板显示当前分支最近记录的提示词，不是按当前设置生成的预览。分支没有系统消息时显示无记录。隔离项目中的 Skill 使用清单给出的执行路径，不要换成宿主路径。

## 在 Agent 设置中编辑公共规则

打开“设置 → Agent → 公共规则”，选择“当前项目”或“全局”，点击“公共工作规则”编辑该范围的 `AGENTS.md`。个人偏好可写入全局，项目共同的工作约定可写入项目；这些规则对同项目的所有 Agent 生效。Agent 名称、职责、独立补充指令在“身份与职责”中配置，不放在公共默认规则中。隔离模式可以查看全局规则，但不能修改。

规则列表包括“公共工作规则”“基础系统规则”“补充系统规则”，默认收起，在原位置展开。收起、切换范围或页签保留草稿，不自动保存。后两项分别对应 `SYSTEM.md`、`APPEND_SYSTEM.md`，通常无需填写。

编辑框只显示所选范围的真实内容；未设置的范围默认空白，不把上层内容复制进编辑框。需要时展开“查看上层规则（只读）”，预览随上层草稿更新。上层规则并不等于运行时完整提示词；完整内容从会话的“提示词”查看。

所有修改通过页面底部“保存设置”提交。清空保存移除该范围的自定义文件，编辑框继续为空，不删除其它层级和已有 Agent 配置。公共 `AGENTS.md` 的内置默认内容为空，不再提醒初始化身份；全局、项目的已有用户规则保留。用户层 `SYSTEM.md`、`APPEND_SYSTEM.md` 默认也为空；内置基础系统规则及必要宿主运行合同仍保留。

保存项目规则只刷新当前项目的 Agent 运行配置，保存全局规则刷新所有项目。正在回答或总结的会话继续完成，下一轮回答使用新规则，不清空聊天记录，不调用模型生成设置。相同内容重复保存不重载运行配置；修改规则可能影响后续请求对原提示词缓存的复用。

每份规则最多 256 KB；文件在其它位置被修改时会拒绝覆盖，需重新打开设置核对后再提交。规则正文仍直接保存到上述 Markdown 文件，不额外写入 `settings.json`。

## 内置提示词

```text
resources\prompts\SYSTEM.md
resources\prompts\AGENTS.md
resources\prompts\APPEND_SYSTEM.md
```

`SYSTEM.md` 是基础系统提示词。运行时提示词应尽量短，把规则沉到 docs。

Pinory 使用按层级选出的自定义 `SYSTEM.md`，再追加补充规则与宿主运行信息。Pi 在自定义系统提示词模式下不会自动拼接工具的 `promptSnippet` 和 `promptGuidelines`；需要影响工具选择的必要规则由对应扩展在 `before_agent_start` 中只注入一次，工具参数和功能说明保留在 tool schema 的 `description` 中。

Pinory 会在运行时独立追加真实文档入口路径。这个注入不依赖 `SYSTEM.md`，也不把 docs 规则并入 `SYSTEM.md` 内容本身。Docker 镜像内通常是 `/app/docs/public/README.md`，Windows 正常安装包则是安装目录下的 `docs\README.md`。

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

项目根目录 `AGENTS.md` 在 Pinory 中忽略。

## AGENTS.md 规则

AGENTS 加载规则：

```text
有全局：加载全局
有项目：再加载项目
全局和项目都没有：加载内置默认
```

AGENTS 不走冗长的 context 包裹，而是作为普通追加提示注入。

## Agent 名称与职责

各 Agent 的名称与职责从 `.pi/agents/<agent-id>/agent.json` 读取，独立补充指令从同目录 `AGENTS.md` 读取。项目公共 `.pi/AGENTS.md` 不承担角色定义。

运行时按当前 Agent 注入名称、职责和独立指令：

```text
Your name is <Agent 名称>.
```

用户未填写公共规则时不会自动创建模板，也不会要求初始化身份。模型、可用扩展与 Agent 的独立指令分别设置；详见 `agents.md`。

## SYSTEM.md

按以下优先级选择第一份非空内容，不拼接多份 `SYSTEM.md`：

```text
<cwd>\.pi\SYSTEM.md
userdata\.pi\SYSTEM.md
resources\prompts\SYSTEM.md
```

填写 `SYSTEM.md` 会替换上层的基础系统规则，应填写完整规则；只想补充要求时使用 `APPEND_SYSTEM.md`。不要把大量文档检索流程写进去。
Pinory 行为文档入口不写死在 `SYSTEM.md`，由运行时按当前安装路径注入绝对路径。

## APPEND_SYSTEM.md

读取顺序：

```text
resources\prompts\APPEND_SYSTEM.md
userdata\.pi\APPEND_SYSTEM.md
<cwd>\.pi\APPEND_SYSTEM.md
```

`APPEND_SYSTEM.md` 适合放补充规则。旧版本写入的身份块在注入时忽略，不自动删除原文件。

内置补充规则约定：“小应用”是在 Pinory 内运行的 App；没有既定开发目标时，泛称“app/应用”默认按小应用处理，并简短说明。用户明确要求和已有开发上下文优先；确有歧义时只澄清一次，后续沿用选择。添加到手机主屏幕不等于脱离 Pinory 独立运行。该规则随内置 `APPEND_SYSTEM.md` 追加，不受自定义 `SYSTEM.md` 替换影响。

## 去重

多个层级内容完全相同时，Pinory 应按内容去重，避免重复注入。
同一工具规则不得同时出现在 tool schema、工具提示元数据和运行时注入中；schema 说明“工具和参数是什么”，运行时提示只说明无法由 schema 推导的调用条件。

## 历史图片的稳定引用

打开历史消息时，界面直接预览项目文件。只有继续会话时，Pinory 才会为支持图片的模型恢复有效上下文中最近的图片，最多 32 张、合计最多 32 MiB 的 Base64 数据。同一份图片在模型上下文中只发一次，留在第一次出现的位置；普通轮次和工具调用不会移动已经发送的图片。

会话优先引用已存在的项目图片。例如聊天附件，或由读取工具从项目中读取的图片。继续会话时优先用会话内存中的模型输入；重开后只在需要时读取原文件，必要时用上次的缩放参数重新处理。只有内容校验一致才会补回图片；原文件丢失、被替换或无法得到相同结果时，保留文件引用供按需读取。

没有可引用文件的工具图片只留在有上限的会话内存，关闭会话即释放。需要长期查看的产物应由工具保存到合适的项目位置并返回文件引用。Pinory 不再生成或清理图片快照；过去已经保存的快照仍可从历史界面打开。

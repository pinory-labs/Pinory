# 能力选择与延迟工具加载

[English](capability-loading.md) · **简体中文**

Pinory 的发送栏能力选择器用于显式调用 Skill、插件能力组和 MCP 工具组。它是系统级发送能力，不依赖 Harness 或某个具体插件。

## 四个不同状态

以下概念必须分开判断：

| 状态 | 含义 | 是否需要用户每轮指定 |
| --- | --- | --- |
| 插件启用 | 插件的 manifest、Skill、面板和 MCP 声明进入当前项目运行范围 | 否；全局启用会被没有项目覆盖的项目继承 |
| Skill 模型可见 | `disable-model-invocation` 不为 `true`，Skill 会进入模型可发现资源 | 否；为 `true` 时才需要显式选择或 `/skill` |
| 本轮显式 Skill/能力 | 强制把指定指导和工具集附加到这一轮 | 只用于手动 Skill、临时强调或启用尚未启用的插件 |
| MCP 工具 schema 激活 | 工具名和参数已进入本轮可调用集合 | eager 工具自动激活；deferred 工具按准确调用引用或本地搜索激活 |

因此，已经启用且模型可见的插件 Skill 不要求用户重复选择。用户说出任务即可；工具解析和延迟搜索属于平台与模型的内部过程，不应转嫁给用户。

## 静态能力目录

能力目录只在用户第一次打开发送栏选择器时读取，并在浏览器内本地搜索。读取过程只访问：

- Skill frontmatter；
- 插件 manifest；
- 插件在当前项目的启用状态；
- manifest 内的 MCP 工具声明或 Pinory 已有的 MCP schema 缓存。

读取目录不创建 Agent session、不调用模型、不写聊天历史，也不启动 MCP worker。目录结果包含 Skill、插件和工具组的稳定 ID、名称、说明、插件归属、是否只能手动调用、工具组以及可用状态。

## 一轮多选

每轮最多选择 8 个 Skill、插件能力或工具组。选择项以独立芯片保存在当前输入草稿中，不把 Skill 全文写进输入框。发送被接受后芯片清除；发送或能力准备失败时，全部芯片与文字、附件一起恢复。重复 Skill 和工具名会在后端去重。

Skill 在后端紧邻 prompt 前按 Pi 的原生 Skill block 契约展开；多个 Skill 依次组成同一条用户消息。会话文件仍保存展开后的 Skill 内容，Web 聊天记录只投影为 `Skill · name` 加用户原始文字，避免整段 `SKILL.md` 占用阅读版面。该投影不改变模型上下文。

生成过程中不启用新的 Skill/插件能力。用户可以保留芯片，等当前回复结束后发送，避免刷新会话资源时破坏正在运行的 turn。

## 插件三态

发送栏按以下状态处理插件能力：

```text
Disabled          当前项目未启用
Enabled/Dormant   已启用，MCP worker 未启动
Active            对应工具已在当前会话激活；worker 只在实际工具调用时启动
```

选择 Disabled 插件的 Skill，或选择尚无 MCP Schema 缓存的能力时，发送前按顺序执行：

```text
启用当前项目插件
仅为所选插件定向读取一次 tools/list（缓存缺失时）
使同一项目已加载的会话资源在安全边界刷新
解析精确工具组
发送组合后的 Skill 和工具能力
```

任一步在发送前失败都不会写入用户消息，草稿保持不变。成功启用的插件不会在本轮后自动停用；这避免反复修改项目配置和重复刷新资源。

如果声明的 MCP 工具组尚无 Schema 缓存，目录将其标为“发送时加载”，仍允许选择。只有真正发送时才启动短生命周期的定向缓存 worker，完成 `tools/list` 后立即关闭；正常执行 worker 仍保持懒启动。加载失败会在写入用户消息前返回明确错误并恢复草稿。无法解析到声明 server 或工具的能力仍保持不可选。

新建 Agent Session 时也会检查所有已启用 MCP server 的 Schema。插件版本、manifest 指纹或 MCP 配置变化使缓存键失效时，只对 Schema 缺失的 server 定向执行一次 `tools/list`，随后重新收集 server plan 并写入 runtime plan。有效缓存、manifest 静态 Schema 和明确的空工具列表 `[]` 都不会启动 worker；项目从全局设置继承启用状态时遵循同一规则。

runtime plan 中省略 `config.tools` 表示元数据尚未就绪，不等同于空工具列表。MCP bridge 遇到这种 plan 会明确失败，避免注册一个无法搜索的空目录；真实 `tools/list` 返回 `[]` 时则作为有效结果保留。

同一插件版本、manifest 和 MCP 配置完全一致时，可以跨项目复用经过内容哈希校验的 Schema，但不会复用项目状态或 worker。

## MCP schema 延迟加载

插件 MCP server 默认仍为 `eager`。只有 manifest 显式声明下面的字段才延迟：

```json
{
  "mcp": {
    "servers": {
      "main": {
        "toolLoading": "deferred"
      }
    }
  }
}
```

已启用插件的 MCP 工具进入当前项目经过启用状态和策略过滤的服务端目录。eager 工具维持原有直接调用；只要存在 deferred server，初始请求只额外携带一个稳定的小工具：

- `pinory_search_tools`：按准确工具名或任务描述搜索，并按需激活少量原生工具 Schema。

初始工具描述只附带每个已启用插件的一行名称和工具数量，不注入完整工具目录。搜索不使用 embedding、数据库、网络或额外模型调用。

Pi 原生工具搜索器负责英文 BM25 排序和增量激活。宿主提供 `pinory_search_tools` 入口、3/6 项预算、准确名称匹配与中文召回，因为上游分词器目前只接受英文字母和数字。延迟工具使用 Pi 原生 `exposure`，无需复制工具执行器。

Skill 正文或普通 prompt 中以调用表达式或结构化 `tool` 字段使用准确工具名时，Pinory 在首个模型请求前本地解析这些引用并激活真实工具 Schema。模型在运行中通过 `read` 读取独立 Skill 后，Pinory 也会在下一次模型请求前解析其中的调用表达式。两个路径都不启动 MCP worker，也不需要额外模型调用。普通文字提及不会自动激活，避免把“禁止调用”列表误当成依赖。

Pinory 不使用“代理工具内部直接执行目标工具”的方式。模型最终调用的始终是真实工具，因此目标工具原有的参数校验、`tool_call/tool_result` 钩子、权限、Secret Broker、超时、取消、进度、审计和 worker 生命周期保持一致。

能力组明确声明 `tools` 子集时，Pinory 仍可在 prompt 前精确追加该子集；能力组只声明整个 deferred server 时，不会激活该 server 的全部 Schema。

模型只在工具名未知，或者运行中出现尚未激活的准确工具名时使用搜索器。搜索默认返回 3 项、最多 6 项，因此宽泛查询可能只返回同类工具的一部分；准确名称搜索优先于描述匹配。已经在发送前或独立 Skill 调用表达式中使用的准确工具会本地激活，不依赖有界搜索结果。

按需产生的原生工具激活在会话内只追加。会话初始化时由运行时根据已加载的 Skill、插件和 App 建立基础活动集；延迟工具首次激活真实 Schema 时工具前缀会增加，后续轮次保持稳定，这是为保留完整执行生命周期而接受的有限缓存变化。

不要在未经代理协议验证时手工开启模型的 `supportsToolSearch` 或 `supportsToolReferences`。Pi 的兼容回退已经保证正确性。

## Manifest 契约

Pinory 从 `plugin.json` 读取 `contracts`、`toolMetadata` 和 `activation`，不需要加载插件运行时代码。历史 OpenClaw 清单仅在导入时转换。需要把一个 Skill 精确映射到 MCP server 或部分工具时，可增加通用能力组：

```json
{
  "capabilitySets": [
    {
      "id": "browser-automation",
      "label": "浏览器自动化",
      "skills": ["pinory-browser"],
      "mcpServers": ["browser"],
      "tools": ["navigate", "capture"]
    }
  ]
}
```

`tools` 省略时，eager server 使用所列 server 的全部缓存工具；deferred server 保持搜索加载，不会因选择能力而一次激活全部工具。需要稳定激活固定子集时应明确填写 `tools`。core 不允许按插件 ID 写特殊分支。

独立的全局或项目 Skill 不会隐式继承另一插件的全部 capability set。跨插件流程在调用示例中使用准确工具名即可，平台会在 Skill 发送或读取后本地激活真实工具；只有纯文字提及且工具尚未激活时，模型才使用通用搜索器。Skill 不需要写 `pinory_search_tools` 指令。需要发送前检查插件或固定预激活一组 Schema 时，仍可由 manifest capability set 显式声明 `tools` 子集，但该元数据不是普通 Skill 正确执行的前置条件。

## 包管理边界

Pinory 根项目固定使用 `pnpm@12.16.1`，并在 `pnpm-workspace.yaml` 中设置 `nodeLinker: hoisted`。这会让根项目直接依赖的 `pi-ai`、`pi-agent-core` 与 `pi-coding-agent` 共享同版本物理包，避免 npm shrinkwrap 产生重复依赖树，同时保持 Windows 发布包需要的平坦 `node_modules` 形态。

插件自己的依赖仍按插件隔离规则安装。不要把根项目 pnpm 迁移扩展成强制修改第三方插件包管理器。

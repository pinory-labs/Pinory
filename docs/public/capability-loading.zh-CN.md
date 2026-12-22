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
| 查找工具 | 查看当前授权下的工具名称和参数 | 搜索或查看服务目录，不向请求开头追加定义 |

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
Active            正在使用对应服务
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

新建会话不逐个连接服务。省略 `config.tools` 表示清单尚未就绪，先列出服务，明确指定后再发现；`[]` 表示已有清单且没有工具。

同一插件版本、manifest 和 MCP 配置完全一致时，可以跨项目复用经过内容哈希校验的 Schema，但不会复用项目状态或 worker。

## MCP schema 延迟加载

扩展清单不能决定工具是否常驻。当前项目获准使用的 App、插件和 MCP 工具默认按需提供。除基础工具外，模型通过两个固定入口使用扩展：

- `pinory_search_tools`：按工具名或任务描述搜索，查看服务和参数。默认返回 3 项，最多 6 项。中文搜索未命中时，可用英文标识或浏览服务目录。
- `pinory_call_tool`：使用返回的完整名称和参数对象，通过 Pi 调用真实工具。

搜索已有清单不启动 MCP 服务、不安装依赖，也不额外调用模型。只有能明确定位服务时才读取其缺失的清单；按用途搜索可以提示哪些候选服务尚未读取。详见 [MCP 工具搜索](mcp.zh-CN.md)。已知清单的服务等到真正调用工具时才启动。

Pi 负责检索排序、参数校验和执行。搜索结果和 Skill 引用留在对话中，不会把模型请求开头的工具列表越加越长。实际缓存命中取决于模型接口。工具在执行时仍要通过权限检查、审批和原有的 `tool_call/tool_result` 钩子。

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

省略 `tools` 时，能力组仅引用服务。声明具体子集可以提示本轮需要哪些工具，不能授予权限。独立 Skill 不会隐式继承另一插件的能力组，跨插件调用可参考 [MCP](mcp.zh-CN.md)。

## 包管理边界

Pinory 根项目固定使用 `pnpm@12.16.1`，并在 `pnpm-workspace.yaml` 中设置 `nodeLinker: hoisted`。这会让根项目直接依赖的 `pi-ai`、`pi-agent-core` 与 `pi-coding-agent` 共享同版本物理包，避免 npm shrinkwrap 产生重复依赖树，同时保持 Windows 发布包需要的平坦 `node_modules` 形态。

插件自己的依赖仍按插件隔离规则安装。不要把根项目 pnpm 迁移扩展成强制修改第三方插件包管理器。

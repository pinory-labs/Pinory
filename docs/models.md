# 模型配置

模型配置面向 PiAgentUI 用户，不要求用户理解底层 provider 细节。

## 配置文件

模型配置保存在：

```text
userdata\.pi\models.json
```

认证信息保存在：

```text
userdata\.pi\auth.json
```

默认模型保存在：

```text
userdata\.pi\settings.json
defaultProvider
defaultModel
```

Web 输入框新建会话会显式使用当前下拉选择的模型。已有会话默认沿用该会话上下文里的模型；切换会话或切换分支时，输入框模型必须跟随新上下文同步，不保留上一会话的临时选择。用户在当前上下文里主动选择模型后，该选择属于下一次发送的明确意图：点击发送时必须冻结 provider、modelId 和输入能力快照，后续图片预处理、历史上下文回载、流式状态刷新都不能改写本轮请求。每个 prompt 由后端在同一会话命令队列中先应用该模型再发送，避免独立 `set_model` 请求与 prompt 交叉执行。“从这里编辑”初次进入历史节点时可以显示该节点的历史模型；用户在发送前重新选了模型，则新分支必须使用用户最后选择的模型。微信、飞书等 channel 后台回复不读取 Web 当前下拉选择；未配置 channel 模型时，使用 PiAgentUI 项目会话默认模型，也就是 `userdata\.pi\settings.json` 里的 `defaultProvider` / `defaultModel`。channel 回复 worker 会按对应项目 cwd 启动同一套 PiAgentUI 会话核心，因此项目提示词、插件、Skill、MCP 和目录限制都与 Web 项目会话一致；worker 不常驻预热，外部消息进入时按需启动，插件停用、项目关闭或保存并重载时退出。

channel 可以在插件配置里设置主力模型和备用模型：

```text
wechat.model.primary
wechat.model.fallbacks
feishu.model.primary
feishu.model.fallbacks
```

模型格式使用 `provider/model`，也可以带思考等级后缀，例如 `provider/model:high`。备用模型用逗号、分号或换行分隔。后台回复先使用主力模型；主力模型会话失败时，按备用模型顺序重试。

界面配置时，主力模型使用当前可用模型下拉选择，备用模型使用下拉多选。保存后仍写入上面的 `*.model.primary` / `*.model.fallbacks` 字段。

## 供应商和模型

模型设置界面按供应商分组。

- 点击供应商：编辑供应商配置。
- 点击模型：编辑单个模型配置。
- 删除供应商：在供应商详情页点击“删除供应商”，确认后立即删除该供应商及其下全部聊天模型配置（包括模型覆盖配置），并重载会话；当前供应商的未保存改动会丢弃，不需要再点保存。
- 拉取模型：从供应商接口读取模型列表。
- 保存并重载：写入配置并销毁当前运行 session，下次按新配置启动。

聊天输入框和插件配置里的模型选择项，模型名右侧优先显示供应商 `displayName`；未配置时才显示 Provider ID。

拉取模型后，结果应该显示在供应商页面下方供勾选。已存在于左侧模型列表的模型默认勾选；取消勾选并保存后才移除。

手动添加且拉取不到的模型不强制显示在拉取结果里。

删除后左侧自动选中剩余供应商；删除最后一个供应商后显示空白的新供应商表单。聊天输入框会刷新可用模型，原选择已不可用时改用剩余可用模型；没有可用模型时需要重新配置。功能模型独立保存在 `piagentui.capabilityModels`，不属于供应商下的聊天模型，删除聊天供应商不会删除功能模型定义。

## 能力模型

PiAgentUI 把模型分成两类：

- 聊天模型：写入 `providers`，由 PiAgent 会话直接使用。
- 能力模型：写入 `piagentui.capabilityModels`，供知识库、图片生成、视频生成、文字转语音、语音转文字或插件工具选择。

能力模型当前分组：

```text
embedding
imageGeneration
videoGeneration
textToSpeech
speechToText
```

能力模型不写入 PiAgent 的 `providers.models`，避免底层聊天模型注册表解析到不支持的生成、语音或向量模型。模型定义和 API Key 保存在全局 `models.json`，它们是静态配置，不按项目启用或停用。项目只保存 `图片生成`、`视频生成`、`文字转语音`、`语音转文字` 这几类内置工具是否注入会话，位置在该项目的 `.pi/settings.json`，默认不注入。模型设置界面左栏按 `聊天模型` / `功能模型` 两段折叠展示：聊天模型列供应商和聊天模型；功能模型列 `图片生成`、`视频生成`、`文字转语音`、`语音转文字`、`Embedding` 以及各自模型。聊天模型保存会重载会话核心；能力模型保存只更新全局模型定义和当前项目的内置工具类别开关。

示例：

```json
{
  "providers": {},
  "piagentui": {
    "capabilityModels": {
      "embedding": {
        "defaultModel": "openai/text-embedding-3-large",
        "models": [
          {
            "provider": "openai",
            "id": "text-embedding-3-large",
            "api": "openai-embeddings",
            "input": ["text"],
            "output": ["embedding"]
          }
        ]
      },
      "imageGeneration": {
        "defaultModel": "openai/gpt-image-1",
        "models": [
          {
            "provider": "openai",
            "id": "gpt-image-1",
            "api": "openai-images",
            "input": ["text", "image"],
            "output": ["image"]
          }
        ]
      },
      "textToSpeech": {
        "defaultModel": "openai/tts-1",
        "models": [
          {
            "provider": "openai",
            "id": "tts-1",
            "api": "openai-audio-speech",
            "input": ["text"],
            "output": ["audio"]
          }
        ]
      }
    }
  }
}
```

插件配置字段可以通过 `uiHints.<field>.modelKind` 指定下拉模型用途：

```json
{
  "uiHints": {
    "embedding.model.primary": {
      "modelKind": "embedding"
    }
  }
}
```

未声明 `modelKind` 的插件字段仍显示聊天模型，保持旧插件兼容。

## 能力模型怎么使用

能力模型不是聊天输入框里的普通模型。聊天输入框和新会话仍然只使用 `providers.models` 里的聊天模型；`imageGeneration`、`videoGeneration`、`textToSpeech`、`speechToText`、`embedding` 只供对话内置工具、插件、Skill 间接调用或插件配置面板选择。

输入框下方可以提供 `功能模型` 快捷面板，但它不是聊天模型下拉的一部分。快捷面板只用于当前项目的图片生成、视频生成、文字转语音、语音转文字工具开关和默认能力模型切换；复杂参数仍在模型设置里的 `功能模型` 页面维护。`Embedding` 不放入输入框快捷面板，它属于知识库、记忆或插件基础设施。

在 Agent 聊天里：

- 直接聊天、代码、工具调用仍走当前聊天模型。
- 知识库开启 `Embedding 模型` 后，发送消息时由知识库插件自动使用 Embedding 能力模型检索和注入上下文，用户不需要在对话里点选。
- 当前项目启用 `图片生成`、`视频生成`、`文字转语音` 或 `语音转文字` 的内置工具后，PiAgentUI 会在会话启动时挂载 `image_generate` / `video_generate` / `text_to_speech` / `speech_to_text` 工具，对话里也可以主动调用这些工具。内置工具默认关闭；没有配置对应能力模型时也不挂载对应工具。
- PiAgentUI 使用自定义 `SYSTEM.md`，因此 PiAgent 默认的 `promptSnippet` 不会自动显示在系统提示词里。能力工具扩展会在每轮开始前，根据当前 active 的能力工具追加一小段工具提示；如果工具预设为“关闭”或该能力工具未启用，则不会追加。
- 内置能力工具把生成结果写入当前项目 `Attachments` 目录。OpenAI-compatible 图片请求在没有参考图时使用 JSON `/images/generations`；带参考图时使用 multipart `/images/edits`，单图字段为 `image`，多图字段为 `image[]`。视频默认优先尝试 `/videos`，必要时回退 `/videos/generations`，能处理直接返回文件/URL或常见任务 ID 轮询。
- `image_generate` 和 `video_generate` 支持可选 `inputImagePaths` 数组。用户上传或引用项目内图片并要求以图生图、图生视频时，Agent 应把相关路径放入 `inputImagePaths`。执行层不识别或硬编码具体模型 ID：新增模型只需要选择正确的 `api` 协议并通过 `input` 声明实际输入能力；未声明 `image` 的模型会在参考图预处理前拒绝 `inputImagePaths`。
- 图片和视频工具共用参考图 preflight。能力模型可在“高级兼容”里声明 `maxInputImages`、`maxInputBytes`、`maxInputImageSide` 和 `maxInputImagePixels`；未声明时不限制参考图数量，但参考图总大小默认按 10MB 保护，默认最大输出边长为 2560，默认最大输出像素为 5000000。本地项目图片和 data URL 会在转成上游请求前按预算压缩、降采样，避免多张大图被直接转成原始 base64 打爆上游请求。需要更大输入的模型可以显式调高对应字段。
- 内置图片/视频工具不暴露模型选择参数。Agent、Skill 或插件不应传入模型名；模型选择由 PiAgentUI 模型设置里的默认能力模型决定，避免 LLM 幻觉出不存在的模型 ID。
- 图片生成的默认协议 `openai-images` 不主动发送 `response_format`，以兼容不接受该顶层参数的上游。多数 OpenAI-compatible 生图模型保持默认即可；只有上游文档明确要求时，才展开“高级兼容”调整 `response_format`、`extra_body.response_format` 或 `return_base64`。内置工具会同时解析常见的 URL、data URL 和 base64 返回字段。
- 图片生成不会替 Agent 强制补 `size`、`quality` 或数量参数；只有 Agent 明确传入的可选参数才会发送，未传入时由上游 provider 使用自己的默认值。图生图同样不强制补尺寸；上游是否保留原始像素尺寸取决于模型能力。
- `image_generate` 和 `video_generate` 使用统一的后台媒体任务。参数准备和 1 秒内完成的请求仍在当前工具调用中直接返回；超过这个快速结果窗口后，工具返回本地任务 ID，上游连接由核心任务执行器继续持有，完成或失败时通过 Pi 原生 `custom_message` 写回原会话。系统先持久化一条可见完成消息，再发送一条隐藏 completion event 唤醒 Agent 一次，让它从原任务中断处继续；后台等待期间不调用聊天模型。任务消息只保存简短状态、原始上游错误或项目媒体路径，不保存提示词、API Key、参考图内容和 Base64。
- 媒体请求转入后台后，工具结果会使用 Pi 的终止结果释放当前 Agent 回合，输入框上方则持续显示“后台生成中，完成后自动继续”，避免界面看起来像任务已经停止。对应工具行在等待期间保持运行态，本轮 Token 尾栏要等任务完成并自动续跑后才显示，因而这一内部挂起在界面上仍属于同一个逻辑回复。该等待态来自会话里的结构化媒体任务消息，刷新后仍可恢复；前端不轮询任务，Agent 也不应循环调用 `status`。状态和取消只用于用户在后续消息中明确提出的一次性操作。查询到仍运行的任务时结束该回合以阻止模型轮询，查询到终态时不再截断，Agent 可以直接使用结果继续工作。图片的同步 HTTP 响应由后台连接等待；只有视频上游本身采用异步任务协议时，后台执行器才按协议轮询上游，这种轮询不会调用聊天模型，也不会增加 Token。
- 同一会话、同一能力类型、同一模型与同一请求参数的在途媒体任务会原子去重。Agent 重复调用只得到已有任务状态，不会再次向收费上游提交。工具支持 `action=status` 查询当前会话任务，以及 `action=cancel` 显式取消本地连接；省略 `taskId` 时使用当前会话最近的同类任务。
- 媒体任务状态保存在 `userdata\.pi\runtime\media-tasks.json`，最多保留 200 条已结束记录和 14 天。文件只保存请求哈希、状态、时间、模型标识、会话分支 anchor 和结果路径；上一版有效快照保存在同目录的 `.bak` 文件，主账本损坏时自动恢复。首次写入账本失败时必须在调用上游前终止，不能在无法追踪任务的情况下提交收费请求。PiAgentUI 重启时无法恢复同步 HTTP 连接，遗留在途任务会变成“已中断、上游状态未知”，重新打开原会话后补发状态提示，绝不自动重新提交。
- 能力模型不再共用一个短请求上限。模型未填写 `timeoutMs` 时，图片生成默认等待 15 分钟、视频生成 30 分钟、文字转语音 2 分钟、语音转文字 5 分钟；模型自己的正数 `timeoutMs` 始终优先，适合为慢速或排队型上游单独调整。图片和视频的超时是一个后台任务从提交到响应正文、结果下载/轮询和落盘的总预算，不会给每个阶段重新计算一份完整时限。功能模型 HTTP 客户端使用同版本 Undici 的 `fetch` 和 dispatcher，并关闭其内置的 300 秒响应头/响应体计时，只由显式总超时和媒体任务取消控制，避免配置了长等待却仍在 5 分钟报 `fetch failed`，也避免跨版本 dispatcher 在请求发出前报 `UND_ERR_INVALID_ARG`。
- 图片或视频生成超时只表示后台任务停止等待，不能证明上游任务已经停止。错误会明确提示上游状态未知且可能继续计费；停止当前聊天回复不会取消已经提交的媒体任务，只有显式的媒体任务取消操作会中止本地连接，而且仍不能保证上游停止。上游 HTTP 错误继续显示原始状态和错误内容。内置工具不会因超时、断线或 5xx 自动重复发起收费生成。只有已经拿到任务 ID 的异步视频接口会继续查询同一个任务，端点自动回退也只发生在明确的 404、405 或 501 上。
- 功能模型请求在本地参数校验、HTTP 配置或任务账本首次写入阶段失败时会明确显示“请求未发送”，不会错误提示可能计费；只有请求已经进入连接或等待响应阶段后中断，才显示上游状态未知。上游已返回媒体但本地落盘失败时单独标记为“上游已完成、保存失败”，避免把磁盘问题误判为上游拒绝。
- RPC 会话的空闲回收只清理真正空闲的会话；后台媒体任务、MCP、Bash 或总结仍在运行时会延后回收，不会因为长任务十分钟没有聊天事件而丢失完成投递。
- 视频生成默认使用“自动端点”：优先尝试 `/videos`，必要时回退 `/videos/generations`，并轮询常见任务查询端点。只有上游文档明确要求固定创建路径时，才在“高级兼容”里调整。
- 文字转语音默认只在工具调用明确指定音频格式时发送 `response_format`；语音转文字默认不额外发送 `response_format`。如果上游要求固定格式参数，可在“高级兼容”里打开。
- Embedding 默认只发送 `model` 和 `input`；只有显式配置了 `dimensions` 时才会附加该参数。
- MemPalace 长期记忆插件当前不使用这里的 Embedding 能力模型；它使用 MemPalace 自己的本地 ONNX embedding 配置，见 `memory.md`。
- Skill 只描述“生成图片”“生成视频”“转写音频”“朗读这段文字”这类自然意图，不写死底层 API。

能力模型执行层分两层：

- 公共输入/输出层：负责项目文件路径解析、参考图片预处理、输出文件落盘、常见 URL/data URL/base64 结果解析。这一层不绑定具体 provider。
- Provider adapter 层：负责把公共请求映射到具体协议，例如 OpenAI-compatible Images、OpenAI edits multipart、Google Gemini `contents.parts`。新增 provider 时应新增或扩展 adapter，不应把 provider 分支散落到工具入口、UI 或 Skill 文档里。
- 能力模型配置页只展示核心已注册执行器的协议，保存时服务端会再次校验。模型 ID 不参与协议分支：所有遵循同一协议的模型共用同一 adapter；新增同协议模型只需配置，新增协议才需要注册 adapter。尚未实现执行器的 `plugin-provider`、`custom-http` 或其它占位值不能保存成可运行模型，避免出现“配置成功但调用时才失败”。
- 图片和视频生成超过快速返回窗口后会转入后台任务。任务完成时系统通过一次 completion event 写回原会话并唤醒 Agent 继续原请求，不由前端或 Agent 轮询；显式 `status` 查询仍在运行时会结束当前回合以阻止轮询，查到终态时则允许 Agent 直接继续处理结果。

在 Skill 里：

- 纯 `SKILL.md` 只能给 Agent 行为说明，不能单独调用图片、视频、语音或 embedding 接口。
- Skill 如果要使用能力模型，应配合插件提供的工具、MCP 或 Server API；Skill 文档只负责告诉 Agent 什么时候调用这些工具。
- 插件附带 Skill 应写清楚工具用途、输入要求和输出格式，但不要把模型 API Key 或固定模型 ID 写死在 Skill 里。

在插件里：

- 插件配置字段通过 `uiHints.<field>.modelKind` 让配置界面显示对应模型列表；这个下拉显示全局已配置的能力模型，不受当前项目内置工具开关影响。
- 插件运行时读取自己的配置值，例如 `provider/model`，再按 `models.json` 里的 `piagentui.capabilityModels.<kind>` 找到对应能力模型。
- OpenClaw 插件的 `contracts` 会迁移到 `plugin.json.capabilities.contracts`，用于声明插件提供或需要的能力；这只是静态声明，不会自动运行 OpenClaw provider runtime。

## 常用字段

供应商字段：

```text
name
displayName
baseUrl
api
apiKey
authHeader
supportsDeveloperRole
models
```

模型字段：

```text
id
name
reasoning
thinkingCompat
thinkingLevelMap
input
contextWindow
maxTokens
maxTokensField
strictTools
```

`input` 用来声明模型实际支持的输入类型。普通文本模型只写 `text`；只有确认 provider 和上游模型都支持图片时才加入 `image`。OpenAI 兼容接口不等于一定支持图片，如果上游返回 `unknown variant image_url` 或类似错误，应取消该模型的“支持图像输入”。

## 严格工具参数

模型管理器中的“工具参数校验”按实际 API 控制 Pi 的 strict 工具兼容字段：OpenAI/Google 写入 `compat.supportsStrictMode`，Anthropic 写入 `compat.supportsStrictTools`。默认关闭，因为接口兼容不代表代理会接受 JSON Schema strict 工具；只有模型和代理都经过验证后才启用。

启用后，PiAgentUI 自有且 Schema 固定的 `turn_plan`、图片/视频/语音能力工具和延迟工具搜索使用 `strict: prefer`。支持约束采样的模型会约束工具参数，不支持时由 Pi 回退到普通工具调用。动态 MCP 工具保持上游 Schema 原样，不自动启用；PiAgentUI 不使用 `strict: require` 或 Grammar。

这个开关不会强制 Agent 填写工具原本的可选参数，也不改变工具默认值。它主要减少参数类型、字段名和结构错误，不直接减少发送的工具 Schema Token。

启用开关后点击模型“测试”，PiAgentUI 会使用同一套 Pi API 适配器发送一条 `strict: prefer` 工具请求。测试通过表示当前模型和代理接受该请求；测试不会保存配置、创建 Agent session 或写入聊天历史。

模型页默认只展示“支持思考”“支持图像输入”和“工具参数校验”三个能力开关。会话标识、输出长度字段、思考格式和旧式消息角色都收在“高级兼容设置”中；供应商级额外认证头和旧式消息角色收在“高级连接设置”中，避免普通配置增加理解成本。

图片能力模型的高级兼容选项：

```text
自动（推荐）                    不发送额外返回格式参数
顶层 response_format=b64_json   适合明确支持 OpenAI 顶层 response_format 的接口
顶层 response_format=url        适合明确支持 OpenAI 顶层 URL 返回格式的接口
extra_body.response_format=url  适合 LiteLLM 或要求 extra_body 的兼容接口
extra_body.response_format=b64_json
return_base64=true              适合使用 return_base64 开关的接口
```

视频和语音能力模型也有少量高级兼容选项。默认值按“少发额外参数、自动尝试常见端点”的原则设计，大多数模型不需要修改：

```text
视频创建端点：自动 /videos -> /videos/generations
文字转语音格式参数：自动，仅用户指定格式时发送 response_format
语音转文字返回格式：自动，不发送 response_format
```

## 思考等级

聊天输入框展示当前模型可用的思考等级。

模型配置里只负责声明：

- 是否支持思考。
- 思考兼容格式。
- 思考等级映射。

显示文案：

```text
自动
关闭
极低
低
中
高
极高
最高
```

`自动` 表示沿用默认设置，不做智能判断。

`max` 是高于 `xhigh` 的独立等级，只在模型目录或显式 `thinkingLevelMap` 声明支持时显示。`xhigh` 不再隐式映射成 `max`；需要兼容特殊上游时应在模型映射中明确填写。

## 思考兼容格式

可选：

```text
默认
DeepSeek
OpenAI
OpenRouter
Qwen
Qwen Chat Template
Together
Z.AI
Chat Template
String Thinking
Ant Ling
```

这是底层请求格式兼容项。普通用户不需要频繁调整。已有模型 `compat` 中的其它字段会原样保留；选择 `Chat Template` 时，手工配置的 `chatTemplateKwargs` 也不会被模型管理界面删除。

## 会话标识兼容

OpenAI Chat Completions / Responses 兼容接口可以按模型选择：

```text
默认
OpenAI
OpenAI（无 session_id）
OpenRouter
```

该设置写入 `compat.sessionAffinityFormat`。`OpenAI（无 session_id）` 保留缓存键和 `x-client-request-id`，但不发送部分代理或上游会拒绝的 `session_id` 请求头；`OpenRouter` 改用 `x-session-id`。默认值交给 Pi 按供应商和地址判断，不对 NewAPI、GPT 或其它具体模型写特例。

## developer role 兼容

`supportsDeveloperRole` 用于兼容不支持 developer role 的旧式 OpenAI 兼容接口。

UI 文案应尽量轻：

```text
兼容旧接口：不发送 developer role
```

默认不勾选。只有遇到 provider 报 developer role 不支持时才启用。

新接口如果误设为不发送 developer role，通常只是少用一个 role 类型，不会阻止聊天，但可能影响提示词分层效果。

## 模型价格

文本模型可以在模型卡片中填写价格，单位是美元 / 1M Token：输入、输出、缓存读取、缓存写入。Pi 内置模型目录已有价格时会随模型配置显示；供应商的通用 `/v1/models` 接口通常只返回模型 ID，不会返回可靠价格，因此自定义中转模型应以供应商价格表为准手工填写。

四项都留空表示没有价格覆盖。只填写部分价格时，保存会将其它空项按 `0` 写入，因为 Pi 的模型 `cost` 需要完整的一组费率。已有配置中的长上下文 `tiers` 会继续保留。

## maxTokensField

`maxTokensField` 控制最大输出 token 使用哪个请求字段：

- `max_completion_tokens`：新式 OpenAI/Responses 风格。
- `max_tokens`：旧式或部分兼容接口。

普通用户不应被迫理解这个字段。UI 可以作为高级项保留，保存时不应丢失已有隐藏字段。

## 保存规则

保存模型配置时，不要无意义清空界面未展示的兼容字段。

如果删除或重命名模型，旧模型对应的隐藏字段自然随模型项删除；这是可接受的。

模型管理器只在草稿发生变化时允许保存，并在保存期间阻止重复提交。未修改配置不会触发 session 失效或运行时重载。拉取模型后，如果勾选结果没有变化，保持现有模型顺序；取消已存在模型或勾选新模型时才形成配置变化。

模型级兼容控件按模型覆盖后的实际 API 显示：会话标识和旧接口兼容仅用于 OpenAI Chat Completions / Responses；思考兼容和输出 Token 字段仅用于 Chat Completions。切换 API 时隐藏的已有兼容值仍会保留，避免来回切换时丢失手工配置。

## 测试

模型测试使用模型实际选择或继承的 API 类型，通过 Pi 的对应适配器用于快速确认：

- baseUrl 可访问。
- API key 可用。
- 模型 id 可用。
- provider 返回格式能被解析。
- Responses、Anthropic、Google 等模型没有误走 `/chat/completions`。
- 启用“工具参数校验”时，上游接受 strict 工具定义。

测试请求最多等待 30 秒，直接显示上游状态和错误。测试通过不等于长聊天一定稳定，长聊天还受流式、工具调用、上下文、思考格式影响。

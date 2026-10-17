# 模型配置

模型配置面向 Pinory 用户，不要求用户理解底层 provider 细节。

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

Web 输入框新建会话会显式使用当前下拉选择的模型。已有会话默认沿用该会话上下文里的模型；切换会话或切换分支时，输入框模型必须跟随新上下文同步，不保留上一会话的临时选择。用户在当前上下文里主动选择模型后，该选择属于下一次发送的明确意图：点击发送时必须冻结 provider、modelId 和输入能力快照，后续图片预处理、历史上下文回载、流式状态刷新都不能改写本轮请求。每个 prompt 由后端在同一会话命令队列中先应用该模型再发送，避免独立 `set_model` 请求与 prompt 交叉执行。“从这里编辑”初次进入历史节点时可以显示该节点的历史模型；用户在发送前重新选了模型，则新分支必须使用用户最后选择的模型。微信、飞书等 channel 后台回复不读取 Web 当前下拉选择；未配置 channel 模型时，使用 Pinory 项目会话默认模型，也就是 `userdata\.pi\settings.json` 里的 `defaultProvider` / `defaultModel`。channel 回复 worker 会按对应项目 cwd 启动同一套 Pinory 会话核心，因此项目提示词、插件、Skill、MCP 和目录限制都与 Web 项目会话一致；worker 不常驻预热，外部消息进入时按需启动，插件停用、项目关闭或保存并重载时退出。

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
- 聊天模型的“上下文窗口”决定自动总结时机，接近容量时由 Pi 自动总结，无需单独设置总结阈值。“单次回复输出上限”控制一次回复的长度；两项留空时使用模型资料中的默认值。
- 同一供应商内切换模型或返回供应商详情时，保留草稿。新增或切换供应商遇到未保存的聊天模型/供应商修改时，会弹出“保存并继续 / 放弃修改并继续 / 继续编辑”；保存失败会保留草稿并停留在当前供应商。
- 设置页中的修改只有点击“保存设置”并成功后才生效。关闭设置（包括关闭按钮、Esc 和点击遮罩）会放弃未保存的供应商、聊天模型、功能模型、默认模型及工具开关修改；再次打开显示已保存的配置。保存后再次修改会显示未保存提示。
- 删除供应商：在供应商详情页点击“删除供应商”，确认后立即删除该供应商及其下全部聊天模型配置（包括模型覆盖配置），并重载会话；当前供应商的未保存改动会丢弃，不需要再点保存。
- 拉取模型：从供应商接口读取模型列表。
- 思考能力选择“自动”时，优先使用服务器声明，缺失的资料由 Pi 内置模型目录补齐；自定义供应商和带供应商前缀的模型 ID 也会匹配。思考等级沿用模型实际支持的等级，手动能力和等级覆盖仍优先。
- 保存并重载：写入配置并销毁当前运行 session，下次按新配置启动。

聊天输入框和插件配置里的模型选择项，模型名右侧优先显示供应商 `displayName`；未配置时才显示 Provider ID。

拉取模型后，结果应该显示在供应商页面下方供勾选。已存在于左侧模型列表的模型默认勾选；取消勾选并保存后才移除。

手动添加且拉取不到的模型不强制显示在拉取结果里。

删除后左侧自动选中剩余供应商；删除最后一个供应商后显示空白的新供应商表单。聊天输入框会刷新可用模型，原选择已不可用时改用剩余可用模型；没有可用模型时需要重新配置。功能模型独立保存在 `pinory.capabilityModels`，不属于供应商下的聊天模型，删除聊天供应商不会删除功能模型定义。

## 能力模型

Pinory 把模型分成两类：

- 聊天模型：写入 `providers`，由 PiAgent 会话直接使用。
- 能力模型：写入 `pinory.capabilityModels`，供知识库、图片生成、视频生成、文字转语音、语音转文字或插件工具选择。

图片执行复用 Pi 1.0 的原生 `ImageModel` / `generateImages`，现有协议通过 Provider 图片 operation 接入，媒体任务账本、默认模型选择、收费提交去重、取消和产物保存由宿主管理。Pi 的原生模型类别为 chat/image/classifier；视频、TTS、STT 和 Embedding 继续使用宿主已有执行器，不伪装为 Pi 模型类别。Classifier 是可显式调用的运行能力，默认聊天不会先发一次分类请求。保存聊天供应商会保留原生图片和 classifier 目录。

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
  "pinory": {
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

未声明 `modelKind` 的插件字段仍显示聊天模型，默认使用聊天模型类别。

## 能力模型怎么使用

能力模型不是聊天输入框里的普通模型。聊天输入框和新会话仍然只使用 `providers.models` 里的聊天模型；`imageGeneration`、`videoGeneration`、`textToSpeech`、`speechToText`、`embedding` 只供对话内置工具、插件、Skill 间接调用或插件配置面板选择。

输入框下方可以提供 `功能模型` 快捷面板，但它不是聊天模型下拉的一部分。快捷面板只用于当前项目的图片生成、视频生成、文字转语音、语音转文字工具开关和默认能力模型切换；连接、协议和超时在模型设置里的 `功能模型` 页面维护；本次生成的尺寸、比例、时长等要求通过对话传入。`Embedding` 不放入输入框快捷面板，它属于知识库、记忆或插件基础设施。

在 Agent 聊天里：

- 直接聊天、代码、工具调用仍走当前聊天模型。
- 知识库开启 `Embedding 模型` 后，发送消息时由知识库插件自动使用 Embedding 能力模型检索和注入上下文，用户不需要在对话里点选。
- 当前项目启用 `图片生成`、`视频生成`、`文字转语音` 或 `语音转文字` 的内置工具后，Pinory 会在会话启动时挂载 `image_generate` / `video_generate` / `text_to_speech` / `speech_to_text` 工具，对话里也可以主动调用这些工具。内置工具默认关闭；没有配置对应能力模型时也不挂载对应工具。
- 聊天输入框的语音输入、回复朗读和连续语音直接使用全局默认 `speechToText` / `textToSpeech` 模型，不要求打开同名 Agent 内置工具。语音输入结果先作为可编辑草稿；用户主动开启“语音对话”时，才会自动发送识别文本并朗读回复。它与模型快捷面板里的工具开关互相独立。
- Pinory 使用自定义 `SYSTEM.md`，因此 PiAgent 默认的 `promptSnippet` 不会自动显示在系统提示词里。能力工具扩展会在每轮开始前，根据当前已加载且启用的能力工具追加一小段工具提示。
- 内置能力工具把生成结果写入当前项目 `Attachments` 目录。请求格式由模型配置的 `api` 决定：`openai-images` 使用 JSON `/images/generations` 或 multipart `/images/edits`；`agnes-images` 的文字生成和参考图均走 JSON `/images/generations`。视频的兼容 JSON、OpenAI 文件上传和 Agnes 异步任务分别使用独立适配器，见下方协议表。
- `inputImagePaths` 表示内容 / 风格参考图。视频可按协议提供 `firstFrameImagePath` 和 `lastFrameImagePath`，表示首帧和尾帧；参考图不能和首尾帧混用。工具 Schema 根据当前默认模型的协议和能力目录生成，执行时再次校验当前配置。超过模型图片数量限制会报错，不会静默丢弃图片。
- 图片和视频工具共用参考图 preflight。模型的图片数量上限来自能力目录，输入资源预算来自内部 `limits`；未声明时总大小按 10MB 保护，预处理最大边长为 2560、单图最大像素为 5000000。参考图预处理压缩与降采样用于请求资源预算，不改变用户明确要求的生成输出规格。数量超限会明确报错；这些技术参数不在日常表单中展示。
- 内置图片/视频工具不暴露模型选择参数。Agent、Skill 或插件不应传入模型名；模型选择由 Pinory 模型设置里的默认能力模型决定，避免 LLM 幻觉出不存在的模型 ID。
- 返回格式、附件编码、创建端点和鉴权由协议适配器管理。`openai-images` 默认不发送额外 `response_format`，Agnes 图片默认发送 `extra_body.response_format=url` 以便生成图片再次作为视频来源使用。执行层统一解析 URL、data URL 和 Base64 并保存附件。
- 图片参数为 `size`、`aspectRatio`、`quality`、`format`，视频参数为 `size`、`aspectRatio`、`durationSeconds`；只向 Agent 提供当前模型支持的字段。本次参数优先于模型 `defaults` 中明确保存的偏好；两者均未指定的可选参数不发送，沿用上游默认值。Agnes 图片的 `size` 必填，两者均未指定时由适配器补 `1K`。Gemini 的尺寸与比例映射为 `generationConfig.imageConfig`；Agnes 图片比例映射为 `ratio`，视频时长映射为字符串 `seconds`。原生 OpenAI 视频通过 `size` 表示横竖方向，显式比例映射为对应方向的支持尺寸；与指定尺寸方向冲突时调整尺寸方向。
- `image_generate` 和 `video_generate` 使用统一的后台媒体任务。参数准备和 1 秒内完成的请求仍在当前工具调用中直接返回；超过这个快速结果窗口后，工具返回本地任务 ID，上游连接由核心任务执行器继续持有，完成或失败时通过 Pi 原生 `custom_message` 写回原会话。系统先持久化一条可见完成消息，再发送一条隐藏 completion event 唤醒 Agent 一次，让它从原任务中断处继续；后台等待期间不调用聊天模型。任务消息只保存简短状态、原始上游错误或项目媒体路径，不保存提示词、API Key、参考图内容和 Base64。
- 媒体请求转入后台后，工具结果会使用 Pi 的终止结果释放当前 Agent 回合，输入框上方则持续显示“后台生成中，完成后自动继续”，避免界面看起来像任务已经停止。对应工具行在等待期间保持运行态，本轮 Token 尾栏要等任务完成并自动续跑后才显示，因而这一内部挂起在界面上仍属于同一个逻辑回复。该等待态来自会话里的结构化媒体任务消息，刷新后仍可恢复；前端不轮询任务，Agent 也不应循环调用 `status`。状态和取消只用于用户在后续消息中明确提出的一次性操作。查询到仍运行的任务时结束该回合以阻止模型轮询，查询到终态时不再截断，Agent 可以直接使用结果继续工作。图片的同步 HTTP 响应由后台连接等待；图片或视频上游采用异步任务协议时，后台执行器才按协议轮询上游，这种轮询不会调用聊天模型，也不会增加 Token。
- 同一会话、同一能力类型、同一模型与同一请求参数的在途媒体任务会原子去重。Agent 重复调用只得到已有任务状态，不会再次向收费上游提交。工具支持 `action=status` 查询当前会话任务，以及 `action=cancel` 显式取消本地连接；省略 `taskId` 时使用当前会话最近的同类任务。
- 媒体任务状态保存在 `PINORY_HOME/.pi/pinory/media-tasks.json`，最多保留 200 条已结束记录和 14 天。文件保存请求哈希、状态、时间、模型标识、会话分支 anchor 和结果路径；下载的生成结果还可保存来源 URL、已知到期时间和文件内容哈希，用于后续媒体引用。这些来源字段不进入 Agent 的工具结果或聊天消息。上一版有效快照保存在同目录的 `.bak` 文件，主账本损坏时自动恢复。首次写入账本失败时必须在调用上游前终止，不能在无法追踪任务的情况下提交收费请求。Pinory 重启时无法恢复同步 HTTP 连接，遗留在途任务会变成“已中断、上游状态未知”，重新打开原会话后补发状态提示，绝不自动重新提交。
- 能力模型不再共用一个短请求上限。模型未填写 `timeoutMs` 时，图片生成默认等待 15 分钟、视频生成 30 分钟、文字转语音 2 分钟、语音转文字 5 分钟；模型自己的正数 `timeoutMs` 始终优先，适合为慢速或排队型上游单独调整。图片和视频的超时是一个后台任务从提交到响应正文、结果下载/轮询和落盘的总预算，不会给每个阶段重新计算一份完整时限。功能模型 HTTP 客户端使用同版本 Undici 的 `fetch`、dispatcher 和 `FormData`，并关闭其内置的 300 秒响应头/响应体计时，只由显式总超时和媒体任务取消控制。不能混用 Node 全局 `FormData` 与另一版本的 Undici `fetch`：这种组合可能把表单发送成纯文本 `[object FormData]`，导致模型名和文件均未传到上游。图片编辑、OpenAI 视频和音频转写共用已验证的 multipart 客户端。
- 图片或视频生成超时只表示后台任务停止等待，不能证明上游任务已经停止。错误会明确提示上游状态未知且可能继续计费；停止当前聊天回复不会取消已经提交的媒体任务，只有显式的媒体任务取消操作会中止本地连接，而且仍不能保证上游停止。上游 HTTP 错误继续显示原始状态和错误内容。内置工具不会因超时、断线或 5xx 自动重复发起收费生成。已经拿到任务 ID 的异步图片或视频接口会继续查询同一个任务，端点自动回退也只发生在明确的 404、405 或 501 上。
- 功能模型请求在本地参数校验、HTTP 配置或任务账本首次写入阶段失败时会明确显示“请求未发送”，不会错误提示可能计费；只有请求已经进入连接或等待响应阶段后中断，才显示上游状态未知。上游已返回媒体但本地落盘失败时单独标记为“上游已完成、保存失败”，避免把磁盘问题误判为上游拒绝。
- RPC 会话的空闲回收只清理真正空闲的会话；后台媒体任务、MCP、Bash 或总结仍在运行时会延后回收，不会因为长任务十分钟没有聊天事件而丢失完成投递。
- 只有旧的 `openai-video-async` 兼容 JSON 协议使用“自动端点”：优先尝试 `/videos`，在明确的 404、405 或 501 时回退 `/videos/generations`，并查询常见任务端点。OpenAI Videos 和 Agnes 使用固定创建、查询及下载路径。查询遇到已失败 / 已取消状态或不可重试的 HTTP 错误时立即报告；排队中的预览 URL 不会被保存成最终视频。查询中的临时网络错误、429 或 5xx 仅重查同一任务，不重新提交生成。
- 文字转语音在本次调用或模型 `defaults` 指定音频格式时发送 `response_format`，不支持的格式会报错；声音按本次调用、已保存音色、协议必需的 `alloy` 顺序选择。语音转文字默认不额外发送 `response_format`，语言和词汇提示由本次工具调用或模型 `defaults` 提供。旧接口需要的格式参数只作为内部协议兼容信息保留，不再提供表单开关。
- Embedding 默认只发送 `model` 和 `input`；只有显式配置了 `dimensions` 时才会附加该参数。
- MemPalace 长期记忆插件当前不使用这里的 Embedding 能力模型；它使用 MemPalace 自己的本地 ONNX embedding 配置，见 `memory.md`。
- Skill 只描述“生成图片”“生成视频”“转写音频”“朗读这段文字”这类自然意图，不写死底层 API。

能力模型执行层分三层：

- 能力描述层：协议定义请求字段，官方文档支持的精确模型目录进一步声明参数枚举、范围和参考图数量。工具 Schema 与执行校验共享 `app/shared/media-capabilities.ts`，不按模型名称子串猜能力，也不把普通 `/models` ID 列表当作完整能力目录。未知模型使用协议规则，未知的模型限制以原始上游错误为准。

- 公共输入/输出层：负责项目文件路径解析、参考图片预处理、输出文件落盘、常见 URL/data URL/base64 结果解析。这一层不绑定具体 provider。
- Provider adapter 层：负责把公共请求映射到具体协议，例如 OpenAI-compatible Images、OpenAI edits multipart、Google Gemini `contents.parts`。新增 provider 时应新增或扩展 adapter，不应把 provider 分支散落到工具入口、UI 或 Skill 文档里。
- 能力模型配置页只展示核心已注册执行器的协议，保存时服务端会再次校验。模型 ID 不参与协议分支：所有遵循同一协议的模型共用同一 adapter；新增同协议模型只需配置，新增协议才需要注册 adapter。尚未实现执行器的 `plugin-provider`、`custom-http` 或其它占位值不能保存成可运行模型，避免出现“配置成功但调用时才失败”。
- 图片和视频生成超过快速返回窗口后会转入后台任务。任务完成时系统通过一次 completion event 写回原会话并唤醒 Agent 继续原请求，不由前端或 Agent 轮询；显式 `status` 查询仍在运行时会结束当前回合以阻止轮询，查到终态时则允许 Agent 直接继续处理结果。

### 媒体协议与附件

同一个供应商提供的媒体模型可能使用不同请求格式，不能因为地址带 `/v1` 或标注 OpenAI-compatible 就共用请求。选择模型时应先核对上游文档，再选择 `api`：

| `api` | 创建与图片输入 | 视频结果查询 |
| --- | --- | --- |
| `openai-images` | 无参考图：JSON `/images/generations`；有参考图：multipart `/images/edits`，单图 `image`、多图 `image[]` | 不适用 |
| `agnes-images` | JSON `/images/generations`；参考图放在 `extra_body.image` 数组，支持 URL / Data URI | 不适用 |
| `google-generative-ai` | `generateContent` 的 `contents.parts`，本地图片为 `inlineData` | 不适用 |
| `openai-video-async` | 旧版兼容 JSON，参考图放在 `image`；沿用已配置的创建端点策略 | 常见 `videos` / `videos/generations` / `tasks` 路径；不猜测 Agnes 查询地址 |
| `openai-videos` | 固定 multipart `/videos`；首帧文件放在 `input_reference`，不支持独立风格参考图或尾帧 | 创建响应 `id` → `/videos/{id}` → 完成后鉴权下载 `/videos/{id}/content` |
| `agnes-video-async` | 固定 JSON `/videos`；文字为 `mode=text`，参考图为 `mode=reference` + `images`，首尾帧为 `mode=keyframe` + `first_frame` / `last_frame` | 创建响应 **`video_id`** → 根路径 `/agnesapi?video_id=...&model_name=配置的模型ID`，完成后下载 `url` |

`task_id` 或 `id` 不能替代 Agnes 的 `video_id`。缺少正确 ID 时立即报告协议错误，不尝试其它查询方式。已有的 `openai-images` 和 `openai-video-async` 配置继续保持原来的协议含义；不会按供应商名或模型 ID 自动迁移或切换模型。同协议的新模型只需配置；新增不同协议需要注册执行器。

### 统一供应商连接

“供应商与聊天模型”管理地址、密钥与供应商类型，聊天和功能模型共用此连接。供应商可仅包含功能模型，无需添加占位聊天模型。供应商模板自动填入聊天协议和推荐的功能接口；功能模型选择供应商、模型 ID 后即可保存。与调用无关的显示名称可选。

供应商模板元数据保存于 `pinory.providerProfiles`，聊天仍使用 Pi 的协议适配层。功能模型用 `protocolMode: "auto"` 跟随供应商推荐，手动选择协议则保存为 `manual`。旧配置保持原有显式协议；读取旧配置不改变其密钥或接口。供应商改名会同步更新功能模型引用与默认模型键。功能模型不复制继承的密钥 / 地址；“高级连接与协议”允许单独覆盖。

国内模板包括 DeepSeek、百炼国内 / 国际、Kimi / Kimi Code、MiniMax 国内 / 国际、智谱普通 API / Coding Plan、火山方舟、硅基流动、腾讯混元和百度千帆。多个供应商复用同一线缆协议，不为每个品牌重复开发聊天适配器。编程专用套餐只推荐聊天接口，不推断其密钥可以调用图片、视频等服务。

百炼的聊天兼容路径与多模态路径、MiniMax 的 Anthropic 聊天路径与语音 `/v1` 路径由同一模板分别解析。供应商填入自定义代理地址时，使用代理地址，不将其凭证发送给厂商预设主机。工作空间专属端点可在供应商地址或功能模型高级设置中填写。

常用参数直接显示，其余参数收在“更多参数”中。字段和允许值来源于当前协议、模型目录与手工收窄声明；未填写的字段保留上游默认值。DeepInfra / 硅基流动的文字生图使用标准 Images API 加能力声明，不作为新协议展示。

#### OpenAI 图片的两条调用路径

| 选择 | 模型 ID | 请求方式 |
| --- | --- | --- |
| Images API（默认推荐） | 图片模型，如 `gpt-image-1.5` | `/images/generations` 或 multipart `/images/edits` |
| Responses · 图片工具（高级选择） | 支持图片工具的聊天模型 | `/responses`，强制使用 `image_generation` 工具，解析 `image_generation_call.result` |

Responses 中“图片工具模型 ID”是工具自身的图片模型，位于“更多参数”中，留空沿用服务默认。两条接口均支持参考图片；是否能使用取决于所选模型和服务。Responses 不会把纯文字回答当成图片，也不会因为未生成图片而重新提交。OpenAI 的聊天协议选择与功能模型的图片接口相互独立，供应商连接与鉴权共用。

#### 国内原生图片 / 视频接口

| 协议 | 适配内容 |
| --- | --- |
| `dashscope-images` | 百炼多模态 `messages/content`、尺寸、种子、数量、负面提示词与参考图 |
| `dashscope-images-async` | 百炼文生图异步任务、`X-DashScope-Async` 与 `/tasks/{id}` |
| `dashscope-videos` | 通义万相视频任务、文生视频 / 首帧图生视频、时长 / 分辨率 / 音频 |
| `volcengine-images` | 方舟 Images JSON、单图 / 多图参考、尺寸、种子与水印 |
| `volcengine-videos` | 方舟 `/contents/generations/tasks`、参考图或首尾帧角色、任务状态与结果下载 |
| `zhipu-images` | 智谱同步 Images、尺寸与水印 |
| `zhipu-videos` | 智谱异步视频与 `/async-result/{id}`、首帧、音频、质量与时长 |

模型声明决定具体输入模式；参考图与首尾帧模式分别使用，不混用。百炼文生图 / 图生视频模型 ID 不自动替换。原生接口保留任务 ID，一次提交后仅查询同一任务，总超时和取消作用于整个调用。目录为便于选型的已知型号列表，不表示账户已获模型权限；方舟模型 / 推理接入点 ID 可手工填写。新型号未声明的模型限制交给上游校验。

腾讯云签名类多模态接口、百度旧版凭证交换接口、百炼原生实时语音、豆包实时语音等独立协议尚未接入；此处对应模板只声明已适配功能。兼容聊天模板不等同于覆盖厂商全部产品。

### 参数设置

#### 供应商协议与参数目录

协议、字段和模型限制由各适配器与共享能力声明共同维护。FAL 的 25 个图片模型与 20 个视频系列、OpenRouter 的精确模型声明、Krea 的三种模型由源码导入，UI、工具 Schema、校验和请求共用这些声明。目录更新脚本为 `scripts/import-provider-media-catalog.py <参考源码目录>`；更新目录时也应核对相应请求构造是否变化。

| 类别 | 新增协议 | 请求格式 |
| --- | --- | --- |
| 图片 | `openai-images` | 标准 Images API；是否支持参考图由模型 / 供应商能力声明控制 |
| 图片 | `openrouter-images` | 专用 Images API 的 `resolution` / `aspect_ratio` / `input_references` |
| 图片 | `openrouter-image-chat` | OpenRouter / Nous `/chat/completions` 的图文消息、`modalities`、`image_config`，解析 `message.images` |
| 图片 | `fal-images` | 模型专用创建 / 编辑路径、字段白名单、队列任务，`Authorization: Key` |
| 图片 | `xai-images` | JSON `/images/generations` / `/images/edits`；编辑使用 `image` 或 `images` 对象 |
| 图片 | `krea-images` | `/generate/image/krea/krea-2/{型号}` → `/jobs/{job_id}`，带 strength 的风格参考对象 |
| 视频 | `openai-videos-json` | DeepInfra JSON `/videos` 的 `size` / `seconds` / `image_url` / `negative_prompt` / `seed` |
| 视频 | `openrouter-videos` | `/videos` 的 `duration` / `resolution` / `frame_images` / `input_references` → `/videos/{id}` → 鉴权 `/content` |
| 视频 | `fal-videos` | 各系列独立路径；保留时长整数 / 字符串 / 秒后缀、音频字段差异、必填常量和图片模式删字段规则 |
| 视频 | `xai-videos` | `/videos/generations` → `/videos/{request_id}`，`done` 响应返回视频 URL |
| 语音 | `elevenlabs-speech` | `/text-to-speech/{voice_id}`，`xi-api-key`，MP3 / Opus |
| 语音 | `xai-speech` | `/tts` 的 `voice_id` / `language`、嵌套音频输出参数 |
| 语音 | `minimax-speech` | `/t2a_v2` 的 `voice_setting` / `audio_setting`，解码十六进制音频并检查 API 状态码 |
| 语音 | `minimax-speech-legacy` | 旧 `/text_to_speech`，直接读取音频 |
| 语音 | `mistral-speech` | `/audio/speech` 的 `voice_id`，解码 JSON `audio_data` |
| 语音 | `google-speech` | Gemini AUDIO / speechConfig，24kHz 单声道 PCM 保存为 WAV / PCM |
| 转写 | `mistral-transcriptions` | `/audio/transcriptions` multipart |
| 转写 | `xai-transcriptions` | `/stt` 的语言、说话人区分和格式化参数，不发送模型和词汇提示 |
| 转写 | `elevenlabs-transcriptions` | `/speech-to-text` 的 `model_id` / `language_code` / `diarize` / `tag_audio_events` |

已有 OpenAI-compatible Speech 支持语速、配音指令以及兼容服务的 `lang_code` / `consent_attestation`，DeepInfra 共用此协议。Groq / DeepInfra 共用 OpenAI-compatible Transcriptions；支持文本或 JSON 响应，`gpt-transcribe` 的语言提示发送为 `languages` 数组。原有 Agnes、Google 及兼容协议继续保留。

“默认参数”按所选协议和模型显示：背景、压缩率、种子、图片数量、创意程度、放大、负面提示词、视频音频、语速、配音指令和服务专用语音参数均直接在设置页填写。FAL 的推理步数、引导强度、联网搜索、安全检查等原生参数分别使用数值、文本或开关控件；颜色列表、Krea 风格 / 情绪板等数组或对象使用各自字段内的 JSON 输入。布尔值 `false`、数值 `0` 和小数不会作为空值丢失。支持多图的协议保存并展示全部返回图片，任务账本也保留全部附件。

FAL API 地址填 `https://queue.fal.run`，Krea 为 `https://api.krea.ai`，ElevenLabs 为 `https://api.elevenlabs.io/v1`，其它服务通常为相应 `/v1` 地址。“拉取模型”对 FAL / Krea 使用内置目录；OpenRouter 分别读取 `/images/models`、`/videos/models` 和 Chat 图片目录，无法读取专用目录时明确显示内置目录。拉取到的视频参数和首尾帧声明保存在模型的 `catalog` 中，设置页与执行校验共用。生成前也会刷新 OpenRouter 视频能力，按地址 / 凭证缓存五分钟。

音色留空采用各供应商适配器 的默认音色，例如 OpenAI `alloy`、xAI `eve`、Gemini `Kore`。FAL 使用模型目录声明的默认请求参数，例如对应模型的 medium 质量；已保存或本次指定的参数优先。放大默认关闭，开启会增加请求和费用。不会自动更换模型或重试生成请求，继续保留用户明确选择的模型和原始上游错误。

此表覆盖 API provider。Edge、本地 Whisper / Kokoro / NeuTTS、命令式 provider、Nous 托管登录及 OpenAI Codex 专用 OAuth 流程尚未接入功能模型表单。Gemini 的其它音频容器转换尚未提供。

#### 参数保存

功能模型表单保留供应商、模型 ID、名称、协议、地址、密钥、默认模型和超时；工具启用仍按项目设置。地址与密钥留空时继承供应商，超时以秒显示、以毫秒保存。Embedding 单独保留向量维度，留空使用上游默认；已有知识库索引应保持原有维度。

功能模型设置页直接提供“默认参数”：图片可设置当前模型支持的尺寸 / 分辨率、比例、质量和格式；视频可设置分辨率、比例和时长；文字转语音可设置音色和音频格式，支持自定义音色 ID；语音转文字可设置识别语言和转写词汇提示，语言留空自动识别。已知可选值和范围沿用执行层的协议与模型能力规则，未知模型支持的自由字段允许直接输入。切换模型后不再支持的已保存参数仍可查看或清空，生成时会忽略；页面支持逐项清空和“清空默认参数”。所有偏好统一保存在该功能模型的可选 `defaults` 中，设置其它字段时会保留已有偏好，无需手动编辑配置文件。音色未设置时，当前 OpenAI-compatible Speech 协议使用必需的 `alloy`；语音格式未设置时不强制发送格式字段。

`userdata/.pi/models.json` 中对应 `pinory.capabilityModels.<类别>.models[]` 的可选配置如下：

| 类别 | `defaults` 可用字段 |
| --- | --- |
| `imageGeneration` | `size`、`aspectRatio`、`quality`、`format`、`background`、`outputCompression`、`seed`、`count`、`creativity`、`upscale`、`nativeParameters` |
| `videoGeneration` | `size`、`aspectRatio`、`durationSeconds`、`seed`、`negativePrompt`、`audio` |
| `textToSpeech` | `voice`、`format`、`speed`、`instructions`、`language`、`consentAttestation`、`sampleRate`、`bitRate`、`optimizeStreamingLatency`、`textNormalization`、`volume`、`pitch`、`emotion`、`groupId` |
| `speechToText` | `language`、`prompt`、`diarize`、`tagAudioEvents`、`textNormalization` |

例如图片模型可设置 `"defaults": { "size": "2K", "format": "png" }`，语音模型可设置 `"defaults": { "voice": "custom-voice" }`。字段含义仍受所选协议与模型能力约束；不会把这些偏好当成模型能力限制，也不会根据模型目录自动创建默认参数。非法类型、未知字段及不属于当前功能类别的参数在保存前拒绝。

每次调用的规则：

1. Agent 只传用户本次明确要求的生成参数；执行入口按“本次调用参数 → 模型已保存偏好 → 上游默认”合并。空白可选参数视为未指定，允许保存或清空默认偏好。
2. 合并后仍未指定的可选参数省略；确实必填的协议参数才由输入推导或补有依据的默认值。合并发生在协议适配与任务去重之前，适配器不会再次补回已被本次要求覆盖的默认比例或尺寸。
3. 按能力声明与共用适配机制处理已填参数：时长先转换为整数秒，再限制到支持范围或选择最近的支持档位；分辨率和比例选择最近的支持值。协议 / 模型不接受的字段或无法识别的枚举省略，沿用上游默认。尺寸与比例组合限制由能力声明描述，优先选择能满足指定比例的尺寸。适配说明与最终参数随本次工具结果返回，Agent 应告知用户实际调整。不自动更换模型；错误类型、输入用途不支持或参考图数量超限仍在提交前报错。
4. URL / Base64 返回方式属于传输协议；PNG / JPEG / WebP、MP3 / WAV 等属于用户要求的文件格式，只有对应协议支持时才发送。
5. 所有适配后的媒体参数参与任务去重，包括零值、明确关闭的开关及原生参数；本次调用的原生参数逐项覆盖已保存原生参数。实际提交规格相同的在途请求合并为同一个任务。

模型配置只使用当前结构；读取不执行旧字段转换、目录搬迁或自动备份。代码和文档通过 Git 管理版本。

协议兼容信息和真实能力限制放在内部结构中，供适配器及开发者维护，普通设置页不提供技术开关：

| 内部结构 | 用途 |
| --- | --- |
| `capabilities` | 模型的 `operations`、`maxInputImages`、`parameters` 规则；只能收窄协议与已知模型目录支持的范围。`size.numericValues` 可描述特殊分辨率档位，`size.aspectRatios` 可描述尺寸与比例组合限制 |
| `catalog` | 从上游媒体目录拉取的参数、图片数量及首尾帧支持声明 |
| `transport` | 必要的旧接口返回格式、附件编码、端点兼容信息；新配置按所选协议工作 |
| `limits` | 输入总字节数、预处理边长和单图像素预算 |

能力、传输和资源预算分别声明在 `capabilities`、`transport`、`limits` 中。未修改模型时保留已有声明；通过设置页切换模型 ID、协议或供应商时清除旧模型的内部覆盖，重新按所选协议和目录工作。自定义接口需开发者根据明确文档维护声明，新增不同协议仍需注册适配器。

参数适配是共用机制，不根据供应商名称或模型名片段推测限制。协议描述可发送的字段及编码方式，精确模型目录或内部能力声明描述档位与范围；未知模型沿用协议契约，没有已知限制的字段交给上游验证。新增同协议模型无需增加归一化分支。工具 Schema 保留可用字段并说明输出范围，允许传入用户原始要求，由执行层统一适配，避免 Schema 提前阻断越界请求。未填比例、分辨率、时长不会因模型目录存在支持值而自动选择第一个值；只有协议明确必填的字段才由该协议适配器补齐。

本地附件可用于支持文件上传或 Data URI 的协议，不需要一律上传到公网。对于只接受公开 URL 的上游，Pinory 不会把本地路径或自己的 `/api/files` 地址当作可访问媒体 URL，也不会自动把用户附件上传到外部图床。

生成图片通过无需鉴权的 URL 下载时，任务账本会记录原始 URL、已知有效期和内容哈希；需要供应商鉴权才能下载的地址不会被记录为可复用的公开来源。在同一会话里再次引用这个项目文件时，只有文件仍与下载内容一致、准备后内容也未变化且已知有效期未过，才复用来源 URL。文件被修改、预处理降采样、URL 已过期或旧任务没有来源记录时，不会复用。未知有效期不代表 URL 永久有效；上游拒绝 URL 后保留其原始错误，不自动改格式或重提生成。Agnes 图片适配器默认使用 URL 返回方式；其它协议按各自返回格式工作。

Agnes 接入以官方文档为准：

- [Agnes Image 2.5 Flash](https://wiki.agnes-ai.com/en/docs/agnes-image-25-flash)：参考图放在 `extra_body.image`，明确支持公开 URL 和 Data URI。返回格式使用 `extra_body.response_format`；顶层 `response_format` 会在本地拒绝，避免发送无效请求。
- [Agnes Video 2.5](https://wiki.agnes-ai.com/en/docs/agnes-video-25) 和 [Video 2.5 Flash](https://wiki.agnes-ai.com/en/docs/agnes-video-25-flash)：媒体 URL 必须被服务公开访问且保持到任务结束。文档未承诺视频 Data URI 支持，默认使用 URL；已确认支持 Base64 的自定义接口可由开发者维护内部传输声明。此前两次 Flash Data URI 实测均在创建阶段返回 `503 video_queue_full`，尚不能据此认定它接受或拒绝 Base64。
- Flash 与普通视频共用 `agnes-video-async`，精确模型目录声明差异：Flash 只支持 `720P`、最多 5 张图片；普通版本支持 `720P` / `1080P` / `1K` / `2K`、最多 8 张图片。时长为 4–12 秒。本次调用和模型偏好均未指定的视频规格不发送；显式要求 Flash 输出 1080P 会按能力声明适配为 720P 并返回说明。当前工具不提供 Agnes 音频 / 视频参考参数。
- 截至 2026-09-30，[官方价格表](https://wiki.agnes-ai.com/en/docs/pricing)标注 `agnes-image-2.5-flash` 当前免费、`agnes-video-2.5-flash` 限时免费，`agnes-video-2.5` 收费。价格与账户权益以平台最新公告和账单为准，免费状态不会写入核心路由逻辑。

测试使用隔离的临时用户目录和本地 HTTP 服务验证 multipart 的 Content-Type、模型字段和文件字节，以及 JSON 字段、创建 / 查询 / 下载流程、来源 URL 的持久化与失效。它能证明本地请求符合协议，不能代替每个供应商的实际上游验收；不为验证自动重复提交生成。

在 Skill 里：

- 纯 `SKILL.md` 只能给 Agent 行为说明，不能单独调用图片、视频、语音或 embedding 接口。
- Skill 如果要使用能力模型，应配合插件提供的工具、MCP 或 Server API；Skill 文档只负责告诉 Agent 什么时候调用这些工具。
- 插件附带 Skill 应写清楚工具用途、输入要求和输出格式，但不要把模型 API Key 或固定模型 ID 写死在 Skill 里。

在插件里：

- 插件配置字段通过 `uiHints.<field>.modelKind` 让配置界面显示对应模型列表；这个下拉显示全局已配置的能力模型，不受当前项目内置工具开关影响。
- 插件运行时读取自己的配置值，例如 `provider/model`，再按 `models.json` 里的 `pinory.capabilityModels.<kind>` 找到对应能力模型。
- OpenClaw 插件的 `contracts` 在导入时保存到 `plugin.json.contracts`，用于声明插件提供或需要的能力；这只是静态声明，不会自动运行 OpenClaw provider runtime。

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

模型管理器“高级设置”中的“严格工具参数（可选）”按实际 API 控制 Pi 的 strict 工具兼容字段：OpenAI/Google 写入 `compat.supportsStrictMode`，Anthropic 写入 `compat.supportsStrictTools`。默认关闭，因为接口兼容不代表代理会接受 JSON Schema strict 工具；只有模型和代理都经过验证后才启用。

启用后，Pinory 自有且 Schema 固定的 `turn_plan`、图片/视频/语音能力工具和延迟工具搜索使用 `strict: prefer`。支持约束采样的模型会约束工具参数，不支持时由 Pi 回退到普通工具调用。动态 MCP 工具保持上游 Schema 原样，不自动启用；Pinory 不使用 `strict: require` 或 Grammar。

这个开关不会强制 Agent 填写工具原本的可选参数，也不改变工具默认值。它主要减少参数类型、字段名和结构错误，不直接减少发送的工具 Schema Token。

启用开关后点击模型“测试”，Pinory 会使用同一套 Pi API 适配器发送一条 `strict: prefer` 工具请求。测试通过表示当前模型和代理接受该请求；测试不会保存配置、创建 Agent session 或写入聊天历史。

供应商页直接展示类型、可选显示名称、API 地址、API Key、供应商标识和默认聊天接口。供应商标识是模型引用使用的稳定键，显示名称是可自由修改的界面标签；新增连接自动生成不冲突的标识。功能模型和聊天模型复用同一连接。

模型页直接展示模型 ID、名称、聊天接口、API 地址、上下文窗口和最大输出 Token。单模型接口及地址可以覆盖供应商设置，也可以留空继承。

鉴权、消息角色、输出长度字段、会话标识、思考参数格式由协议适配器自动处理，识别供应商类型和实际模型。MiniMax 的 Anthropic 接口自动发送 Bearer，原生 Anthropic 使用 x-api-key；Kimi Code 自动携带应用 User-Agent。国内 Chat Completions 使用对应的输出字段和思考格式。明确的模型或供应商兼容配置优先，自动默认仅在运行时组合，不写回旧文件。

特殊代理的覆盖项集中放在“高级设置”：供应商鉴权、供应商消息角色、模型消息角色、思考格式、会话标识、提示词缓存、输出长度字段、严格工具参数和等级映射。供应商覆盖会影响其下全部模型；模型消息角色可再次覆盖供应商。角色选择“自动”会清除对应手动覆盖。旧客户端未提交角色选项时保留原配置。

功能模型的技术兼容参数由协议适配器和内部能力描述管理，见上方“参数设置与配置迁移”。

## 思考等级

聊天输入框展示当前模型可用的思考等级。默认由供应商、接口和模型匹配：Qwen 开关型模型显示“关闭 / 开启”，DeepSeek V4、GLM 5.2 / 5.3、OpenAI GPT 系列按声明显示实际等级；未知服务沿用普通协议等级，额外等级需要声明。已有显式 thinkingLevelMap 优先。格式适配负责将思考选择转换为 enable_thinking、thinking 或 reasoning_effort 等真实请求字段。

模型配置里只负责声明：

- 是否支持思考。
- 特殊接口需要的思考兼容格式覆盖（可选）。
- 特殊接口需要的思考等级映射覆盖（可选）。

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

UI 默认选择“自动（按接口和模型）”。特殊代理可手动选择“使用 system”或“使用 developer”，模型覆盖优先于供应商覆盖。

新接口如果误设为不发送 developer role，通常只是少用一个 role 类型，不会阻止聊天，但可能影响提示词分层效果。

## 模型价格

文本模型可以在模型卡片中填写价格，单位是美元 / 1M Token：输入、输出、缓存读取、缓存写入。Pi 内置模型目录已有价格时会随模型配置显示；供应商的通用 `/v1/models` 接口通常只返回模型 ID，不会返回可靠价格，因此自定义中转模型应以供应商价格表为准手工填写。

四项都留空表示没有价格覆盖。只填写部分价格时，保存会将其它空项按 `0` 写入，因为 Pi 的模型 `cost` 需要完整的一组费率。已有配置中的长上下文 `tiers` 会继续保留。

## maxTokensField

`maxTokensField` 控制最大输出 token 使用哪个请求字段：

- `max_completion_tokens`：新式 OpenAI Chat Completions；Responses 使用其适配器的 max_output_tokens。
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
- 启用“严格工具参数”时，上游接受 strict 工具定义。

测试请求最多等待 30 秒，直接显示上游状态和错误。测试通过不等于长聊天一定稳定，长聊天还受流式、工具调用、上下文、思考格式影响。

原生多模态字段核对来源：[百炼 Qwen 图片 API](https://www.alibabacloud.com/help/en/model-studio/qwen-image-api)、[百炼视频 API](https://www.alibabacloud.com/help/en/model-studio/text-to-video-api-reference)、[智谱 API 文档](https://docs.bigmodel.cn/llms.txt)。Responses 图片工具请求以项目已安装的 OpenAI SDK 类型声明核对；本次官方 OpenAI 文档页面请求返回 403，未以网页抓取作为当前版本证明。原生接口均使用本地 HTTP fixture 验证请求和响应契约，未发送真实付费生成请求。

## 工具调用错误与会话恢复

聊天模型先返回工具名称、调用 ID 和参数，Agent 才执行工具。图片工具也是如此：聊天模型发起 `image_generate` 后，才会调用独立的生图模型。缺少工具名称或调用 ID 表示聊天工具响应无效，不能据此判断生图服务故障。

所有会话（包括 App 发起的后台会话）使用同一模型流检查。工具响应完成后若缺少 ID、名称、JSON 对象参数，或同一回复内调用 ID 重复，本轮工具不执行，并报告具体模型响应错误。流式响应尚未完成时允许这些字段逐步填充；宿主不会猜测工具名称、编造 ID 或自动重发生成请求。

历史里的无效调用及无法匹配的工具结果可能使后续请求报 `missing field tool_call_id`。Pinory 在发送模型上下文时移除无效调用的协议字段，将无法匹配的结果作为注明来源的历史上下文保留；正常工具调用与结果保留配对。原始会话记录不被改写。加载修正后的服务后，可以在原会话继续重试，无需删除会话。

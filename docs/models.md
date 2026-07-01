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

Web 输入框新建会话会显式使用当前下拉选择的模型。微信、飞书等 channel 后台回复不读取 Web 当前下拉选择；未配置 channel 模型时，使用 PiAgentUI 项目会话默认模型，也就是 `userdata\.pi\settings.json` 里的 `defaultProvider` / `defaultModel`。channel 回复 worker 会按对应项目 cwd 启动同一套 PiAgentUI 会话核心，因此项目提示词、插件、Skill、MCP 和目录限制都与 Web 项目会话一致；worker 不常驻预热，外部消息进入时按需启动，插件停用、项目关闭或保存并重载时退出。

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
- 拉取模型：从供应商接口读取模型列表。
- 保存并重载：写入配置并销毁当前运行 session，下次按新配置启动。

聊天输入框和插件配置里的模型选择项，模型名右侧优先显示供应商 `displayName`；未配置时才显示 Provider ID。

拉取模型后，结果应该显示在供应商页面下方供勾选。已存在于左侧模型列表的模型默认勾选；取消勾选并保存后才移除。

手动添加且拉取不到的模型不强制显示在拉取结果里。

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
```

`input` 用来声明模型实际支持的输入类型。普通文本模型只写 `text`；只有确认 provider 和上游模型都支持图片时才加入 `image`。OpenAI 兼容接口不等于一定支持图片，如果上游返回 `unknown variant image_url` 或类似错误，应取消该模型的“支持图像输入”。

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
```

`自动` 表示沿用默认设置，不做智能判断。

## 思考兼容格式

可选：

```text
默认
DeepSeek
OpenRouter
Qwen
Together
```

这是底层请求格式兼容项。普通用户不需要频繁调整。

## developer role 兼容

`supportsDeveloperRole` 用于兼容不支持 developer role 的旧式 OpenAI 兼容接口。

UI 文案应尽量轻：

```text
兼容旧接口：不发送 developer role
```

默认不勾选。只有遇到 provider 报 developer role 不支持时才启用。

新接口如果误设为不发送 developer role，通常只是少用一个 role 类型，不会阻止聊天，但可能影响提示词分层效果。

## maxTokensField

`maxTokensField` 控制最大输出 token 使用哪个请求字段：

- `max_completion_tokens`：新式 OpenAI/Responses 风格。
- `max_tokens`：旧式或部分兼容接口。

普通用户不应被迫理解这个字段。UI 可以作为高级项保留，保存时不应丢失已有隐藏字段。

## 保存规则

保存模型配置时，不要无意义清空界面未展示的兼容字段。

如果删除或重命名模型，旧模型对应的隐藏字段自然随模型项删除；这是可接受的。

## 测试

模型测试用于快速确认：

- baseUrl 可访问。
- API key 可用。
- 模型 id 可用。
- provider 返回格式能被解析。

测试通过不等于长聊天一定稳定，长聊天还受流式、工具调用、上下文、思考格式影响。

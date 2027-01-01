# Model and media API reference

**English** · [简体中文](models.zh-CN.md)

Configure usable providers and model IDs in `models.json`. Choose chat or a specific media/embedding purpose under [model settings](model-configuration.md). A capability model can use the provider connection or its own endpoint. Keep credentials outside prompts, model results and application logs. A model ID or display name is not proof that a provider supports a particular endpoint.

For a default installation, `userdata/.pi/models.json` holds global model definitions, `<project>/.pi/models.json` holds project definitions, and `settings.json` holds `defaultProvider` and `defaultModel`. Chat models belong in `providers`; non-chat models belong in `pinory.capabilityModels`. Supported purpose groups include `embedding`, `imageGeneration`, `videoGeneration`, `textToSpeech` and `speechToText`. Registering a speech model as a chat model will not make it usable as a speech tool.

Enter credentials in model settings, not in project or system resource files. On upgrade, Pinory moves supported legacy keys, authentication headers and project Pi logins into its private host state without leaving a plaintext migration backup in the project. Global native Pi logins remain in the host's `.pi/auth.json`. Back up the private host state separately from the project, with access restricted to the host administrator.

An existing conversation retains its model context when opened. **Edit from here** restores the earlier messages without restoring their model or thinking level. Sending uses the model and thinking setting then selected in the composer, even if the user switches views or image preprocessing finishes later. Channel replies use the channel's bound Agent and session rather than the current web dropdown. WeChat and Feishu can specify primary and fallback models in `wechat.model.primary`, `wechat.model.fallbacks`, `feishu.model.primary` and `feishu.model.fallbacks`, using `provider/model` or `provider/model:high`.

Set capabilities according to the actual service: input types, reasoning, tool support, token limits, protocol and any required compatibility options. Use the configured token-limit field for the endpoint; `maxTokensField` controls the request field where applicable. Strict tool schemas, reasoning fields, developer-role handling and session identifiers are provider-specific. Changing spelling cannot give an endpoint a capability it lacks.

Chat `contextWindow` includes input and output. A separately configured `inputTokenLimit` expresses user policy rather than physical capacity. Provider pricing is metadata for usage estimates, not authorization to call the service. A classifier or separate media model may incur additional usage. See [routing](model-routing.md).

When testing, exercise the capability actually needed with a small real request. Distinguish authentication, unsupported model or endpoint, schema rejection, transient network failure and an incomplete tool turn. Resume the original conversation or repair its tool result as supported; don't replay a side-effecting request solely because the UI lost its connection.

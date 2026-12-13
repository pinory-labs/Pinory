# Configure providers and models

**English** · [简体中文](model-configuration.zh-CN.md)

After **Fetch models**, choose a type beside a model ID to open its settings. For a batch, check the IDs, choose their shared type and click **Add selected models**. To correct an existing entry, open its details and change **Model type**. The ID and display name stay with the model; check the new type’s protocol and parameters before saving. Changes take effect with **Save settings**. Fetching again leaves configured types alone.

Saving a type change removes the entry from its previous type in the selected scope. If the same provider and model ID already exist in the destination type, that entry keeps its settings. The provider’s fetched catalog can still list the ID.

Open model settings and select a provider. Manage chat, image, video, speech and embedding models under the same provider when they share a connection. Use an independent connection for a capability model with its own endpoint or no provider reference. Test the intended capability; a successful chat request does not establish image, tool or speech support.

The tool test checks that the model returns the requested call and arguments without executing the tool. It requests up to 512 output tokens, subject to the saved model's limit. If the output is truncated before a valid call arrives, the result is inconclusive. This test does not change the chat output limit or verify which tools were sent in a particular conversation.

Distinguish the provider connection, model ID and intended use. Keep the provider's actual protocol and model identifier. Use supported reasoning levels and compatibility fields, not a guessed provider feature. When an Agent inherits the project default, set a usable chat model for the project; capture the requested identity when starting work.

**Strict tool parameters** controls whether this model may enforce a tool's argument schema during generation. With the option off, tools that prefer strict parameters still work with ordinary function calling. A tool that requires strict parameters reports an error before sending the request. Local argument validation still applies. Each model inherits its provider's setting unless it has its own value. Changing the setting for one model in a project leaves other models and projects on their existing settings. Choose the thinking level separately in chat.

`contextWindow` is the model's physical context window, including input and output. An optional user input limit is stored separately in `pinory.chatModelPreferences[provider][model].inputTokenLimit` in global `models.json`. An empty input limit does not automatically enable one. The transcript rendering budget, model token budget and provider prompt cache measure different things.

After saving, verify the exact connection and model. Check the [model API reference](models.md), [routing](model-routing.md) and [prompt caching](prompt-caching.md).

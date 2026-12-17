# Configure providers and models

**English** · [简体中文](model-configuration.zh-CN.md)

In the provider's **Model catalog**, click **Fetch models**, check one or more models, then click **Save settings**. New selections default to chat. Choosing another type beside a model also selects it and keeps the catalog open.

**Select results**, **Deselect results** and **Change type** affect only new models in the current search results. Existing models and selections outside the filter stay unchanged. Select a model in the sidebar to edit its settings or change **Model type** later. The model ID and display name carry over. Check the new protocol and parameters before saving.

For a model missing from the catalog, choose its type under **Add model manually** and enter its ID. The provider's **Advanced settings** contain the authentication override and default message role.

Saving a type change removes the entry from its previous type in the selected scope. If the same provider and model ID already exist in the destination type, that entry keeps its settings. The provider’s fetched catalog can still list the ID.

Open model settings and select a provider. Manage chat, image, video, speech and embedding models under the same provider when they share a connection. Use an independent connection for a capability model with its own endpoint or no provider reference. Test the intended capability; a successful chat request does not establish image, tool or speech support.

The tool test checks that the model returns the requested call and arguments without executing the tool. It requests up to 512 output tokens, subject to the saved model's limit. If the output is truncated before a valid call arrives, the result is inconclusive. This test does not change the chat output limit or verify which tools were sent in a particular conversation.

Select **Use global models** to view, use and edit the global providers, chat defaults and feature models. Clear it to use only this project's configuration. The two catalogs are independent. Account models remain available and built-in settings are read-only.

Personal hosts start with global models, even when signed in or linked to a personal account. Hosts managed by an account system start with project settings. Existing independent configurations stay independent. Only projects with full host access can edit global settings. Isolated projects can use them. Tool switches always belong to the current project.

Switching previews the other catalog. Save to apply the change. Switching back to global and confirming removes independent project connections, feature models, routing and their defaults. Account model preferences and tool switches are preserved. Credentials are never copied across scopes.

Distinguish the provider connection, model ID and intended use. Keep the provider's actual protocol and model identifier. Use supported reasoning levels and compatibility fields, not a guessed provider feature. When an Agent inherits the project default, set a usable chat model for the project; capture the requested identity when starting work.

**Strict tool parameters** controls whether this model may enforce a tool's argument schema during generation. With the option off, tools that prefer strict parameters still work with ordinary function calling. A tool that requires strict parameters reports an error before sending the request. Local argument validation still applies. Each model inherits its provider's setting unless it has its own value. Changing the setting for one model in a project leaves other models and projects on their existing settings. Choose the thinking level separately in chat.

`contextWindow` is the model's physical context window, including input and output. An optional user input limit is stored separately in `pinory.chatModelPreferences[provider][model].inputTokenLimit` in the selected scope’s `models.json`. An empty input limit does not automatically enable one. The transcript rendering budget, model token budget and provider prompt cache measure different things.

After saving, verify the exact connection and model. Check the [model API reference](models.md), [routing](model-routing.md) and [prompt caching](prompt-caching.md).

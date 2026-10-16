# Prompt cache keys

Pinory can optionally send a `prompt_cache_key` with chat requests. In the model editor, this is the advanced **Send session cache identifier** setting. It is a provider hint for associating requests; it does not turn the provider's prompt cache on or off. Leaving it unchecked does not prevent automatic cache hits when the provider supports them.

The setting defaults on only for models explicitly marked as supporting prompt cache keys. Unknown or custom services do not receive a key by default. Provider caching rules and cache-hit reporting still apply, so sending a key does not guarantee a cache hit. Cross-session prefix reuse and long retention remain opt-in because they can share cached prefixes between sessions or affect provider charges.

Use **Only this session** when the provider should associate cache requests with one conversation. The generated key is the session ID truncated to the provider's 64-character limit.

Use **Stable prefix** when several sessions use the same provider, model, system prompt, and tool schemas. Pinory hashes only the provider route, model ID, system prompt, and canonically sorted tool schemas. User messages, tool results, and API keys are excluded, so the same prefix can reuse a provider-side cache across sessions. The key has the form `pc_` followed by a SHA-256 digest.

Cross-session prefix reuse is appropriate for a shared, static agent setup. Keep it disabled when the system prompt or tool schema contains per-user or per-tenant data, when sessions must be isolated, or when the provider does not document cross-request prompt caching. Dynamic dates, random IDs, and other changing values in the system prompt intentionally produce a new key.

The model setting is persisted as `compat.promptCacheKeyScope`. Older model configurations omit this field and continue to use the session scope. An explicit request-level `samplingParams.prompt_cache_key` takes precedence over the generated key; `cacheRetention: "none"` suppresses automatic key generation. Actual cache reads are reported by the provider as usage data and may vary by request.

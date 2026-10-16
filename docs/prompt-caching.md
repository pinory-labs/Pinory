# Prompt caching

Pinory can send a provider prompt cache key for configured chat models. The setting is available in the model editor under **Send prompt cache key**.

Use **Current session** when the provider cache must stay isolated to one conversation. The generated key is the session ID truncated to the provider's 64-character limit.

Use **Stable prefix** when several sessions use the same provider, model, system prompt, and tool schemas. Pinory hashes only the provider route, model ID, system prompt, and canonically sorted tool schemas. User messages, tool results, and API keys are excluded, so the same prefix can reuse a provider-side cache across sessions. The key has the form `pc_` followed by a SHA-256 digest.

Stable prefix is appropriate for a shared, static agent setup. Keep it disabled when the system prompt or tool schema contains per-user or per-tenant data, when sessions must be isolated, or when the provider does not document cross-request prompt caching. Dynamic dates, random IDs, and other changing values in the system prompt intentionally produce a new key.

The model setting is persisted as `compat.promptCacheKeyScope`. Older model configurations omit this field and continue to use the session scope. An explicit request-level `samplingParams.prompt_cache_key` takes precedence over the generated key; `cacheRetention: "none"` suppresses automatic key generation.

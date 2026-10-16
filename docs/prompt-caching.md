# Prompt caching

Pinory can send a provider prompt cache key for configured chat models. The setting is available in the model editor under **Prompt caching (recommended)**.

The safe defaults are deliberate: a model that is explicitly marked as supporting prompt cache keys uses a key scoped to the current session; an unknown or custom service keeps the feature off. Cross-session prefix reuse and long retention remain opt-in because they can mix data between sessions or increase cache-write charges.

Use **Only this session (recommended)** when the provider cache must stay isolated to one conversation. The generated key is the session ID truncated to the provider's 64-character limit.

Use **Stable prefix** when several sessions use the same provider, model, system prompt, and tool schemas. Pinory hashes only the provider route, model ID, system prompt, and canonically sorted tool schemas. User messages, tool results, and API keys are excluded, so the same prefix can reuse a provider-side cache across sessions. The key has the form `pc_` followed by a SHA-256 digest.

Cross-session prefix reuse is appropriate for a shared, static agent setup. Keep it disabled when the system prompt or tool schema contains per-user or per-tenant data, when sessions must be isolated, or when the provider does not document cross-request prompt caching. Dynamic dates, random IDs, and other changing values in the system prompt intentionally produce a new key.

The model setting is persisted as `compat.promptCacheKeyScope`. Older model configurations omit this field and continue to use the session scope. An explicit request-level `samplingParams.prompt_cache_key` takes precedence over the generated key; `cacheRetention: "none"` suppresses automatic key generation.

The automated tests verify request construction and key stability; they do not claim a real upstream cache hit. To measure actual savings, compare repeated identical turns with caching off and on, using the same provider, model, URL, system prompt, and tools. Check the returned `cacheRead` and `cacheWrite` usage and the resulting cost. A hit is provider-dependent and can be affected by TTL, upstream routing, dynamic prompt content, and provider cache policy.

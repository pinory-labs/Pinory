# Prompt caching

Pinory follows Pi's native caching behavior. There are no separate model-editor switches for cache identifiers, identifier scope, or retention. Users do not need to determine whether a provider supports `prompt_cache_key`.

Pi chooses request fields according to the protocol, endpoint, compatibility settings, session ID, and its retention defaults. Responses normally includes a session cache key; third-party Completions does not always include one. Providers may cache automatically without a key. Sending a key does not guarantee a hit, and requesting no client cache hints does not universally disable automatic server caching.

Pinory preserves Pi's native compatibility settings, including `supportsLongCacheRetention`, and the existing advanced request parameters. Explicit parameters follow Pi's precedence. Retired Pinory cache settings no longer affect requests and are removed when saving model configuration.

Cache statistics come from provider usage responses, not latency estimates. Pinory records whether the upstream supplied cache statistics alongside each assistant usage record in the session transcript:

- An explicit cached-token count of zero is a reported zero, displayed as `0%` when there are input tokens.
- Missing cache fields display **未提供统计**. A normalized zero alone is not evidence of a cache miss.
- A session or turn with both reported and missing statistics displays **部分统计缺失**, without presenting an exact overall rate.
- Older positive cache counts remain usable evidence; older zeros without provenance remain unknown. No input tokens displays `—`.

Session coverage includes the same entries as Pi's billing totals: assistant and tool-result usage, separate usage entries, compactions, branch summaries, and history outside the current branch. Message pagination does not redefine those totals.

When statistics are complete, the token-weighted hit rate is `cacheRead / (input + cacheRead + cacheWrite)`. Provider omissions can also make total token and cost reports incomplete; Pinory does not invent missing usage or infer charges.

Cache reuse still depends on the provider and a stable request prefix. Changing tool definitions or earlier instructions can reduce reuse. Stable serialized requests can also show different hit rates when an upstream gateway routes to different cache backends; client-side measurements alone cannot establish the gateway's routing behavior.

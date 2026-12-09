# Understand prompt caching

**English** · [简体中文](prompt-caching.zh-CN.md)

Pinory uses Pi's provider-native cache behavior. It does not offer a separate cache-key, duration or scope setting. Users do not need to decide whether the provider supports a parameter called `prompt_cache_key`. A cache read is not a local copy of the answer and does not skip the current model request.

Inspect the usage reported for the actual request: distinguish new input from cached reads, writes and output. A long stable prefix can improve reuse; changing the model, provider, system instructions, tools or the order of context can change what matches. Short or infrequent requests may not benefit. A model that doesn't report useful cache metrics cannot be diagnosed from UI speed alone.

Keep stable shared instructions early and avoid injecting changing, unnecessary text into every prompt. Do not suppress changed project instructions or reuse stale business data to improve a displayed cache percentage. See [prompts](prompts.md) and [model configuration](model-configuration.md).

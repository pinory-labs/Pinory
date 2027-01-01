# Pi runtime integration

**English** · [简体中文](pi-runtime.zh-CN.md)

Pinory pins the Pi 1.9.0 coding Agent, Agent core, AI, MCP and Codemode packages and TypeBox 1.3.27. Pi owns the agent loop, session structures, provider adapters, resource loading and tool ranking. Pinory owns web access, project identity, authorization and extension lifecycle.

Select a real Pi entry point for each capability. Native Pi tools and resources are not automatically Pinory apps or managed background services. A project Agent's ordinary conversation, a delegated assignment and an external Bot run have different identities even when they use the same model runtime. Keep that ownership when constructing prompts and loading tools.

Pinory supplies project model definitions and host-owned credentials to Pi `ModelRuntime`; project-editable files are not Pi credential sources. See [model settings](model-configuration.md) for connection rules.

The host releases idle sessions, connections and workers according to their actual owners. An open page is not by itself a model request. Optional virtual model routing is documented in [model routing](model-routing.md); extension selection, manifests and MCP discovery are in [capability loading](capability-loading.md). See [architecture](architecture.md) for the host boundary.

When resuming a large conversation, Pinory reads old assistant content, tool results and summaries on demand. The original JSONL keeps the full history for branch switching, edits and export. Pi still selects the active context and decides when to summarize. Saving memory does not shorten the model prompt or change its cache key. Content still needed in the active context must be loaded.

After the first Agent resume builds a local index, a matching file revision can resume again without rescanning the full transcript, including after a host restart. Normal Pi writes update the index after the turn or during runtime cleanup. An external edit or an unusable index falls back to the original history. Opening the chat view does not start the Agent or build this runtime index.

An idle Agent runtime for a transcript of at least 16 MiB can be released after two minutes; smaller sessions can stay warm for ten minutes. Checking status does not extend the idle period. Tasks that are still working, queued or awaiting user input are not stopped by idle cleanup, and releasing a runtime does not delete the conversation.

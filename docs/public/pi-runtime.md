# Pi runtime integration

**English** · [简体中文](pi-runtime.zh-CN.md)

Pinory pins the Pi 1.4.0 coding Agent, Agent core, AI, MCP and Codemode packages and TypeBox 1.3.27 in its package and lock files. It reuses Pi's agent loop, session structures, provider adapters and resource loading while the host manages web access, project identity, permissions and extension lifecycle.

Select a real Pi entry point for each capability. Native Pi tools and resources are not automatically Pinory apps or managed background services. A project Agent's ordinary conversation, a delegated assignment and an external Bot run have different identities even when they use the same model runtime. Keep that ownership when constructing prompts and loading tools.

The host releases idle sessions, connections and workers according to their actual owners. An open page is not by itself a model request. Optional virtual model routing is documented in [model routing](model-routing.md); extension selection, manifests and MCP discovery are in [capability loading](capability-loading.md). See [architecture](architecture.md) for the host boundary.

# Which extension APIs can I call?

**English** · [简体中文](extension-api.zh-CN.md)

Start with the caller. A UI iframe, a managed Node backend, an independent HTTP backend and a skill are different execution contexts. Installing a package, selecting a tool, opening a page or receiving a context change does not grant new permissions.

| Caller | Available path |
| --- | --- |
| App page | Use the public UI bridge for host context and supported page actions; call the app's business HTTP endpoints for its data. Check `capabilities()` for optional features. |
| Plugin settings panel | Use the configuration panel protocol and granted operations. A panel is not a main app instance. |
| Managed Node backend | Use the injected `context.pinory` for the APIs available in that execution. Resolve package assets and private storage from the context. |
| Independent process | Use Host API v1 with the instance token and propagate the request context for calls made on behalf of a business request. The HTTP surface is explicitly enumerated. |
| Agent, skill or MCP tool | Run under the calling project's source and permission limits. Do not assume an iframe SDK, an unbound filesystem path or an administrator identity. |

Choose the public operation that covers the task: file access, Agent work, inference, user interaction, activities, managed commands, scheduling or data locking. For exact HTTP method names and arguments, see the [Host API method table](extension-backends.md) and its [OpenAPI schema](schemas/host-api-v1.openapi.json). Some Node helpers have no HTTP equivalent; do not synthesize an endpoint from a JavaScript method name.

For original files in an App page, use [`client.files`](app-platform.md#large-files): `select`, `stat`, `read`, `save` and `saveAs`. `stat` returns authorized metadata only. Full reads use sequential bounded ranges with cumulative progress; the SDK does not cache the complete file. Explicit range reads stay single-request operations.

Use [UI interfaces](app-platform.md) for page-only functions and [background services](extension-background.md) for long-running work. Credentials use the separate [secret provider contract](secrets.md). Backends cannot elevate themselves by supplying a project path, extension ID or principal in a request body.

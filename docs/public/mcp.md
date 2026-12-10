# Connect and use MCP tools

**English** · [简体中文](mcp.zh-CN.md)

Apps and plugins share the `mcp.servers` declaration, discovery and permission model. Prefer static metadata for listings and load detailed tool schemas when a selected operation needs them. A page that only uses business HTTP should not wait for `tools/list`. UI tools on an open app instance use the page bridge and are distinct from backend MCP tools.

Declare the actual transport, entry, command or endpoint and supported protocol. Apps use the supported `2026-07-28` core protocol; the MCP Apps UI handshake negotiates separately. Do not claim a newer protocol on behalf of an older SDK. A managed stdio tool receives the execution target's interpreter and authorized paths. Private data directories are allocated to the package as described in [data scopes](plugin-data-scopes.md).

All managed stdio servers use Pi 1.9. Set `protocolVersion: "2026-07-28"` explicitly for a stateless server. Each invocation keeps its own `_meta`; a request for additional input fails without running the tool again. Pinory's Runner owns the child process. For Streamable HTTP, older protocols use Pi; the pinned stateless protocol uses the official MCP SDK so a new connection can use a cached tool definition to send the right argument headers on its first call. A header mismatch is reported without repeating the call. Connections remain lazy.

Check source permissions both for connecting and invoking. A connection is not a reusable authorization for arbitrary new operations. Propagate cancellation and bounded progress to the caller. A real request or stream keeps its owner alive; heartbeats should not keep an idle service resident forever. Retain the identity and lifetime of the original request across updates.

Use secret references for sensitive inputs. Do not put raw secrets into model-visible tool arguments, logging or errors. Bound output sizes; return a supported file or reference when output is too large for context. After a package update or a changed tool list, rediscover metadata for that source rather than restarting every server. See [capability loading](capability-loading.md) and [backends](extension-backends.md).

# Connect and use MCP tools

**English** · [简体中文](mcp.zh-CN.md)

Apps and plugins share the `mcp.servers` declaration, discovery and permission model. Prefer static metadata for listings and load detailed tool schemas when a selected operation needs them. A page that only uses business HTTP should not wait for `tools/list`. UI tools on an open app instance use the page bridge and are distinct from backend MCP tools.

## Tool schemas load on demand

Use `pinory_search_tools` with a task description, a short name such as `browser_launch`, or a full registered name. If a task search misses in another language, try English keywords for tools whose descriptions are in English. Use `names` with an empty `query` to look up up to six exact short or full names, including names from different services. A unique exact match includes its input schema within the response budget. Short-name collisions list the matching services. A full name never falls back to another service's tool. Large schemas are marked as truncated with a bounded parameter summary.

An empty `query` without `names` lists services. Set `server` to browse or narrow to one service and `offset` to continue a result page. Searching known metadata does not start workers or install dependencies. Pinory only reads a missing catalog when a query identifies its service by name or full tool identifier. A broader search may suggest a service marked `catalog: "pending"`; set `server` to read that catalog instead of assuming the tool is missing.

For a deferred tool, pass the returned full `name` and an `arguments` object to `pinory_call_tool`. Pi validates and executes the actual tool with its normal permission checks. Neither search nor execution adds schemas to the request prefix.

Pinory checks static `tools` and `adapter.tools` input schemas on import, packaging and store upload, without running the extension. For example, if `additionalProperties` is `false` and there are no matching patterns, each `required` field must be allowed by `properties`. When removing schema annotations, keep actual fields such as `properties.title`.

For installed extensions, a detected input schema error skips just that tool during registration, including cached and newly discovered tools. Look for `Skipped invalid tool` in the host log. Fix the named field in the generator and regenerate the manifest, then reload the extension. For a dynamic server, refresh its MCP tool list after correcting the server. Pinory does not invent missing parameters.

Declare the actual transport, entry, command or endpoint and supported protocol. Apps use the supported `2026-07-28` core protocol; the MCP Apps UI handshake negotiates separately. Do not claim a newer protocol on behalf of an older SDK. A managed stdio tool receives the execution target's interpreter and authorized paths. Private data directories are allocated to the package as described in [data scopes](plugin-data-scopes.md).

All managed stdio servers use Pi 1.9. Set `protocolVersion: "2026-07-28"` explicitly for a stateless server. Each invocation keeps its own `_meta`; a request for additional input fails without running the tool again. Pinory's Runner owns the child process. For Streamable HTTP, older protocols use Pi; the pinned stateless protocol uses the official MCP SDK so a new connection can use a cached tool definition to send the right argument headers on its first call. A header mismatch is reported without repeating the call. Connections remain lazy.

Check source permissions both for connecting and invoking. A connection is not a reusable authorization for arbitrary new operations. Propagate cancellation and bounded progress to the caller. A real request or stream keeps its owner alive; heartbeats should not keep an idle service resident forever. Retain the identity and lifetime of the original request across updates.

Use secret references for sensitive inputs. Do not put raw secrets into model-visible tool arguments, logging or errors. Bound output sizes; return a supported file or reference when output is too large for context. After a package update or a changed tool list, rediscover metadata for that source rather than restarting every server. See [capability loading](capability-loading.md) and [backends](extension-backends.md).

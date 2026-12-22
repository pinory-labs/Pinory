# Select capabilities without starting every extension

**English** · [简体中文](capability-loading.zh-CN.md)

Installation, enabling a package, selecting a capability and actually running it are distinct. A package on disk need not be active. An enabled package can expose static metadata without connecting to a server. The send controls let a user explicitly attach skills, plugin capability groups or MCP groups to a turn.

Use the manifest to advertise available features and the package manager to control installation and enablement. Do not scan a package's business data, connect all MCP servers or execute extension code to label a menu. Detailed tool schemas can be discovered when a turn actually needs them. A context change, package update or a revoked permission can invalidate previously discovered availability.

For multiple selections, retain the identity of each selected group in the originating turn. A selection provides neither permission nor a persistent connection. If a tool does not appear, first check installation, enablement in the project, the Agent's extension selection, and discovery of the chosen server. See [MCP](mcp.md), [plugins](plugin-management.md) and the [Pi contract](pi-runtime.md).

## Tool schemas load on demand

Pinory filters App, plugin and MCP tools by project and caller permissions. Alongside core tools, the model gets two fixed entries: `pinory_search_tools` for discovery and `pinory_call_tool` for invoking the selected tool through Pi.

Searching known metadata does not start a service, install dependencies or make another model request. Pinory reads a missing catalog only for an identified service; broader searches can suggest unread catalogs. See [MCP tool search](mcp.md#tool-schemas-load-on-demand). A service with known schemas starts only when one of its tools is called. Revoked permissions are checked again before execution.

Search results and Skill references stay in the conversation, not the tool list at the beginning of every request. Selecting a capability does not activate a whole service. Use the optional `tools` subset to identify specific tools for that turn. Actual cache hits depend on the model endpoint.

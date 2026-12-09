# Bring existing resources into Pinory

**English** · [简体中文](compatibility.zh-CN.md)

Identify the resource first. A Pi skill or prompt may be usable as a resource; a generic script, Node package, MCP server and Pinory app have different entry contracts. Copying a directory into an extension location does not enable it, declare permissions or turn it into a workspace app.

Declare MCP transport and protocol according to what the implementation actually supports. Changing a version string is not a protocol upgrade. Use the [extension contract](extension-contract.md) and the [MCP guide](mcp.md) to select an adapter. Bundle a finished app independently; it cannot rely on imports into the host source tree.

User and project rules, Pi session ownership, managed background lifecycle and host permission decisions remain Pinory responsibilities. For a visible browser or app view, discover the public app capability rather than depending on a private host route or a particular theme's sidebar.

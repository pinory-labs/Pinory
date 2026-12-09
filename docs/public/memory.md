# Manage project memory

**English** · [简体中文](memory.zh-CN.md)

Enable the bundled `pinory-memory` plugin to expose its Agent tools and settings panel. It uses managed Node; it does not need a separate app, Python interpreter or MCP server. Enable **background execution** as well if the project should learn automatically or process memory consolidation jobs.

Use long-term facts for information meant to persist, and history recall to locate information from existing conversations. Treat recalled text as context, not as a replacement for a user's current instruction. Inspect, correct or delete remembered entries in the plugin panel. A routine chat need not start a separate memory server.

Scope the data to its intended project and caller. An author's selected read-only data is not an appropriate write target for a caller's conversations. A Bot's own state must be retained and cleaned under its authorized caller view. Turning off background learning is different from disabling manual tools or deleting saved data. See [Bot data boundaries](bots.md), [private data](plugin-data-scopes.md) and [background work](extension-background.md).

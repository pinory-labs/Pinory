# Multiple Agents in a project

**English** · [简体中文](agents.zh-CN.md)

Use separate Agents when you need different responsibilities, instructions, model choices, tool selections or conversation histories for the same project. Configure the name, role and supplementary instructions in Agent settings; select a model or inherit the project default. Adding an Agent does not clone the project, install another copy of each extension, start a permanent worker or make a model request.

Agents share project files, the extension installations and the project's execution environment. An Agent's extension selection narrows the set it may use; it cannot grant itself new permissions. Long-term memory is an [optional extension](memory.md), not an automatic copy of all conversations into every Agent.

Use stable `agentId` and session IDs in integrations. `agent.list` returns registered members of the current project. A new job may choose an `agentId`; capture an origin when the response belongs in the current conversation. An existing binding must not change because a user switches Agent or a project default changes. The returned receipt records the accepted identity. See [Host API](extension-backends.md).

The session selector shows the active Agent's ordinary sessions. Delegated work is tracked at its source. Use [collaboration](collaboration.md) for same-project assignments; for external callers use the [Bot contract](bots.md) with its own data boundaries.

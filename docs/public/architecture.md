# How Pinory is organized

**English** · [简体中文](architecture.zh-CN.md)

Pinory hosts a project workspace for Agents, apps and users. The runtime operates the project and enforces its boundaries. The web interface presents authorized data and routes user actions. The SDK lets independent packages call a versioned host contract without importing Pinory implementation files.

| Responsibility | Owner |
| --- | --- |
| Accounts on this installation, project registry, grants, task identity and resource cleanup | Pinory host |
| Model and Agent execution, sessions and resource integration | Host and its [Pi runtime](pi-runtime.md) |
| Business data, validation, private state, tools and optional background services | The owning extension |
| The whole workspace page, navigation, windows, stacking and gestures | The selected [workspace theme](workspace-themes.md), using the SDK in a sandboxed page |
| Live app instances, conversation content and mounting trusted views | Pinory frontend, outside the theme document |
| Confirmation, credentials, recovery and authorization | Trusted host components |

Several Agents can work in one project; a separate Agent profile does not provision another server or container. An app can launch a business process on demand or use a managed handler. The UI, MCP tools and background callbacks can share the same business logic without sharing the wrong caller identity. Extensions should use the [public contract](extension-contract.md).

Pinory can run locally without an online account. External account, marketplace and model services can add capabilities without becoming part of each local package. See [accounts and marketplaces](service-accounts.md). Native project execution and strict isolation have materially different security properties; consult [execution modes](security.md) before running untrusted code.

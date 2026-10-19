# Pinory documentation

This directory contains the public product and extension contracts. Implementation notes, measurements, and unfinished design work belong in `reports/`.

## Start here

| Topic | Document |
| --- | --- |
| App and plugin contract, scopes, Pi integration, UI and lifecycle | [extension-contract.md](extension-contract.md) |
| App installation, manifest, UI bridge, settings and backend APIs | [apps.md](apps.md) |
| App page and backend host APIs: layout, navigation, files, reminders and Agent | [app-platform.md](app-platform.md) |
| Plugin installation, enablement, configuration and lifecycle | [plugin-management.md](plugin-management.md) |
| Extension data layers and private data paths | [plugin-data-scopes.md](plugin-data-scopes.md) |
| Effective directory boundary and isolation | [directory-access.md](directory-access.md) and [security.md](security.md) |
| Pi runtime, tools and extension lifecycle | [pi-runtime.md](pi-runtime.md) and [capability-loading.md](capability-loading.md) |
| Startup and local runtime | [startup-runtime.md](startup-runtime.md) |
| Installation/data directories, portable languages and private dependencies | [directories.md](directories.md) and [runtime-environments.md](runtime-environments.md) |
| iPhone / iPad Home Screen app | [iphone.md](iphone.md) |
| Android Home Screen app | [android.md](android.md) |
| Projects, sessions, chat flow and models | [projects.md](projects.md), [sessions.md](sessions.md), [chat-flow.md](chat-flow.md), [models.md](models.md) |
| Skills, prompts, themes and MCP | [resources.md](resources.md), [prompts.md](prompts.md), [mcp.md](mcp.md) |
| Tasks and memory apps | [tasks.md](tasks.md), [memory.md](memory.md) |

## Extension reading order

1. Read [extension-contract.md](extension-contract.md) for the shared architecture.
2. Read [apps.md](apps.md) or [plugin-management.md](plugin-management.md) for the resource kind you are building.
   For App work, also read [app-platform.md](app-platform.md) before choosing whether to implement a host feature yourself.
   For a new App, start from the [standalone notes example](examples/notes-app/README.md). Follow the [package dependency rules](apps.md#独立包与依赖) and [installed-package verification](apps.md#安装后的验证). The same release package can be installed separately at scopes allowed by its manifest without changing imports. Each installation's visibility and data scope limits follow its actual directory; a project installation stays local to that project. Packages must carry their dependencies and must not import host source files.
3. Read [plugin-data-scopes.md](plugin-data-scopes.md), [directory-access.md](directory-access.md), and [security.md](security.md) before implementing file, network, or process operations.
   For language selection and dependency preparation, read [runtime-environments.md](runtime-environments.md) and the [Python/native App example](examples/polyglot-app/README.md).
4. Read [pi-runtime.md](pi-runtime.md) and [capability-loading.md](capability-loading.md) for Pi tool registration and loading behavior.

The public contract must describe observable behavior and supported integration points. Do not use it to document temporary migration shims or internal experiments.

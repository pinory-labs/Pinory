# Pinory handbook

**English** · [简体中文](README.zh-CN.md)

Use this handbook to run Pinory, work in a project, or build an extension as an independent package. Extension authors and agents should start with the [extension contract](extension-contract.md), then choose the example closest to the task.

## Use Pinory

| Task | Guide |
| --- | --- |
| Install and start the host | [Startup](startup-runtime.md), [release packages](releasing.md), [Docker](docker.md) |
| Maintain a running host locally or remotely | [Operator CLI](cli.md) |
| Install the web app on your home screen | [iPhone and iPad](iphone.md), [Android](android.md) |
| Work with projects, agents and files | [Projects](projects.md), [agents](agents.md), [file sources](file-sources.md) |
| Change language or layout | [Interface language](interface-language.md), [workspace themes and recovery](workspace-themes.md) |
| Chat, attach files or resume a conversation | [Chat](chat-flow.md), [sessions](sessions.md) |
| Choose a model and manage its context | [Model configuration](model-configuration.md), [model and media reference](models.md), [prompt caching](prompt-caching.md) |
| Set up instructions, skills and resources | [Prompts](prompts.md), [resources](resources.md), [capability loading](capability-loading.md) |
| Install or manage extensions | [Plugin management](plugin-management.md), [apps](apps.md), [accounts and marketplaces](service-accounts.md) |
| Run a bot or connect a messaging channel | [Bots and caller data](bots.md), [messaging channels](messaging-channels.md) |
| Review permissions and credentials | [Security](security.md), [secrets](secrets.md) |
| Delegate work, share files or retain context | [Collaboration](collaboration.md), [tasks](tasks.md), [memory](memory.md), [knowledge base](knowledge.md) |
| Open a website or automate a browser | [Browser](browser.md) |

Settings open within the workspace. Closing a settings page returns you to the chat or app you were using. The mobile web app also supports the bottom close control or system back action. If a form has unsaved edits, Pinory asks before closing it.

## Make an App, plugin, Skill or theme

Start with [the author workflow](extension-contract.md#start-here) to pick the right package. For a workflow with no UI or service, [write a Skill](extension-contract.md#write-a-skill). To redesign the workspace itself, follow the [theme author guide](workspace-themes.md#author-workflow). For Apps and plugins:

1. Read the [extension contract](extension-contract.md) for package identity, install scope, dependencies and lifecycle. Use an English display name in the manifest. Optional [language packs](interface-language.md#publish-a-language-pack) localize the name, description and form fields.
2. Follow the [app](apps.md) or [plugin](plugin-management.md) guide. Read [app platform interfaces](app-platform.md), the [extension API](extension-api.md), and [configuration panels](configuration-panels.md). Use business HTTP for app data, MCP for explicit Agent tools, and the UI bridge for operations on a visible page.
3. Choose [data scopes](plugin-data-scopes.md), request the [permissions](security.md) your operations require, and register [background work](extension-background.md) if it must continue after the page closes.
4. Connect a [backend and Host API](extension-backends.md), declare [runtime requirements](runtime-environments.md), and expose [MCP](mcp.md) when needed. For native Pi extensions read the [Pi runtime contract](pi-runtime.md) and [capability loading](capability-loading.md).

Agents preparing a marketplace release should build a **light package** unless explicitly asked to include dependencies. See [publishing and offline delivery](marketplace-offline-dependencies.md). Never import Pinory source files from an installed extension. A project installation is visible only in that project. The shared [Host API v1 OpenAPI document](schemas/host-api-v1.openapi.json) describes calls **from** a backend **to** the host; it is not an inventory of host administration endpoints.

| Working example | What to try |
| --- | --- |
| [Notes](examples/notes-app/README.md) | Edit a draft using a UI tool; explicitly save it over HTTP |
| [Localized app](examples/localized-app/README.md) | Build and install catalogs; change the host or app language |
| [HTTP process](examples/http-process-app/README.md) | Connect a separate process to Host API and MCP |
| [Polyglot app](examples/polyglot-app/README.md) | Prepare Python or a native executable |
| [Scheduled plugin](examples/scheduled-plugin/README.md) | Register a schedule and release idle resources |
| [Scheduled Agent work](examples/scheduled-agent-plugin/README.md) | Start Agent work under the project identity |
| [Standalone web app](examples/standalone-web-app/README.md) | Package an existing web frontend |
| [WebAssembly worker](examples/wasm-worker-app/README.md) | Run work in a browser worker |
| [WASI worker editor](examples/wasi-worker-app/README.md) | Reuse a WASI reactor and edit authorized project files |
| [Read-only browser provider](examples/browser-provider/README.md) | Check provider routing without launching a browser |

## Host reference

| Question | Reference |
| --- | --- |
| Which part owns a capability? | [Architecture](architecture.md), [external compatibility](compatibility.md), [Pi runtime](pi-runtime.md) |
| Where are data and programs stored? | [Directories](directories.md), [project paths](project-paths.md), [runtime environments](runtime-environments.md) |
| How does the host run and stop processes? | [Sandbox adapters](sandbox-adapters.md), [process management](process-management.md) |
| How are model requests routed? | [Model routing](model-routing.md), [model and media interfaces](models.md) |
| Which branding assets should I use? | [Brand guide](brand.md) |

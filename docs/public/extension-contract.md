# Build an extension for Pinory

**English** · [简体中文](extension-contract.zh-CN.md)

Choose a plugin for tools, skills, configuration or background services. Choose an app when users also need a page in the workspace. Apps and plugins share the authorization, scheduling, data and backend contracts. They have separate identities, install directories and configuration namespaces. A package is independent of the theme that opens it.

## What an author has to implement

Provide a recognized entry point and, for packages with a manifest, a stable ID and an English display name. Ensure each declared entry works on its advertised platforms. Respect the host's authorization and data boundaries. Use the protocol for each capability you actually use. A translation catalog, MCP server, background service, host loading indicator and custom settings panel are all optional.

Use the [language guide](interface-language.md) for translated listings. Preserve drafts on language or context changes. Prefer a clear loading, ready or error state for a slow operation; do not accept edits and silently discard them when initial data arrives.

## Package, identity and storage

Keep package assets and private mutable data separate. Resolve packaged resources relative to the package directory, not the current working directory. The latter belongs to the project. Only enabled extensions load. Project-level installation makes a package available to that project; installing at a higher level does not make the package's private business data global. Use the paths assigned by the host, documented in [data scopes](plugin-data-scopes.md).

Use the **original caller** when starting Agent work. Opening a second session in the UI must not redirect an already accepted request. An agent's extension selection can narrow its tools but does not grant permissions or create another copy of a package. See [agents](agents.md) and [security](security.md).

## Choose a transport

Use business HTTP for a page to read or change application data. Use the UI bridge for actions on an actual open view. Offer explicit MCP tools for operations the Agent should discover. A program can implement any combination; opening a page need not start an MCP server. Use the [Host API](extension-backends.md) when a backend needs to call Pinory.

For scheduled or continuous work, declare a [project service](extension-background.md). Do not keep a hidden iframe, timer or MCP connection alive just to wait for the next run. For human input, request a host interaction. Respect cancellation, timeout and the restriction on private input; do not route a vault password through chat.

## Build, install and verify

When working from Pinory source, install the host dependencies first. Before rebuilding a bundled App UI, the development server and the build command check the App's own dependencies. They use `ui/package.json` if present, otherwise the App's `package.json`, and restore missing or outdated dependencies from the adjacent `package-lock.json` with npm lifecycle scripts disabled. React and MobX must come from the App, not the host. To prepare all bundled packages in advance, run `node scripts/install-bundled-extension-dependencies.mjs`; `--production` installs only runtime dependencies. Installed Apps ship their own built UI.

Include runtime assets and the [lockfiles for your language](runtime-environments.md), without imports into Pinory source. Follow the [light package and offline delivery guide](marketplace-offline-dependencies.md). Preview and install the built package, then test in a fresh project under its intended execution mode with the declared permissions. Check that disabling and uninstalling release connections, workers, schedules and package-owned state. Start with [Notes](examples/notes-app/README.md) or the [scheduled plugin](examples/scheduled-plugin/README.md).

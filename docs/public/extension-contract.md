# Build an extension for Pinory

**English** · [简体中文](extension-contract.zh-CN.md)

Choose a plugin for tools, skills, configuration or background services. Choose an app when users also need a page in the workspace. Apps and plugins share the authorization, scheduling, data and backend contracts. They have separate identities, install directories and configuration namespaces. A package is independent of the theme that opens it.

## Start here

| What the user needs | What to make | Start from |
| --- | --- | --- |
| A repeatable workflow the Agent follows | A standalone Skill; no service or UI needed | [Write a Skill](#write-a-skill) |
| Tools, settings or background work without a main workspace page | A plugin (`plugin.json`) | [Scheduled plugin](examples/scheduled-plugin/README.md) for a complete no-build package; [Pi runtime](pi-runtime.md) for registering tools |
| A workspace page, with or without a backend | An App (`app.json`) | [Page-only App](apps.md#start-with-a-page); [Notes](examples/notes-app/README.md) for UI tools and Node HTTP; [HTTP process App](examples/http-process-app/README.md) for Python or native code |
| A different workspace layout or way of interacting with it | A theme (`theme.json`), not an App or a plugin | [Theme author workflow](workspace-themes.md#author-workflow) |

Develop in an ordinary writable directory, not in the installed copy. Use a new package ID when creating something from an example; for an update, keep the existing ID. `sdk/theme/` is the theme SDK. `sdk/app/` and `sdk/plugin/` are entry directories, not importable npm packages. App and plugin authors use the documented protocols or bundle the helpers they actually use from `resources/extension-runtime/`; an installed package must not import them from the host checkout.

## Write a Skill

Create `my-workflow/SKILL.md` in your working directory. The frontmatter `name` becomes the installed Skill ID, so keep it stable and use a name accepted by Pinory. Write a description that says **when** to use it, not just what it is called. Put steps, inputs, expected output and failure checks in the body. Link supporting files relative to `SKILL.md`; do not write machine-specific paths into the instructions.

```markdown
---
name: my-workflow
description: Use when the user asks to turn meeting notes into a short action list.
---

1. Read the notes the user points to.
2. List each action with its owner and deadline. Mark missing details as unknown.
3. Check that each action is backed by the notes before returning the list.
```

Install the **directory**, not just its Markdown, if it contains scripts or references. [Preview, install and verify](#build-install-and-verify) with `kind: "skill"`. In the intended project and Agent, confirm it is available, select it or describe a matching task, and check the resulting steps. If it uses Python, Node or .NET scripts, declare the managed interpreter and any locks in [`pinory.runtime.json`](runtime-environments.md); a text-only Skill needs no runtime. A Skill bundled with an App or plugin goes in that package and must be listed in its top-level `skills` paths.

## What an author has to implement

Provide a recognized entry point and, for packages with a manifest, a stable ID and an English display name. Ensure each declared entry works on its advertised platforms. Respect the host's authorization and data boundaries. Use the protocol for each capability you actually use. A translation catalog, MCP server, background service, host loading indicator and custom settings panel are all optional.

Use the [language guide](interface-language.md) for translated listings. Preserve drafts on language or context changes. Prefer a clear loading, ready or error state for a slow operation; do not accept edits and silently discard them when initial data arrives.

## Package, identity and storage

Keep package assets and private mutable data separate. Resolve packaged resources relative to the package directory, not the current working directory. The latter belongs to the project. Only enabled extensions load. Project-level installation makes a package available to that project; installing at a higher level does not make the package's private business data global. Use the paths assigned by the host, documented in [data scopes](plugin-data-scopes.md).

Use the **original caller** when starting Agent work. Opening a second session in the UI must not redirect an already accepted request. An agent's extension selection can narrow its tools but does not grant permissions or create another copy of a package. See [agents](agents.md) and [security](security.md).

## Choose a transport

Use business HTTP for a page to read or change application data. Use the UI bridge for actions on an actual open view. Follow the [hosted UI address and transport rules](extension-backends.md#hosted-ui-address-and-transport-rules) for every browser connection to a backend. Offer explicit MCP tools for operations the Agent should discover. A program can implement any combination; opening a page need not start an MCP server. Use the [Host API](extension-backends.md) when a backend needs to call Pinory.

For scheduled or continuous work, declare a [project service](extension-background.md). Do not keep a hidden iframe, timer or MCP connection alive just to wait for the next run. For human input, request a host interaction. Respect cancellation, timeout and the restriction on private input; do not route a vault password through chat.

## Build, install and verify

When working from Pinory source, install the host dependencies first. Before rebuilding a bundled App UI, the development server and the build command check the App's own dependencies. They use `ui/package.json` if present, otherwise the App's `package.json`, and restore missing or outdated dependencies from the adjacent `package-lock.json` with npm lifecycle scripts disabled. React and MobX must come from the App, not the host. To prepare all bundled packages in advance, run `node scripts/install-bundled-extension-dependencies.mjs`; `--production` installs only runtime dependencies. Installed Apps ship their own built UI.

1. **Build and stage.** Keep the manifest or `SKILL.md` at the package root. Include all referenced files, built UI, assets, license notices and required [production locks](runtime-environments.md). Do not ship `node_modules`, local virtual environments, credentials or user data.
2. **Preview, then install.** In **Settings → Extensions**, select the resource type and give the importer the finished directory. Extract downloaded App, plugin and Skill ZIPs first; a theme ZIP is imported as-is through [theme settings](workspace-themes.md#author-workflow). Alternatively, from the current project call `manage_resource` with `{"action":"preview","kind":"app","scope":"project","sourcePath":"build/my-app"}`. Use `plugin` or `skill` for those kinds. Put the finished directory in the project, separate from its installation target. Check the reported ID and destination, then use the same arguments with `"action":"install"`. Only pass `overwrite: true` for an intended replacement.
3. **Enable and exercise.** Install success does not mean enabled or running. In a fresh project with the intended execution mode, enable or select the resource. Open the App or invoke the tool or Skill. Test each capability you promised: UI bridge, business HTTP, Agent tool, or background run after closing the view. Open the package outside the source checkout to catch accidental dependency on host files. Test denied permission and failure states, not just the successful path.
4. **Check cleanup and hand off.** Verify that disabling or uninstalling stops the services and that private data is retained or removed as selected. Report exactly which targets and operations were tested. For the store, follow the [light package and offline delivery guide](marketplace-offline-dependencies.md); staging and testing do not authorize submission.

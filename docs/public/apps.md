# Build and install an app

**English** · [简体中文](apps.zh-CN.md)

An app has its own package, one or more workspace entries and, optionally, business endpoints, Agent tools or project services. Start from the [Notes example](examples/notes-app/README.md) for a complete installable app. An app does not import the host's React instance, store, source files or router. Bundle the SDK and libraries your package actually uses.

## Start with a page

For an app that only needs a page, create `app.json`, `index.html` and a square `icon.svg` in a new directory. `index.html` can be an ordinary page with its own local scripts and styles. The `page` connection does not need a backend MCP server, `server`, or `resourceUri`. Add a UI bridge only when you need host context, business HTTP, or Agent tools for the open page.

```json
{
  "id": "my-checklist",
  "name": "Checklist",
  "version": "1.0.0",
  "apps": [{
    "id": "main",
    "entry": "./index.html",
    "iconAsset": "icon.svg",
    "instanceScope": "project",
    "connection": "page",
    "presentation": {"layout": "safe", "mobile": "workspace"}
  }]
}
```

`index.html`:

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Checklist</title>
<h1>Checklist</h1>
<label><input type="checkbox"> Review the first item</label>
</html>
```

`icon.svg`:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="80" fill="#176b57"/>
  <path d="m122 259 86 86 182-182" fill="none" stroke="#fff" stroke-width="48"
        stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

No build step is needed. [Preview and install the directory](extension-contract.md#build-install-and-verify). Open Checklist and toggle the checkbox. This sample does not save it after closing.

After a successful installation or uninstallation, open workspaces update their App lists automatically. Newly installed, enabled and compatible Apps appear under All Apps without being pinned automatically.

The package `id` identifies the installation; `apps[].id` identifies a view in that package. Omit `label` when the view should use the package name. For real project persistence add a business HTTP endpoint; for Agent operations that must work without an open view add a backend tool. These do not require switching away from `connection: "page"` unless the view itself needs a backend MCP connection.

Core authenticates business HTTP and WebSocket requests before dispatch. Browser cookies and reserved `X-Pinory-*` request headers are not forwarded; use the request's Host API for authorized operations. A business HTTP response cannot set cookies on the Pinory origin.

## Manifest and package

Keep UI framework dependencies in the App's own build manifest and lockfile. Shared UI components must use the same renderer as their consuming page. Do not rely on a copy of React installed in the host. During a cold start, the App window reports dependency approval and package or network preparation before the page is ready.

Here is a package manifest from the developer reference. Entry paths are package-relative. The package's English display name belongs in `name`; additional languages and descriptions go in [language packs](interface-language.md).

```json
{
  "id": "my-notes",
  "name": "Notes",
  "version": "1.0.0",
  "dataScopes": ["project"],
  "runtimeEntries": [],
  "mcp": {"servers": {"main": {
    "transport": "streamable-http",
    "protocolVersion": "2026-07-28",
    "entry": "./runtime/mcp.ts",
    "handler": "handleMcp"
  }}},
  "apps": [{
    "id": "notes", "iconAsset": "icon.svg",
    "entry": "./ui/dist/index.html", "instanceScope": "project",
    "server": "main", "resourceUri": "ui://my-notes/main.html",
    "hostCapabilities": {"optional": ["theme"]},
    "runtime": {
      "contractVersion": "1.1", "preferred": ["web"], "minimum": "web",
      "requiredCapabilities": ["viewport", "pauseResume"],
      "optionalCapabilities": ["wasm", "dedicatedWorker"]
    },
    "presentation": {
      "layout": "safe",
      "mobile": "mobile-immersive", "preferredOrientation": "any",
      "browserFullscreen": "optional"
    }
  }],
  "configSchema": {"type": "object", "properties": {
    "compact": {"type": "boolean", "default": false}
  }, "additionalProperties": false},
  "uiHints": {"compact": {}}
}
```

Build the UI before packaging. Keep the built UI, entries, assets and production lockfiles. Declare the tested native or isolated targets. See the [extension contract](extension-contract.md), [runtime requirements](runtime-environments.md) and [light packages and offline delivery](marketplace-offline-dependencies.md).

Keep browser assets in the package's built UI output, not in `node_modules` or an installed runtime directory. Pinory reuses asset URLs for an unchanged package revision. A URL issued for an older revision never serves replacement bytes. After changing an installed UI, reload the app to get the new URLs.

From the Pinory checkout, run `node scripts/package-app.mjs <source> <new-output>` for an app or plugin. Distribute the output, not the development tree. The store does not compile uploaded source. Build custom UIs and plugin panels first. The packager can build `ui/vite.config.ts` itself; use `--skip-ui-build` only with finished UI files.

Keep UI-only libraries in `devDependencies`. Declare Node runtime imports in the package's own `dependencies`. With an npm v3 lock and matching local installation, the packager can embed self-contained ESM libraries and retain their notices. It keeps the remaining runtime dependency graph and lock, including nested dependencies. Native modules, dynamic loading, shared dependencies and external processes can require a separate install. List templates, Python code, locks and binaries in `files` and locate them through `packageDir`.

The packager compiles each JS/TS entry once, including `browserProvider.entry` and `secretProvider.entry`. Required peer dependencies must be locked. A v2 lock is exported as a v3 production graph, without its duplicate development tree. An empty `package-lock.json` explicitly referenced by a service is kept. Source locks stay unchanged.

Use the default light package for the store. Only for offline delivery, append `--with-dependencies --target=linux-x64` (omit `--target` to use the build machine's platform and architecture). The packager verifies the remaining locked npm archives and Python wheels, reuses matching local files and fetches missing ones from Pinory's configured default sources. It ships `vendor/`, not `node_modules` or a virtual environment. Provide any native binaries yourself and prepare the required runtimes separately. Test each offline target before distribution.

For a project model, use `listProjectModels()` and keep the app's choice separate from the project default and existing sidebar sessions. For unsaved content, target the current instance with `app_ui` and handle revision conflicts. For background work use a backend tool that does not depend on an open view. See [host capabilities](app-platform.md) and the [Notes example](examples/notes-app/README.md).

Use `runtime.contractVersion: "1.1"` for new Web views. Existing `"1.0"` views retain their original protocol: only `viewport` and `pauseResume` may be required, `optionalCapabilities` is not a 1.0 field, and the host context has no capability snapshot. No manifest is rewritten. Views without a runtime declaration skip the runtime probe. Unknown protocols are rejected. Every declared view must pass the package check. See [upgrade checks](startup-runtime.md).

## App icons

When creating an App, use the author's artwork or design a distinctive icon for its purpose. Prefer a self-contained SVG. Put `icon.svg` next to the built HTML entry (for Vite, use `ui/public/icon.svg`) and set `"iconAsset": "icon.svg"` on the view in `apps[]`. The path is relative to the HTML entry, not `app.json`. Include the file in the package.

For submission, PNG and WebP icons must be **512 × 512 pixels**. SVG icons must have a **square canvas**, for example `viewBox="0 0 512 512"`. Keep the file within 2 MiB and do not reference external resources. Rounded corners, padding, color and artwork are design choices, not review criteria. A simple silhouette, clear contrast and a little breathing room generally work well at small sizes.

Every view submitted to the marketplace must declare `iconAsset` and include the image in the package. A preset name cannot replace the file. Locally, Apps without an icon or whose image fails to load use the same generic icon and still open normally.

The store uses the first view's icon from the latest published version. To change it, update the image in the App and publish a new version. Pending and rejected versions do not change the listing. Revoking a version restores the icon of the latest remaining published version.

## Open the UI and read data

For a static app page, use `uiSource: "entry"`. Connect the page to the host using the MCP Apps UI bridge. Waiting for that handshake supplies the page context and business HTTP base URL; it does not require an Agent tool connection. Bind input handlers before asynchronous reads, show pending state, and handle errors. A late response must not overwrite a newer draft. Keep credentials and model calls in the backend.

```ts
import { createAppClient } from "./app-client.js";

const client = createAppClient({
  name: "my-notes",
  init(context) { render(context); },
  changed(context) { render(context); },
  lifecycle(event) {
    if (event.type === "pause") stopAnimation();
    if (event.type === "resume") startAnimation(client.getContext());
  }
});

await client.ready;
const context = client.getContext();
// Request immersive mode after a user action if the mobile manifest allows it.
// On desktop this returns inline.
// await client.requestDisplayMode("fullscreen");
```

Declare business routes separately. The UI and MCP tools may share a business module for validation, persistence and conflict checks without importing each other's protocol entry points:

```json
{ "serverApis": { "notes": { "entry": "./runtime/http.ts", "handler": "handleNotesHttp", "transport": "http" } } }
```

Use [configuration panels](configuration-panels.md) for settings and [project services](extension-background.md) for scheduled work. The backend can be a Node handler or an independent [HTTP process](examples/http-process-app/README.md). Its permitted resources come from the bound project and extension identity.

## Let an Agent operate an open view

Implement the tools on the page: advertise the tools capability on connection, respond to `tools/list` and `tools/call`, and send `notifications/tools/list_changed` if the list changes. A business route or backend MCP method does not automatically expose a visible editor. `app_ui` discovers a live instance and calls its declared tool. Do not hard-code instance IDs. Closing an instance revokes its UI tools; discover the new instance after reopening.

In a sandboxed app view, calling `alert`, `confirm` or `prompt` shows a brief notice in that view without displaying or forwarding the dialog contents. `confirm` returns `false` and `prompt` returns `null`. Use in-app dialogs for these interactions.

```ts
app_ui({ action: "open", packageId: "pinory-files", viewId: "main" })
// Returned once the view is ready:
// { status: "ready", instanceId: "…", packageId: "pinory-files", viewId: "main" }

app_ui({ action: "status", packageId: "pinory-files", viewId: "main" })
// { status: "reload_required", dirty: false, busy: false, packageId: "pinory-files", viewId: "main" }

app_ui({ action: "reload", packageId: "pinory-files", viewId: "main" })
// { status: "ready", instanceId: "…", packageId: "pinory-files", viewId: "main" }

app_ui({ action: "close", packageId: "pinory-files", viewId: "main" })
// { status: "closed", packageId: "pinory-files", viewId: "main" }
```

`status` reads the initiating window without opening the App or affecting another window. Status is `closed`, `starting`, `ready`, `refreshing`, `reloading`, `reload_required`, or `failed`. `dirty` reflects edits reported to Pinory by the page; `busy` reflects foreground work, not a guarantee that the package is idle. Use `status`, not `list`, to distinguish a closed tab from a tab whose connection no longer exists.

`reload` with `packageId` and `viewId` replaces the page in its existing tab without refreshing the Pinory workspace. The Agent can request a reload when the user asks or when it needs to recover the view. The reload discards unsaved edits in that tab without saving. If Pinory knows about the edits, it shows a notice without waiting for a click. The manual **Reload App** button still asks before discarding edits. Other tabs' reported edits and work in progress can block the package reload. The tool returns `ready` with a new `instanceId` only when the replacement view starts, or `not_open` if the tab is closed. A timed-out or failed operation is not replayed. Ordinary `open` does not reload an existing view. The older `reload` form with `instanceId` alone still reloads only the backend and cannot discard edits.

After a server update, a Pinory workspace already open in the browser may not support newer App actions. Core refuses those actions before sending them. Save any edits, refresh the Pinory workspace itself, then retry. Pinory does not automatically refresh the workspace or replay the action.

`close` affects only the requesting window and does not stop background work. An omitted `closeMode` uses ordinary closure: a dirty App stays open and Pinory returns `confirmation_required` while showing its confirmation dialog. Use `closeMode: "save"` for **save and close**; the App must confirm that the same draft was saved. A conflict, missing destination, cancellation, or unsupported save leaves it open. Only `closed` and `already_closed` mean the view is no longer open.

For **discard and close** without a second confirmation, the user sends `/discard-and-close <packageId>:<viewId>` as the entire message in the workspace Agent composer, for example `/discard-and-close pinory-notes-example:notes`. The Agent calls `close` with `closeMode: "discard"`. The command grants one use for the current draft in that window and expires after two minutes; editing the draft or changing windows does not transfer the grant. Model output and text inserted by an App cannot grant permission. Without a valid grant or a version-aware App, unsaved changes still require confirmation. See [draft lifecycle](app-platform.md#draft-lifecycle).

For a delegated Agent request, capture the originating session before dispatch. Follow its receipt, even when the user switches to another chat. Capture and navigation are separate from sending a message. See [app interfaces](app-platform.md) and the [Notes walkthrough](examples/notes-app/README.md).

## Files, settings and troubleshooting

Declare whether your view accepts incoming files or works on a stable reference. A copy and a reference have different ownership; never silently edit a different file with the same name. Test the file flow, draft handling, mobile safe area, host theme and language changes. Use `capabilities()` before depending on an optional operation.

If the page is blank, inspect its packaged entry, relative asset paths and bridge initialization. If it opens but data is missing, diagnose business HTTP and backend readiness independently of MCP. If an Agent cannot find a tool, distinguish a closed view, an unselected server, missing permission and a failed MCP handshake. Reload only the changed package. Opening the page must not require an unrelated model or tool to be available.

## First load, switching and reopening

`await client.ready` means the page can talk to Pinory. It does not mean the first database query has finished. For a noticeable wait, show a local loading state or call `client.withLoading(() => loadInitialData())`. The latter sends a start/end notification over the existing page bridge; nested requests share one indicator. Show the actual error with a retry action on failure. An empty list means a successful query returned no records. A silent background refresh normally leaves the page usable.

Switching between open apps keeps the same page. Closing destroys that view and its connection. Reopening runs the page scripts again even when the project backend is still warm. Report unsaved edits via `structuredContent.dirty`; when a user explicitly discards a draft, do not restore it on reopen. Register work that must continue after closing as [background work](extension-background.md).

## Follow the workspace palette

Declare `hostCapabilities.optional: ["theme"]` on the **view** to opt in. `createAppClient` applies theme updates inside the iframe. With the MCP Apps SDK, apply `applyDocumentTheme` and `applyHostStyleVariables` at connection time and when the host context changes. Use CSS fallbacks, for example `color: var(--color-text-primary, #1f2937)`. The view receives light/dark mode and semantic background, text, border, info and danger colors; fonts, spacing, charts and internal layout remain the app's choice. Apps without this capability may use their own palette.

## Open originals and receive copies

When delivering a file in chat, use an explicit Markdown link. Paths mentioned in prose or inline code remain text. See [Document previews](document-previews.md) for how Pinory resolves a file link and its static resources.

Declare `fileOpenMode: "reference"` and `fileTypes` on a view that opens originals. Examples of supported selectors include `.md`, `image/*`, `name:makefile`, `name:dockerfile*` and `inode/directory`. An association identifies a handler; it never grants access. Implement `onOpenDocument(document, signal)`, open the exact reference and resolve only when the document is ready. Browsing a folder or opening a reference does not read an entire file. Use [`client.files`](app-platform.md#large-files) to read document bytes, save with the version returned from `files.read`, or let the user choose a destination with `files.saveAs`. Keep the draft on conflict. For copies, implement `onFile`: sharing does not silently become an edit of the original.

## Reply to the originating chat

For an immediate Agent request use `client.ask`; for delayed work capture the origin **before** starting the operation. `await client.captureAgent(contextSnapshot)` returns an origin with `reply(text)` and `release()`. The accepted reply consumes the origin once. Release it when work is abandoned. The receipt's `_meta["pinory/requestId"]` identifies the work; use `readWork` to check its state. Switching to chat B must not redirect the result of work started in A. Closing a view releases unused origins but does not cancel accepted work.

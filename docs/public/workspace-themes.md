# Create and install a workspace theme

**English** · [简体中文](workspace-themes.zh-CN.md)

**A theme is the frontend of the workspace.** Its HTML, CSS and JavaScript decide what the page looks like, whether it has windows, how to switch apps and what happens when you drag a window to an edge. Pinory provides one SDK, `window.pinory`. Use plain browser code or build with your own framework. No host React instance or prescribed window component is required.

A theme can place a real conversation or app inside a window it draws. It gets a display area, not the messages, the editor or the app's DOM. Switching themes does not require closing and reopening apps.

**One data-and-action SDK, with one optional component package.** Use `@pinory/theme-ui` when its tested React pieces fit, or compose the page yourself from `window.pinory`. These are two ways to build the same theme, not separate APIs.

The SDK exposes only the data and operations allowed by the theme manifest. `@pinory/theme-ui` provides optional React building blocks such as app icons, settings navigation, app rails, drawers and phone layouts; the theme still chooses its composition and styles. `data-pinory-view` and `p.views.mount()` place real host-owned content such as chat and settings forms. They expose a display area, not the content DOM. The host remains responsible for authentication, permissions, confirmations and recovery.

## Author workflow

1. **Pick a starting point.** Start with the minimal theme below or unpack an installable example and edit it. To try an example as-is, import its ZIP in **Settings → Themes** and select it.
2. **Decide what to draw.** Give `theme.json` a new ID and name. Declare only the `frontend.navigation` data you need. Choose live content regions below and design the navigation, windows and interactions around them. Leave the host, built-ins and SDK unchanged. `schemaVersion: 4` describes the package, `frontend.sdk: 1` the runtime API. Neither is a store release version.
3. **Use the SDK.** See the [manifest schema](schemas/workspace-theme-v4.schema.json) and the SDK reference below. The repository's `sdk/theme/theme-sdk-v1.d.ts` defines `ThemeSnapshot` for data, `ThemeSDK` for actions and `ThemeEvent` for feedback. Do not import the declaration at runtime.
4. **Try it in one project.** [Package and validate](#package-and-recover), import into the current project in **Settings → Themes**, select the theme and save. Opening the HTML file directly does not inject `window.pinory`. Open an app, return to chat and open and close settings. Check that a draft survives each switch. Try desktop and mobile, including keyboard or touch navigation, then reload to check saved layout.

| Installable example with source | Inspect `theme.json` and `main.js` after unpacking |
| --- | --- |
| [Workbench ZIP](examples/workspace-themes/workbench.zip) | Custom navigation with the project directory and chat |
| [River desktop ZIP](examples/workspace-themes/desktop.zip) | Resizable split view, saved width and wallpapers |
| [Cards ZIP](examples/workspace-themes/cards.zip) | App and session navigation without a desktop or windows |

## Using the built-ins

The built-in themes use the same SDK. Pinory Default keeps Settings, apps and previews in tabs in the center. Switching tabs preserves drafts. On phones, both themes let you swipe the bottom bar to browse pinned and running apps. In the installed Web App, the directory opens from the left. While using an app, use the chat button to open the right drawer and switch there between chat, previews, review and extension panels when available. Immersive apps hide the bar until you return to the workspace.

On Pinory Desktop, click the project name at the top left to switch or manage projects when permitted. Click the assistant's row to resume the last conversation. Click the history icon at the end of the row to browse, search or page through conversations without switching assistants.

Use **Manage assistants** next to the project name to create, rename or remove assistants and manage Bots. New assistants need a name and role. Each project must keep at least one assistant. Use `…` beside **Conversations** to reveal pin, rename and delete actions. Pinory confirms deletions outside the theme. The Dock shows the number of pending approvals and opens the host review panel.

When windows cover the assistants, click **Desktop** in the Dock to hide floating windows, then **Restore** to bring them back in order. Search the app menu by name, package name or ID. Press Down to enter the results, move with the arrow keys, press Enter to launch or `Esc` to exit. Click the error notice in the menu for details if an app fails.

Selecting a conversation docks chat on the right. Chat, previews and extension panels each have their own tab. Drag the divider to resize chat, pop it out into a window, or drag that window to the right edge to dock it again. Double-click a window title bar to maximize or restore it. Click the foreground app in the Dock to minimize it, then click again to restore. Minimizing chat leaves its assistant in the Dock; closing the chat window removes it.

Pin an app from **Apps**, then drag its shortcut to an empty spot on the desktop. With the shortcut focused, press `Alt` and an arrow key to start moving it. Use the arrows to adjust, `Enter` to save or `Esc` to cancel. On phones, tap **Conversation list** to open the left drawer, where you can also browse and pin apps.

React is a good default for a complex workbench with many interactive components. Use plain HTML, CSS and JavaScript for a small theme that does not benefit from a component framework. The SDK is the same in both cases, and a theme never shares the host's React instance.

The built-in React sources are `resources/themes/standard/src/main.jsx` and `resources/themes/desktop/src/main.jsx`. The default theme owns the panel navigation around the shared tab strip. The desktop's `src/windows.jsx` handles moving, eight-way resizing, docking and stacking. Each theme owns its `src/theme.css`. Development and production builds generate standalone `main.js` and `main.css` files per theme. To build just these modules, run `node scripts/build-themes.mjs` from the repository root. Do not edit the generated files.

## Minimal theme

Create these three UTF-8 files under `<project>/.pi/themes/my-desk/` if you have write access. Otherwise work in a writable folder, package it, then import the ZIP from Settings. No host source changes are necessary.

`theme.json` describes the entry points and options. See the [v4 JSON Schema](schemas/workspace-theme-v4.schema.json). IDs start with a lowercase letter, contain only lowercase letters, digits and hyphens, and have at most 48 characters. `standard` and `desktop` are reserved.

```json
{
  "format": "pinory-workspace-theme",
  "schemaVersion": 4,
  "id": "my-desk",
  "name": "My Desk",
  "frontend": { "sdk": 1, "html": "index.html", "script": "main.js" }
}
```

`index.html` is a body fragment without script tags or external links. The SDK sizes the root element to the usable screen area. Use `height: 100%` instead of `100dvh` and do not add safe-area padding again. If drawing a mobile toolbar, use `--pinory-safe-bottom` as appropriate for your layout. For window positioning in JavaScript, measure `document.documentElement.offsetWidth` and `offsetHeight`. This example starts with chat and uses its own navigation.

```html
<style>
  body { margin: 0; height: 100%; display: grid; grid-template-rows: auto 1fr; }
  nav { display: flex; gap: 8px; padding: 8px; }
</style>
<nav><button id="chat">Chat</button><button id="settings">Themes</button></nav>
<main data-pinory-view="conversation"></main>
```

`main.js` is one self-contained browser module. Render the first screen before signaling readiness. Closing Settings triggers another snapshot.

```js
const p = window.pinory;
const main = document.querySelector("main");
function render(s) {
  main.dataset.pinoryView = s.settings ? "settings" : "conversation";
}
document.querySelector("#chat").onclick = () => p.views.show("conversation");
document.querySelector("#settings").onclick = () => p.settings.open("appearance");
p.subscribe(render);
render(p.snapshot());
p.ready();
```

Declare `frontend.style` for a separate CSS file. With React, Vue or another build tool, bundle the code and libraries into one offline JS module. Disable code splitting and external imports. Keep required third-party notices, for example as comments in the output. Ship neither `node_modules` nor references to a CDN or host dependencies. `wide` and `narrow` are optional appearance settings. The same responsive page runs on both screen sizes.

## React example project

`author-kit.zip` is a ready-to-build project that demonstrates the same SDK and the optional `@pinory/theme-ui` component package. It is not another interface. The package source is included so the theme can build locally without depending on a Pinory runtime React instance. Unpack the [React example project](examples/workspace-themes/author-kit.zip). Change `id` in `theme/theme.json` and `name` in `theme/locales/`. Edit `src/main.jsx` and `src/style.css`. With Node.js 22.18 or newer, run in the unpacked directory:

```sh
npm install
npm run build
```

On success, import `dist/theme.zip` in **Settings → Themes**. The build bundles dependencies into offline `theme/main.js` and `theme/main.css`, collects declared resources and runs the install validator before writing the ZIP. Builds reuse the output path; do not ship an older ZIP after a failed build. No Pinory checkout is required. With Pinory development dependencies already installed, run `node sdk/theme/starter/build.mjs` from the checkout root instead. Output goes to `sdk/theme/starter/dist/theme.zip`.

All component imports come from one package entry, `@pinory/theme-ui`. The optional stylesheet is part of that same package. Imported React code is bundled into the theme; no host React instance is shared. The package adds no SDK permissions:

| Component | Purpose |
| --- | --- |
| `ThemePage`, `WorkspacePages` | React lifecycle and page-selection helpers. `ThemePage.start(View)` mounts on `#root`, subscribes and signals readiness after the first render; call `page.dispose()` when replacing the page. `WorkspacePages` also tracks conversation, applications and settings selection. |
| `AppIcon`, `SettingsPane` | Host-provided app artwork and settings navigation around the real `settings-content` view. |
| `AppRail`, `ShortcutButton`, `Navigation` | Optional controls for pinned/running apps and workspace navigation. |
| `Drawer`, `PhoneLayout` | Optional drawer and phone compositions. `PhoneLayout` accepts a custom `navigation` component or `null`; `chatDrawer` overlays chat on an app in a regular phone browser. |
| `WorkspaceSidebar`, `ConversationList`, `AppsLauncher`, `AgentNavigation` | Optional workspace controls. They receive display data and callbacks; pass only the fields your page needs. |
| `SidebarDivider` | Optional vertical resizing between stacked sidebar sections. Pass a translated `label`, a `share` from 25 to 75 and an `onResize(share)` handler. It supports dragging and keyboard controls; the theme applies and, if desired, saves the returned share. |
| `DirectoryBrand`, `directoryControls(snapshot)`, `useDirectoryMenus(menu)` | Optional helpers for composing a sidebar. `DirectoryBrand` displays the SDK brand image. `directoryControls` adapts the sidebar snapshot into props for the workspace controls, or returns `undefined` before that data is available. `useDirectoryMenus` handles dismissal for the bundled controls and returns a ref for the settings menu's `<details>` element. |
| `WorkspaceTabs`, `PanelTabs`, `ChatToolbar`, `ChatStatistics` | Optional app, auxiliary-panel and chat controls. Transfer UI can be supplied as a React child. |
| `ProjectProcessManagerControl` | Optional ready-made process button and panel. It defaults to `presentation="host"` so the panel reliably sits above host-rendered chat and App surfaces and uses the active theme palette. Set `presentation="theme"` when you want the shared panel inside the theme frame, where the theme CSS applies but host surfaces can still cover it. |
| `ProjectProcessManager` | Optional controlled panel for themes that want the SDK layout but provide their own labels, controls or state wiring. |

The package stylesheet also includes baseline presentation rules for these workspace controls. Override or replace them in your theme; importing the stylesheet does not require using any component.

For example, compose app tabs from the existing SDK data and operations:

```jsx
import { WorkspaceTabs, sdk } from "@pinory/theme-ui";

function AppTabs() {
  const tabs = sdk.apps.tabs().map(tab => ({
    id: tab.id,
    name: tab.name,
    active: tab.active,
    dirty: tab.dirty,
    kind: "app",
    closeLabel: `${sdk.t("close")} ${tab.name}`,
    select: () => sdk.apps.select(tab.id),
    close: () => sdk.apps.close(tab.id),
  }));
  return <WorkspaceTabs tabs={tabs} label="Open apps" dirtyLabel="Unsaved changes"/>;
}
```

For example, to use just the phone layout:

```jsx
import { PhoneLayout, WorkspacePages } from "@pinory/theme-ui";
import "@pinory/theme-ui/style.css";

new WorkspacePages().start(({ page }) => <PhoneLayout page={page}/>);
```

Keep the example's `index.html`, `frontend.navigation: ["apps"]`, dictionaries and `src/style.css`. The package stylesheet provides baseline styles for optional controls; the theme remains free to override or replace them. `ThemePage` skips `image` and `operation` in `sync`; subscribe to these with `sdk.subscribe` and unsubscribe when the component using them unmounts.

`PhoneLayout` uses `Navigation` by default. Pass `navigation={MyToolbar}` to replace it with a component that receives `page`, `current` and an optional `launcher`. Pinory Desktop uses its own toolbar in `src/phone.jsx`. Pass `navigation={null}` to omit the bar. You can also render just `<Navigation page={page} current={page.page}/>` in your own layout or supply a custom launch button through `launcher`. These components are not injected into other themes and have no extra privileges.

## SDK 1

- `window.pinory.version` is `1`. In a plain theme, subscribe, draw sized content regions from the first snapshot, then call `ready()` once. Do not wait for icons, sessions or layout data. `ThemePage.start` does this automatically.
- `snapshot()` reads current state. `subscribe((snapshot, event) => …)` returns an unsubscribe function. `focus`, `show` and `dismiss` identify a view by `event.id`. `snapshot` carries changed top-level fields in `event.changes`; the first argument is always the merged snapshot. `watch(["apps","tabs"], callback)` filters snapshot changes and returns an unsubscribe function. Read the initial value yourself.
- Snapshots include `narrow`, `language`, `mode`, `colors`, `preferences`, `tabs`, `settings`, `sidebar` and `inspector`. `inspector` tells you whether the auxiliary panel is open; `inspectorAvailable` tells you whether it has content even when closed. `hasPreviews` means a workspace preview is open; `preview` means one is selected. A tab's `id` identifies the live view, while `app` is the app ID. Keep window geometry by app ID, not by a temporary view ID. Treat snapshots as read-only. Render user-supplied names with `textContent`.
- Declare just the data you need in `frontend.navigation`, for example `["agents","sessions"]`. A declaration is not a grant. Undeclared catalogs are empty or absent. The host checks the active project, owner, visible records and permissions again on each request.
- Dispatch one command directly from a real `click`, non-repeating `keydown`, `pointerup` or `change`. `input` and `pointerover` only allow the read-only `sessions.browse` command. Do not dispatch from timers, synthetic clicks or startup code. Handle buttons and Enter explicitly instead of submitting forms or navigating away.
- A `false` return means nothing was dispatched; no receipt will arrive. `true` means dispatched only. `subscribe` receives `operation` with `command`, `id`, `ok` and `cancelled`. For example, `apps.open` reports `app`, and `sessions.open` reports `sessions.open`. Avoid duplicate submissions, keep input on failure and do not report cancellation as an error. Check the next snapshot before assuming a view closed or switched.
- `image("assets/logo.png")` returns the URL of an image declared in `frontend.images`. `image("icon:" + app.id)` requests an icon on demand. Use a placeholder until the `image` event, then redraw. Do not persist temporary URLs.

### Draw your own UI from data and actions

Use these namespaces on `window.pinory`. None requires React or an official widget. IDs come from the current snapshot; do not derive them from labels, paths or other IDs.

| Declaration | Data and commands |
| --- | --- |
| `apps` | `apps.list()`, `open(id)`, `pin(id)`, `reorder(id,target)` use catalog IDs. `launcher()` reports view, expansion, filter, busy and error state. `view("list" \| "icons")`, `expand(bool)`, `showAll(bool)`, `errors()` control the shared launcher. Use live IDs from `tabs()` for `select(id)`, `close(id)` and `action(id,action)`; offer only `tab.actions`. |
| `projects` | `projects.list()`, `select(id)`. Respect `selectable`. With `management`: `create(name)`, `fromFolder()`, `rename(id,name)`, `remove(id)`. The host collects paths and asks whether to keep data. |
| `agents` | `agents.list()`, `select(id)` include assistants and Bots. With `management`: `create(name,description)`, `rename(id,name)`, `remove(id)`, `createBot(id,budget?)`, `restore(id)`. Use `removal` to distinguish delete, archive and remove shortcut. |
| `sessions` | `sessions.list()` returns up to 100 current summaries. `select(id)` opens one; `create()` starts a chat. With `agents`, call `browse(owner,query?)` to read `directory()` without switching. Use `previous()` and `more()` for pages of up to 50, `open(owner,id)`, `create(owner)`, `collapse(owner,id)` and `release()` when done. |
| `directory` | `directory.state()` reads live sidebar data. Declare `sessions` for the current list, `directory.append()` for available additional pages and `directory.collapseSession(id)` for branches. With `management`, use `directory.pinSession(id,pinned)`. Declare `agents` for `directory.selectAgent(id)`, `projects` for the project label and `apps` for launcher items. |
| `management` | Add to the relevant declaration. Check `snapshot.management` for creation flags, archived Bots and budget limits, and each item's allowed actions. For the browsed directory, `sessions.pin(owner,id,bool)`, `rename(owner,id,name)` and `remove(owner,id)` require this declaration. No blanket write access. |
| `models` | `models.list()`, `select(id)`, `tools()` for tool model status, `manage(kind?)` to open host settings. No credentials. |
| `capabilities` | `capabilities.browse()` requests the active assistant's filtered skill and capability catalog. `directory()` exposes `loading`, `failed`, `items`; `toggle(id)` changes the selection, never sends a message. `release()` drops the subscription, not the selection. No tool schemas or implementation paths. |
| `chat` | `chat.status()` gives generation and upload state, plan counts, usage, thinking options, branch structure and change counts. Use `thinking(id)`, `branch(id,summarize?)` or `action(name)`. Names: `branches`, `system`, `transfer`, `fork`, `compact`, `cancelBranch`, `stop`, `pruning`, `review`, `earlier`, `latest`, `file`, `image`. Host pickers and dialogs stay in the host. Bot chat keeps its own controls. |
| `panels` | `panels.list()`, `select(id)`, `close(id)` for closable items. Preview entries also require `previews`. |
| `previews` | `previews.list()`, `select(id)`, `close(id)`, `retry(id)`, `move(id,"workspace" \| "auxiliary")`. Names and loading state, never file contents or paths. |
| `system` | `system.status()`, `image("brand")`, `system.refresh()`, `system.homeScreen()`, `system.approvals()`. The last opens the trusted review panel; it cannot grant permission. |
| `processes` | Declare this scope to receive `snapshot.processes` and use `processes.state()`, `open(presentation?)`, `close()`, `toggle(id)`, `stop(id)`, `next()` and `first()`. `open()` starts data sampling for a theme-owned view; `open("host")` asks the host to show the shared manager above other workspace surfaces. Sampling stops on close or when the browser page is hidden. The host scopes every request to the active project and validates stop handles. |
| Always present | `settings.pages()`, `settings.status()`, `settings.open(id)`, `settings.close()`, `views.show(id)` and `views.close(id)`. |

`snapshot.processes` contains manager state, process rows, resource samples and expanded group IDs. It does not expose host paths or raw process handles. A theme can call `open()` and build its own interface, or use `ProjectProcessManagerControl` for the shared optional UI. The default `presentation="host"` keeps the panel above host-rendered surfaces and follows the active theme palette. `presentation="theme"` renders the shared panel in the theme frame, where theme CSS applies, but host-rendered surfaces can cover it. A fully custom panel can use the process data and operations directly. The host never imports arbitrary theme CSS into its document.

```jsx
import { ProjectProcessManagerControl, sdk } from "@pinory/theme-ui";

function ProcessManagerButton({ page }) {
  return <ProjectProcessManagerControl sdk={sdk} state={page.snapshot.processes}
    sessionId={page.snapshot.sessions.find(item => item.active)?.id}
    className="process-manager-trigger" presentation="host" />;
}
```

To draw your own sidebar, declare `directory` plus the data scopes you use, then subscribe to `snapshot.directoryControls` (also available via `directory.state()`). It contains neither project paths, edit drafts nor raw errors. To reuse the React controls, pass the snapshot to `directoryControls` and use only the returned `sidebar`, `agents`, `conversations` or `apps` props you need. Your theme decides their layout and interactions. The `directory` surface remains available when you want the complete host sidebar instead.

The built-in inline forms use `directory.menu(section)`, `directory.dismiss()` and `directory.editSession(id,action)`. A theme should only offer them when `canOpenAgentMenu`, `canOpenProjectMenu`, `canRename` or `canDelete` allows the action. The host currently reserves these inline forms for built-in themes; other themes can use the public `projects`, `agents` and `sessions` management operations above.

Unlike the live sidebar, `sessions.directory()` is the result of a browse request and can show another assistant's sessions without switching. With `agents` and `sessions` declared, show only results for the requested owner and search text. Supply `renderList`, `showRetry` and the controls in your theme. Release the previous directory before browsing a different assistant. See the [Cards example](examples/workspace-themes/cards.zip) for complete navigation.

```js
const p = window.pinory;
const owner = assistant.id;
function render({ directory: d }) {
  if (d?.owner !== owner || d.query !== search.value.trim()) return;
  if (d.failed) showRetry();
  else renderList(d.items, d.loading);
}
function browse() {
  if (!p.sessions.browse(owner, search.value)) showRetry();
}
const stop = p.watch(["directory"], render);
const feedback = p.subscribe((_, e) => {
  if (e.type === "operation" && e.command === "sessions.browse" && e.id === owner && !e.ok) showRetry();
});
render(p.snapshot());
assistantButton.onclick = search.oninput = retryButton.onclick = browse;
closeButton.onclick = () => { stop(); feedback(); p.sessions.release(); };
```

### Place host components

Set `data-pinory-view` on a sized empty element or call `p.views.mount(id, element, layer)` and keep the returned detach function. The SDK tracks geometry, resizing and scrolling. Call `p.views.layout()` if needed during animations. Each live view may be visible only once.

| View | Content |
| --- | --- |
| `directory`, `conversation`, `inspector` | Project and session directory, chat, auxiliary panel |
| `directory-backdrop`, `inspector-backdrop` | Optional dismiss buttons for an overlaid side panel. Place the backdrop above the main view and the matching panel above the backdrop. Keep the toolbar outside the backdrop. |
| `conversation-content` | The intact conversation without shell navigation. The theme provides the buttons that open the directory and inspector. |
| `conversation-body` | Chat without the assistant toolbar. Build your own with `chat`; the host keeps the editor and its tools. |
| `conversation-tools`, `conversation-history`, `conversation-composer` | Independently sized trusted conversation tools, scrolling messages, and the draft editor with send, attachments and status. Place these instead of the whole chat, not alongside it. Allocate enough height for input and status, including on a narrow screen. |
| `conversation-details`, `conversation-editor` | Alternatives to `conversation-tools` and `conversation-composer`. Keep host detail panels and the real editor but draw both toolbars yourself. Voice, sending and queueing drafts stay in the editor. |
| `applications-content`, `inspector-content` | App and auxiliary content without the host tab strip. Use `apps`, `panels` and `previews` for your own controls. |
| `applications` | Grouped app area with tabs and previews |
| `tabs` | Optional shared app, preview and settings tabs without sidebar buttons. The theme provides its own navigation around this strip. `applications` then shows only content. Honor `show` events when switching views. `snapshot.companion` indicates whether the chat pane is open. `views.close("conversation")` collapses it without ending the chat. |
| `tab.id`, `"controls:" + tab.id` | Individual app and its host actions. Individual windows replace the grouped area |
| `settings`, `settings-content` | Full settings, or the form with validation and save actions but no category navigation. The active navigation item identifies the category; the form does not repeat it as a title. Use at most one. |

To draw your settings navigation, read `p.settings.pages()` and use `p.settings.open(id)` from a user action. Use the returned IDs, for example `modelManager` for Models and `skillManager` for Extensions. Each entry also contains `label`, `active`, `dirty` and `pending`. `snapshot.settingsNavigation.busy` tells you to disable navigation. You can translate the labels in your own catalog. Opening another page still runs Pinory's normal unsaved-work checks.

Installed themes may place `settings-content` for Themes, Default apps and Project storage. The region must be at least 200 × 160 CSS pixels, completely on-screen and unobstructed; otherwise Pinory presents full settings. Other settings, including account, models, extensions and permissions, take over the page in installed themes. Keep login and authorization controls outside the theme.

Conversation regions can be moved or temporarily hidden without remounting the transcript or losing the draft. The SDK does not return message text, pending input, attachments, or settings form data. In immersive and restricted app views Pinory keeps control of the presentation.

While `hasPreviews` is true use `applications` or `applications-content` with your own tabs, not individual app windows alongside them. `views.close("applications")` closes only the current preview or active app, subject to unsaved-work confirmation. Pinory controls the full stage for an immersive mobile app. A theme can request a right drawer by placing `inspector-backdrop` and the requested conversation or inspector together. Pinory uses only the panel width, keeps the game or app underneath, and controls the backdrop and close action. Without a usable drawer the panel fills the stage. Returning to the app reuses the same instance.

Mark a floating frame with `data-pinory-cover`. Assign layers with `data-pinory-layer`, for example 10 for a frame, 11 for its content and 20 for a popup. A higher cover clips the live surfaces below it. Match the CSS stacking order in your page. Up to 96 regions including covers can be visible at once. Hiding a window is not closing an app.

### Appearance, language and layout

The first `palettes` entry is the default. Offer background color and wallpaper through `customization`. `wide` and `narrow` can specify their own `wallpaper` and `layoutOptions`. Read `preferences.layout?.wide` or `preferences.layout?.narrow` and apply the selected choices in your script. CSS variables use the color key prefixed with `--`, such as `var(--accent)`. Leave the page transparent where the host wallpaper should show through.

Declare `"localization":{"defaultLanguage":"en"}` and define the complete dictionary in `locales/en.json`. Add translations in `locales/zh-CN.json`, `locales/de.json` and so on. Use `{"$text":"name"}` in the manifest and `p.t("name")` in code. The theme follows Pinory unless overridden in its settings. Each key resolves through the selected tag, parent tags, English, then the theme default. Theme dictionaries do not replace [host or app language packs](interface-language.md).

List layout keys in `frontend.state`, for example `["divider"]`. Read `p.state.get("divider")`. Wait for `snapshot.writable` before calling `p.state.set("divider", 42)` at the end of a drag. Pass `undefined` to remove a key. Do not save every frame. Check `snapshot.error` for read or write failures. Declare up to 32 keys. Layout data is JSON limited to 64 KiB and depth 8. Keep credentials and business records out of it.

Pinory combines rapid changes by key. A new value replaces the entire previous value at that key, not individual fields inside it. Use separate keys for independently edited controls. Pinory displays a brief notice if reading or saving fails.

## Installation and selection

| Layer | Theme directory | Theme data |
| --- | --- | --- |
| System | `resources/themes/<id>/` | `resources/.pi/data/theme.<id>/` |
| Global | `<PINORY_HOME>/.pi/themes/<id>/` | `<PINORY_HOME>/.pi/data/theme.<id>/` |
| Project | `<project>/.pi/themes/<id>/` | `<project>/.pi/data/theme.<id>/` |

One folder is one theme. Installing a theme does not put its program in the account database or change the theme for all projects.

The default theme remembers resized panel widths. The desktop theme remembers the right dock width, shortcut positions and the last 64 manually moved or resized windows. Reopening an app fits its window to the current screen. Restoring a layout never launches an app.

- Personal deployments follow global settings by default. The owner saves the theme and its preferences globally, even when the current project runs in isolation. In an account-managed deployment, isolated projects save only to the current project and do not show a scope selector. Projects with full host access can also follow and save global settings. Signing in to an online service alone does not make a deployment managed.
- Only system and global themes can be shared. A theme installed only in a project requires project-only settings and is never moved to the global directory by selecting it. Returning to global clears only the current project's independent choice and corresponding preferences. No other project is scanned and no layout is removed. Installing or removing global theme packages requires full host access in the current workspace, not an account administrator role.
- Palette, wallpaper and language follow the selection scope in `preferences.json`. Layout changes go to the current project's `state.json` only. Missing layouts fall back to the same origin's global then system data.
- Switch themes before uninstalling. Inspect damaged directories before replacing them: they may contain work in progress. Keep the theme ID stable across updates of the same marketplace product.

## Package and recover

The author kit packages and validates automatically. For plain themes or your own build pipeline, run from a Pinory checkout with development dependencies installed:

```sh
node scripts/package-theme.mjs ./my-desk ./my-desk.zip
node scripts/validate-workspace-theme.mjs ./my-desk.zip
```

Use a new output file. The packager includes only the manifest, dictionaries and declared resources, then runs the install validator. Put `theme.json` at the ZIP root, limited to 48 KiB. Web files and images are limited to 4 MiB each and 8 MiB combined. Use static PNGs under `assets/` with at most 4096 pixels per side and 8,388,608 pixels in total. `previews.wide` and `previews.narrow` each allow 384 KiB and 1280 pixels per side. Include up to 16 dictionaries of 32 KiB and 160 keys each. To publish, select the installed theme in **My publications** in the Extension Store and set its release version.

Theme scripts run in an isolated page without direct access to host DOM, backend APIs, external resources or user files. Pinory handles login, approval and recovery. Isolation does not establish author trust. Install trusted themes and never enter passwords in theme-drawn forms. On script errors, timeouts or invalid layouts Pinory attempts to fall back. If the built-in theme is unavailable, the host workbench keeps conversations and settings accessible. After a transient loading failure, the workbench retries the theme when it reconnects, without reloading the tab. If the workspace remains inaccessible, open `/safe-mode` on the same Pinory origin to restore the default theme.

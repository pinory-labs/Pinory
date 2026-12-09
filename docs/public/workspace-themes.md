# Create and install a workspace theme

**English** · [简体中文](workspace-themes.zh-CN.md)

A theme is an independently installable ZIP, not a host patch. Put `theme.json` at the archive root with the declared desktop or mobile surface and only the files it references. Local styles, artwork, wallpaper and previews are optional. A theme may ship only its desktop layout: mobile then uses Pinory's default mobile theme, and vice versa.

Give your Agent the [v3 JSON Schema](schemas/workspace-theme-v3.schema.json) and a working package. Start from the [workbench ZIP](examples/workspace-themes/workbench.zip) to reuse complete controls, the [cards ZIP](examples/workspace-themes/cards.zip) to compose your own views, or the [desktop ZIP](examples/workspace-themes/desktop.zip) to combine them. The unpacked manifests are also available: [workbench](examples/workspace-themes/workbench.json), [cards](examples/workspace-themes/cards.json) and [desktop](examples/workspace-themes/desktop.json).

```text
river-desktop.zip
├── theme.json
├── styles/
│   └── river.css
└── assets/
    ├── river-wide.png
    └── river-phone.png
```

## Manifest and interaction

Use UTF-8, `format: "pinory-workspace-theme"` and `schemaVersion: 3`. The manifest limit is 48 KiB. An ID starts with a lowercase letter, uses lowercase letters, digits and hyphens, and has at most 48 characters. Keep the ID across releases. `name` can be a short literal or a localized label. The format version is independent of the package release version. Undeclared fields are rejected.

The theme composes the authorized datasets and public host controls. It can choose navigation, where a chat opens, how app entries look and how a declared interaction changes presentation. Keep a desktop theme's arrangement and private user preferences in its theme data. Shared application facts and authorization belong to the host. A layout is not permission to inspect another project's files or collect keystrokes. Use the supported theme contract; do not ship arbitrary host-page scripts.

Set `wide.layout` or `narrow.layout` on each surface you implement. An empty layout uses the standard columns. Use `directory` to rearrange the directory, `grid` for custom pages or `windows` for a wide floating-window layout. A single layout cannot use both `grid` and `windows`. In a grid, `initial` selects the home page; each of the 1–12 pages defines an ID, name, tracks and cells. Keep all required host views reachable. Navigation may change pages without closing an app or discarding its draft.

For a list, bind `source`, render each record with `children`, and optionally set `filter`, `empty` or `limit`. `menu` declares a trigger and children; `slot` can mount only once in its owning panel. Use `layout.interactions` for event handling: the first matching rule wins, so place an unconditional fallback last when required. For example, a task button can minimize the front window and otherwise focus the selected window. See the desktop manifest for the complete rule.

Store declared private keys through the theme data interface. The host stores at most 64 KiB for one theme per project in `.pi/data/theme.<id>/state.json`. Switching themes or entering safe mode keeps this state. A different product cannot take over another theme's data by reusing the same ID. Uninstallation cleans applicable accessible project state when no remaining installation uses it.

Theme labels can use static catalogs. A theme can provide its own palettes, backgrounds and supported preferences, so choose defaults that work without any extra artwork. Here's the localization shape:

```json
{
  "name": {"$text": "title"},
  "localization": {
    "defaultLanguage": "en",
    "catalogs": {
      "zh-CN": {"title": "清爽工作台"},
      "en": {"title": "Quiet Workbench"}
    }
  }
}
```

Example layout declarations:

```json
{
  "bottom": [
    { "container": "column", "children": [{ "block": "project" }, { "block": "changes" }] },
    { "block": "activity" }
  ]
}
```

```json
{
  "columns": [{ "weight": 1 }, { "pixels": 260 }],
  "rows": [{ "pixels": 160 }, { "weight": 1 }],
  "inset": 24,
  "cells": [
    { "column": 2, "row": 1, "title": "Projects", "content": [{ "block": "projects", "display": "list" }] }
  ]
}
```

```json
{
  "node": "list",
  "source": "navigation",
  "filter": { "field": "type", "is": "directory" },
  "children": [{
    "node": "button", "action": "open", "label": "Open sessions", "state": "expanded",
    "children": [{ "node": "icon", "value": "menu" }, { "node": "text", "value": "Sessions" }]
  }]
}
```

Install from theme settings; verify desktop and mobile separately, including any missing surface. Test switching without losing the active session. A broken selected theme should recover to the system default; `/safe-mode` provides a separate recovery route. A theme cannot bypass authentication or host-controlled approvals. See [startup recovery](startup-runtime.md) and [interface language](interface-language.md).

## Design each surface

`narrow` applies at viewport widths up to and including 980 CSS pixels. Pinory selects the surface on resize. A missing surface falls back as a whole, including its palette and background. Each declared surface can supply its own `ui.looks`, `ui.panels`, `regions`, `stylesheet`, `wallpaper` and `layoutOptions`. `previews.wide` and `previews.narrow` are screenshots of the matching surface; use a static PNG up to 384 KiB and 1280 pixels on either side.

A grid needs all five views somewhere on that surface: `directory`, `conversation`, `applications`, `inspector`, `settings`. Within a page each view can appear once. Each page accepts up to eight tracks per axis and sixteen non-overlapping cells; coordinates start at one. A cell contains either `surface` or `content`. Use `onSelect.stay` to keep a menu page after a selection, or `onSelect.page` to navigate to a page containing the selected view. In a window layout, put content in `layout.canvas` and window controls in `ui.panels.window`.

Reuse the standard panels by omitting optional replacements. For a custom `chat` or `bot-chat`, retain `chat-history` and `chat-composer`. A custom `composer` needs `composer-input`, `composer-submit` and `composer-tools`; it can position these controls without reading the draft. A custom `settings` panel arranges navigation; the host keeps forms, saving and discard confirmation. A theme cannot intercept approvals or credentials. Lists of apps expose `pinned`, `pinLabel`, the app's own `icon` and the `pin` action. A `box` with `reveal: "hover"` also reveals a control on keyboard focus and keeps it accessible on touch.

The `inspector` panel receives `chat`, `review` and `extension` tab records. The review tab remains available, but its panel starts closed. Selecting the tab or a current-change shortcut opens it; closing it hides the panel. Its open state lasts while navigating sessions in the same project and resets when the project or signed-in user changes. Preview and opened review records may provide a per-tab `close` action. Put a `button` with `action: "close"` inside that tab's list item to render its close control; records without the action have no close button.

## Define gestures and remember positions

For a simple preference, declare its key in `ui.state`. A `state-button.change` writes a JSON scalar; omitting both `value` and `program` removes the key. Use `whenState` to test its value or existence. For computed preferences, declare named `ui.programs` with `args` and `body`. For example `{"args":["previous"],"body":["not",["var","previous"]]}` toggles a value. A program can call another program but cannot recurse. Each surface supports up to 32 programs, eight arguments per program, and collections of at most 1024 items.

For draggable items, attach `scene` to a labelled `list`. The **theme** chooses alignment, collisions and keyboard steps. Sizes and positions are CSS pixels. The browser provides the following inputs:

| Binding | Arguments | Return value |
| --- | --- | --- |
| `arrange` | Viewport size, item metrics `[width,height,gap]`, visible regions, item layout keys, saved state | `[[canvasWidth,canvasHeight], [[x,y], …]]` in item order |
| `edit.move` | Candidate position, initial position, canvas size, item metrics, visible regions, other item positions | `[x,y]`, or `null` to retain the initial position |
| `edit.commit` | Previous value of `edit.data`, item layout key, confirmed position | New value for that declared state key |

Each region is `[x,y,width,height]`. Set `edit.step` and `edit.instructions` for keyboard users. Preview moves stay in the browser; dropping or confirming with the keyboard commits the result. These rules have no network, file, DOM, global keyboard or chat input access. See the working [desktop manifest](examples/workspace-themes/desktop.json).

## Validate and publish

`palettes` accepts 1–12 entries; the first is the default. `layoutOptions` accepts 1–6 groups per surface with 2–6 choices per group; the first choice is the default. Options override declared look properties and cannot add actions or permissions. Appearance preferences follow the browser, account and theme. The project's list of pinned apps is shared across themes; the position of each icon belongs to the theme.

Use UTF-8 for stylesheets, up to 4 KiB each. The allowed parts, properties and values are restricted; see the [desktop stylesheet](examples/workspace-themes/river.css) and [card stylesheet](examples/workspace-themes/field.css). Do not include external URLs, scripts, arbitrary selectors, fonts or SVG. Static PNG wallpaper is limited to 4 MiB, 4096 pixels per side and 8,388,608 pixels in total per image. Referenced resources together may occupy 8 MiB; the ZIP limit is 8 MiB plus 128 KiB and 32 entries including directory entries.

From a source checkout with dependencies installed, run `node scripts/validate-workspace-theme.mjs "./my-theme.zip"`. This uses the install validator without changing the active theme. Install locally in **Settings → Themes**, then test the keyboard, pointer and touch paths. To publish, select the installed theme under **My publications** in the extension marketplace and submit its release version. A buyer installs it into the theme library, then selects it in Settings. A confirmed update to the same marketplace product keeps its project layout data.

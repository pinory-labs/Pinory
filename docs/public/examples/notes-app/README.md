# Notes: business HTTP and an editable draft

**English** · [简体中文](README.zh-CN.md)

For a [marketplace release](../../marketplace-offline-dependencies.md), keep the built UI, server, assets and production lockfiles. Leave out `node_modules` and downloadable archives. Test opening a note and editing a draft in a new project before reporting success.

This independently installable app uses the official MCP Apps SDK to connect the page to the host. The page reads and writes notes over HTTP. Agent tools use the MCP server; both paths reuse `note-store.mjs` for persistence and conflict checks. A page load does not connect to backend MCP or call a model.

## Build and install

1. With development dependencies installed in the Pinory checkout, run `npm ci` and `npm run build` in this directory. When building a copy outside the checkout, set `PINORY_SDK_ROOT` to the checkout root first. The build bundles the draft helper into `ui/client.js`; the installed App does not load anything from Pinory source paths.
2. From the Pinory checkout with its development dependencies installed, run `node scripts/package-app.mjs /path/to/notes-app /path/to/notes-package`. Replace both paths; the output must be separate from the source. [Preview and install](../../extension-contract.md#build-install-and-verify) the output directory, not the source tree or its `node_modules`. Enable the package and open Notes Example.
3. Edit and save a note. Confirm that another open view receives the update without overwriting its unsaved draft. Backend reads use `packageDir` for assets and `pinory.data.project` for saved notes. Ordinary editing works even when MCP isn't connected.

## Test a visible UI tool

`ui/client.mjs` declares tools before connecting and implements `onlisttools` and `oncalltool`. Discover the **current instance** with `app_ui({ action: "list" })`. Call `read_view_context` with `{}` to get the actual draft, saved version and `dirty`; pass that draft as `expectedDraft` when calling `set_draft` with the new `text`. A mismatch is a conflict: inspect the current draft before trying again.

`set_draft` edits the textarea without saving or calling a model. Strings are limited to 100000 characters. `saved: false` describes this operation; if the draft already equals the saved text it need not be dirty. If only the context notification failed, the reply can report `contextPublished: false` after applying the edit. Do not repeat the edit blindly. Closing the page revokes its UI tools; discover the new instance when reopening.

Ask the Agent to save and close Notes. It calls `app_ui` with `closeMode: "save"` and the example reuses the Save button's HTTP operation. Reopen and check the note; edit the stored note from a second view to test that a save conflict preserves the draft. To deliberately discard a different unsaved edit, send `/discard-and-close pinory-notes-example:notes` as the whole chat message; reopening shows only the saved note. See [draft lifecycle](../../app-platform.md#draft-lifecycle).

Try the explicit Agent analysis action, then switch chats. The reply belongs in the originating session. Merely typing in the draft does not call the model. For file receiving, layouts, packaging and the reusable bridge see [apps](../../apps.md).

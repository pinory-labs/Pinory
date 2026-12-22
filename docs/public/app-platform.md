# App and plugin interfaces

**English** · [简体中文](app-platform.zh-CN.md)

Choose the interface by **where the code runs**. The page runs in an iframe and uses the UI bridge. A package backend runs as a managed module or business HTTP process. The host owns identity, permissions, model routing and durable Agent work. A skill does not acquire the page bridge by being packaged next to an app.

| What you need | What to use |
| --- | --- |
| Read or change the app's own data | An authenticated business HTTP endpoint backed by the app's storage |
| Get the host language, theme, safe area or current app context | The UI handshake and subsequent context-change notifications |
| Act on a visible draft | A UI tool implemented by the open view; discover its instance first |
| Let an Agent invoke a reusable business action | An explicit MCP tool using the same business implementation |
| Call a model or delegate a conversation | The supported host operation with the originating context and permissions |
| Read a shared original | A stable file reference and an authorized file operation |
| Preview a file without launching the main App | An optional [document preview entry](document-previews.md) |
| Continue working after a window closes | An explicitly enabled project service |

`await client.listProjectModels()` returns the active project's chat and image model identifiers, labels and defaults. Use `model: { provider, modelId }` and optionally `imageModel: "provider/id"` from those lists with `client.startAgent` in an `app` or `temporary` conversation. The choice leaves the project default and the current sidebar conversation alone. Unavailable selections fail instead of silently switching. Current, existing, dedicated and delivery sessions cannot override the model.

## Layout and mobile safe areas

With `presentation.mobile: "mobile-immersive"`, the app opens without workspace navigation on phones, both in a browser and in the installed Web App. Set `presentation.layout` to `immersive` to paint to the screen edges, and use the viewport measurements to keep controls clear of cutouts and the host menu. Choose **Return to workspace** in that menu to bring back navigation without restarting the app. An exclusive app keeps its dedicated view.

Declare the intended mobile presentation and layout in the manifest. With `presentation.layout: "safe"`, size the content to the space the host gives it. Do not reserve the same navigation or gesture inset twice. An edge-to-edge layout must put interactive elements inside the safe bounds. Read the current host context again on layout and theme changes without recreating the whole editor.

```css
html, body, #app { width: 100%; height: 100%; margin: 0; }
.app-surface { position: relative; width: 100%; height: 100%; background: #0b1321; }
.app-content {
  position: absolute;
  left: var(--pinory-usable-x, 0px);
  top: var(--pinory-usable-y, 0px);
  width: var(--pinory-usable-width, 100%);
  height: var(--pinory-usable-height, 100%);
  overflow: auto;
}
```

## Open, share or install

The workspace, dock and home screen display the [App icon](apps.md#app-icons) or the generic icon when unavailable. Pinory serves PNGs for home-screen icons and the manifest. Launch metadata can load before sign-in; opening business data still requires authentication.

Use the bridge for a host-supported navigation, sharing or installation command. Check capabilities rather than guessing from device type. A dedicated launch can bind a project, app and conversation, with optional Agent chat in exclusive mode. Clearing a dedicated conversation deletes its message history and branches, not the app's business data. See [iOS](iphone.md) and [Android](android.md).

For a standalone SPA, replace its storage/host adapter and bundle its own frontend. The [standalone example](examples/standalone-web-app/README.md) demonstrates the boundary. The [worker example](examples/wasm-worker-app/README.md) shows how to release a browser-side computation when a page closes. For backend and iframe API availability, see [extension interfaces](extension-api.md).

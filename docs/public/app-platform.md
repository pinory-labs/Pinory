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

## Browser computation

For single-threaded WebAssembly in a dedicated Worker, declare both `wasm` and `dedicatedWorker` in the App view's [runtime declaration](apps.md). The host's CSP enables WebAssembly compilation and classic Blob Workers separately. It does not enable JavaScript `eval`, URL Workers, or access to the host page's origin.

After `await client.runtimeCapabilities()`, check `capabilities.dedicatedWorker.limits.wasmBlobClassic`. When both capabilities are declared, the same sandbox that runs the App tests an actual function inside each Blob Worker type. `blobClassic` and `blobModule` report startup alone; `wasmBlobClassic` and `wasmBlobModule` report execution. A failed combined test can include `wasmBlobClassicFailure` or `wasmBlobModuleFailure`. Required capabilities still apply individually. Check the combined result before starting your engine and provide a fallback or a clear error.

Bundle the Worker as a self-contained classic script. Fetch packaged Worker code and `.wasm` from the App's asset base, report HTTP failures separately, and pass the WASM bytes to the Worker. Stop the Worker and release its Blob URL when you no longer need it. An App supplies its own WASI shim if needed; the shim's virtual files do not provide access to real project files. Do not assume module Workers, shared memory, persistent browser storage, or background execution after closing the view. Start with the [WASI Worker example](examples/wasi-worker-app/README.md).

For large packaged assets, optionally bundle `loadAppAsset()` from `resources/extension-runtime/app-assets.ts`. It reads a relative package URL and returns an `ArrayBuffer`. Pass `onProgress({ received, total })` to show a percentage when `total` is known or downloaded bytes when it is not, and pass the view's `AbortSignal` to stop reading when it closes. Show initialization separately after downloading, and allow the user to retry a failed load. Apps using their own loader can keep it; Pinory does not automatically add a progress bar to an App's fetches.

The helper reads through the workspace's HTTP cache without giving the sandbox access to workspace APIs. After a Pinory restart, reopening the same package revision in the same project, view and login session keeps the cache address. An update changes the address; the browser manages space and eviction. An App fetching directly inside its sandbox cannot count on sharing that cache across windows. This does not cache project files or provide offline access to the workspace.

## Files

Use `client.files` for [original documents](apps.md). Opening and saving work the same way for small and large files. A project path is relative to the project root. Authorized shares and extension data use `pinory-share://` and `pinory-data://` references. Keep these references in the browser, not container or server paths.

### Large files

- `client.files.select()` opens the host picker and returns `{ cancelled: true }` or `{ cancelled: false, file: { path, name } }`. It does not read the file. A reference received through Open With works too. To import a file from the browser device, use a file input; the resulting `File` does not have a writable Pinory reference.
- `client.files.stat(path, { signal })` returns `{ path, name, size, version, readable, limits }` without reading file contents. `limits.saveMaxBytes` is present only when the project has a configured single-file save limit; it does not promise write permission or report remaining project quota.
- `client.files.read(path, {}, { signal, onprogress })` returns `{ version, size, body }`. A full read is requested in sequential ranges of at most 4 MiB, with one active range at a time; the SDK does not buffer or cache the complete file. Progress is cumulative bytes. Read or cancel the `ReadableStream`. For an explicit range, pass `{ range: { start, end }, version }` with zero-based inclusive offsets and the version from the first read; this remains a single range request. Do not combine data from different versions. `size` is the size of the original, even on a range read. A failed transfer exposes `status`, `fileCode`, `transferId`, `bytesTransferred` and `failedOffset` on its error when available.
- `client.files.save({ path, content: blob, version }, { signal, onprogress })` saves the original without a picker. Use the version returned by the same file API.
- `client.files.saveAs({ name, content: blob }, { signal, onprogress })` opens the host destination picker. A new target is created without overwriting; replacing an existing target requires confirmation and an unchanged version. The picker checks metadata, not file contents. **Download to device** returns `download-started` instead of rebinding the draft.

Progress is in bytes and can reach 100% before the save is confirmed. Only rebind to the returned path and version on `status: "saved"`. Cancellation and downloads do not change the original or the draft. Keep the draft on a conflict or unknown write outcome; do not replay the write or try a different transfer method.

Managed transfers serve ordinary App views. On supported local Linux filesystems, they can read authorized project files, shared originals and App data. Linux replaces only files owned and writable by the Core account without group or other access or special mode bits. With the Windows native adapter, local NTFS project files and App data can be read, and ordinary project files can be saved or replaced. Replacement preserves the original owner, group and access rules; files with unsupported metadata, such as alternate data streams, can be saved under a new name instead. Windows does not support managed access to registered local shared roots. Writes require a project destination on the same writable volume as Core's private staging. Version checks detect changes before commit; they do not guarantee atomic version comparison with external editors. External protocol sources and delivery-only views are not part of this editing API. The macOS release does not include the native adapter. Downloading to the device is separate. `capabilities.files.limits.managedBinary` is a host hint, not permission for a specific reference or a guarantee that an original can be overwritten.

This browser API is separate from [native access in authorized backends](file-sources.md) and [Bot files and deliveries](bots.md). Project storage quotas and filesystem limits still apply. The App decides what it can render or edit. Sending an App-to-App copy with `shareFile()` has its own 15 MiB limit; it is not an original-file read or write.

## Draft lifecycle

For an editable App, bundle `bindAppDraft` from `resources/extension-runtime/app-client.ts`. Bind the draft to `client.app` (or your own MCP `App`) before awaiting the bridge handshake. Call `draft.publish()` after the handshake and each state change. `read()` must return `{ revision, dirty }`; advance the integer revision for every edit or document replacement, not when saving that same revision.

Supply `save({ revision, signal })` only if the App can save to its existing destination. Reuse the same version-checked business operation as the Save button. Return `saved` only after the write is confirmed; the reported draft must also be clean. Return `conflict`, `needs_save_as`, `cancelled`, `busy` or `save_failed` when appropriate. Honor the signal and never open a picker, overwrite a conflicting document, or retry a write with unknown outcome. Implement `freeze(true)` synchronously across manual edits, UI tools and programmatic updates; the SDK calls `freeze(false)` if closure does not complete. Call `draft.dispose()` on teardown. The protocol does not send draft content to the host and is not an Agent-callable UI tool.

Legacy Apps can continue reporting `structuredContent.dirty` for ordinary closure. See the [Notes implementation](examples/notes-app/README.md) and the [Agent close modes](apps.md#let-an-agent-operate-an-open-view).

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

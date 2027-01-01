# Run a WASI module in an App Worker

**English** · [简体中文](README.zh-CN.md)

Text Workbench is a small editor for testing a reusable pattern: fetch bundled assets in the App iframe, transfer bytes to a classic Blob Worker, and keep one WASI Preview 1 reactor alive for repeated operations. The module reads and writes only memory-backed file descriptors. The App uses the [Pinory file bridge](../../app-platform.md#files) to open and save actual files. The example converts ASCII `a-z` to uppercase and leaves other UTF-8 bytes unchanged.

From a Pinory checkout with development dependencies installed, change to this example directory and run `npm ci` and `npm run build`. The `dist/` directory is the installable package. [Preview and install it](../../extension-contract.md#build-install-and-verify) in a test project. The build bundles the shim into a self-contained classic Worker and compiles `uppercase.wat` to a separate `application/wasm` asset. The installed package needs no compiler, Node dependencies, external URLs, or writable browser storage.

Throttle the connection to check how the editor shows download progress before it initializes the Worker. Fail the WASM request, then choose **Retry engine** to load it again without closing the editor. The example uses the optional packaged-asset loader described in [browser computation](../../app-platform.md#browser-computation).

On a Core with [managed file operations](../../app-platform.md#large-files), open a project `.txt` file, convert it twice, and save. Edit the original from another editor, then save the App draft again: the original must stay untouched and the draft must stay visible. Cancel **Save as**, then use it again to choose a new path; after success the next **Save** must update the new file only. Switch away and back without losing the draft, then close and reopen the App to check work was saved. This demo editor keeps text in memory and accepts up to 15 MiB; the Pinory file transfer itself has no such limit. It does not promise draft recovery after a browser restart.

Apps can use another WASI implementation matched to their module. The bundled shim implements a subset of Preview 1; check the imports your module needs. Use the same verification on the target browser and deployment before advertising support. See [browser computation](../../app-platform.md#browser-computation) for the host contract and limits.

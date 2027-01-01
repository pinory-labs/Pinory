# App SDK Boundary

This directory names the public App authoring boundary in the SDK layout.

The current App browser, MCP and platform contracts remain implemented in
`resources/extension-runtime/` so the host and packaged App use one source of
truth. They are bundled into an App when used; they are not imported from the
Pinory source tree at runtime.

For editable views, see [draft lifecycle](../../docs/public/app-platform.md#draft-lifecycle)
and the [Notes example](../../docs/public/examples/notes-app/README.md).
Use [`client.files`](../../docs/public/app-platform.md#large-files) to select,
read, save and save as. The host selects the storage adapter based on the
file source and authorization, not the file size. This is the browser
interface. Authorized backends should use their
[native filesystem view](../../docs/public/file-sources.md) for file processing.

When the App contract is split into a versioned author package, its public
entrypoints will be added here without changing the host runtime contract.

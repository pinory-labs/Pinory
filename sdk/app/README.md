# App SDK Boundary

This directory names the public App authoring boundary in the SDK layout.

The current App browser, MCP and platform contracts remain implemented in
`resources/extension-runtime/` so the host and packaged App use one source of
truth. They are bundled into an App when used; they are not imported from the
Pinory source tree at runtime.

When the App contract is split into a versioned author package, its public
entrypoints will be added here without changing the host runtime contract.

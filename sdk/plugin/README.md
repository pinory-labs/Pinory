# Plugin SDK Boundary

This directory names the public plugin and Skill authoring boundary in the SDK
layout.

The current Node host, data-scope and background contracts remain implemented
in `resources/extension-runtime/` so the host and packaged extensions use one
source of truth. A plugin bundles the helpers it uses; it never loads Pinory's
private `app/` source.

When the plugin contract is split into a versioned author package, its public
entrypoints will be added here without duplicating the runtime implementation.

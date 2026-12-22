# Pinory SDK

`sdk/` is the author-facing SDK workspace for Pinory extensions. It is an
umbrella for stable author contracts, not a copy of the host implementation and
not a second runtime.

## Domains

- `theme/` contains the workspace-theme SDK, the optional `@pinory/theme-ui`
  React package and the buildable theme starter.
- `app/` is the App authoring boundary. Its browser and MCP contracts are
  currently implemented by the shared runtime in
  `resources/extension-runtime/`; they are not duplicated here until the public
  package surface is split and versioned.
- `plugin/` is the plugin and Skill authoring boundary. Its Node host and
  background contracts currently use the same shared runtime source for the
  same reason.
- `shared/` is reserved for framework-neutral contracts that are intentionally
  shared by more than one extension kind.

The directory layout is deliberate: a theme SDK is not the App SDK, and the
optional React helpers are not a second SDK. Each extension kind gets its own
public entrypoint when its contract is stable enough to publish.

## One source of truth

`resources/extension-runtime/` contains the runtime implementations and the
shared contracts used by the host. It is not an installed-extension import path.
When an App or plugin needs one of those helpers, the package build includes the
required helper in the extension bundle. The host and author contracts are
checked together instead of maintaining two hand-edited copies.

Theme authors can use either of the two forms of the same contract:

1. plain browser code through `window.pinory`;
2. the optional React package `@pinory/theme-ui`.

The package adds no permissions and does not share Pinory's React instance.

Changes to an SDK contract require an explicit design decision, versioning,
tests, and synchronized public documentation.

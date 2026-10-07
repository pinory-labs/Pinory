# Applications

The shared directory model is documented in [directory-access.md](directory-access.md). This page describes the App protocol and its manifest fields.

An App is a UI-capable extension. Apps, plugins, and Skills follow the same
scope, configuration, authorization, and lifecycle principles. Each kind has
its own installation directories, registry and settings namespace. The
only product-level distinction is that an App declares a UI entry point and UI
interaction; a plugin or Skill may be headless. A renderer choice is an
internal host implementation detail and does not create a second App protocol.

## Package and discovery rules

Every App package has its own `app.json` manifest, including its UI views in `apps`. Its stable
key is `packageId:appId`. Packages are discovered in this order:

1. `resources/apps` (system, shipped with Pinory)
2. `userdata/.pi/apps` (global; follows `PINORY_HOME` when configured)
3. `<project>/.pi/apps` (project)

The later scope overrides an earlier package with the same package ID. A
broken overriding package remains visible as unavailable instead of silently
falling back. Enablement belongs to the App package and affects all its views.
Plugin enablement cannot change an App with the same package ID. `plugin.json`
does not declare Apps; neither registry scans the other kind's directory.

The catalog, open/close connection, state snapshot, invalidation, dirty state,
tab selection, pinning, and list/icon favorites views are shared by every App.
Opening an App does not create a chat session or invoke a model.

The common-app list shows the package ID below the App label when the package
display name matches the App label. The Files App displays `文件` and `pinory-files`.

The App package uses the same configuration contract as a plugin: `configSchema`
and `uiHints` provide the standard settings form, while `configPanel` can
provide a package-owned settings UI and RPC entry. Selecting an App in the
Applications category shows its own settings. The shared `ExtensionConfigForm`
renders both App and plugin schemas. Shared backend modules implement schema
defaults, merging, difference storage, UI hints, panel assets and panel process execution.

App enablement and configuration live in `settings.json` under
`apps.entries.<packageId>.{enabled,config}`. Plugin settings remain under
`plugins.entries`. System and global Apps inherit schema defaults, global
settings, then project overrides; project-installed Apps read and write only
project settings. Saving writes only differences and reloads App resources and
attached Skills. Config changes invalidate only that App package's connections.

App settings endpoints are `/api/apps/settings`, `/api/apps/config-panel` and
`/api/apps/config-panel/rpc`. A custom panel receives
`window.__PINORY_CONFIG_CONTEXT__` with `kind`, `projectId`, `packageId`,
`scope`, `settingsUrl` and `rpcUrl`. RPC input contains `method`, `payload`,
`projectDir`, `appDir`, `extensionDir`, `dataDir` and the effective `config`.
Panel edits can notify their parent with
`{ type: "pinory:app-config-dirty", packageId }`. They use the same execution
authorization and runner as plugin panels, with an App principal.

## Declaration

```json
{
  "id": "example-app",
  "name": "Example app",
  "directoryAccess": "data",
  "dataScopes": ["project", "global"],
  "apps": [{
    "id": "example",
    "label": "Example",
    "icon": "app",
    "entry": "./app/index.html",
    "adapterVersion": 1,
    "instanceScope": "project",
    "storageVersion": 1,
    "dataScopes": ["project"],
    "initialState": { "items": [] },
    "stateSchema": {},
    "actions": []
  }]
}
```

`directoryAccess` is the maximum filesystem layer: `data` means only the
package's declared data roots, `project` means the current project, and
`unrestricted` adds no directory boundary. `dataScopes` names which private
data layers the package or App requests. The host filters those names by the
installation scope before calculating paths:

| Installation scope | Available private data layers |
| --- | --- |
| project | current project only |
| global | current project and user-global data |
| system | current project, user-global, and system data |

Private roots sit immediately under `.pi/data`: `app.<packageId>`,
`plugin.<pluginId>`, and `skill.<skillId>`. The type prefix prevents identical
IDs in different extension kinds from sharing state. The installation scope is
the maximum data layer: project packages can declare only project data, global
packages can declare project and global data, and system packages can declare
all three layers. Views inherit the package directory and data declarations and
may narrow them. Global App state requires the `global` data layer;
a project-installed App cannot select global `instanceScope`. System data is a read-only resource namespace. A global
extension can keep project-local data and shared user data, which is the
required model for extensions such as memory.

The host computes every root from the package identity. `directoryRoot` is an
internal narrowing value only; a caller-supplied path outside the computed
root is denied. The effective roots are always:

```text
declared data roots
  intersect installation-scope roots
  intersect project permission roots
  intersect isolated-runner roots
```

If the intersection is empty, the operation is denied. `isolated-strict`
therefore cannot be bypassed by declaring `global` or `system` data.

## Connection and state protocol

The UI opens `POST /api/apps/open` with `{ projectId, key }`. The host resolves
the catalog entry, creates a short-lived connection, and returns the App
definition, a state snapshot, and a view URL. The token remains in the host;
the App receives only the opaque message channel.

The supported messages are `read`, `save`, `action`, and `dirty`. Saves use an
expected `revision` and an idempotent `requestId`. An action is accepted only
when declared in the App manifest and validated against its input schema.
State is stored atomically below:

```text
<project>/.pi/data/app.<packageId>/<appId>/<instanceId>/state.json
userdata/.pi/data/app.<packageId>/<appId>/<instanceId>/state.json
```

Installation directories remain read-only. State files reject links, traversal,
unsafe JSON properties, oversized payloads, and schema mismatches. Connection
expiry, package changes, project switches, disablement, and uninstall invalidate
the tab and release its watchers.

## Files App

`文件` is the first system App and uses the same catalog and connection
contract. Its package is `resources/apps/pinory-files/app.json`, with key
`pinory-files:files`. It declares `showHiddenFiles` and `previewWrap` through
the standard configuration schema. The host renderer registration chooses its
Vue UI implementation; discovery and settings have no Files-specific branch.
Its file listing, preview, and editing draft are App UI behavior;
the right resource panel does not duplicate those views. Image previews use
bounded header reads and decode limits so the original image is never loaded
into the list view and oversized images fail closed.

There is no table demo App and no separate native/sandbox App architecture.

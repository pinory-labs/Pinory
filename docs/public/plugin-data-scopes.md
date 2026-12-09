# Extension data scopes

**English** · [简体中文](plugin-data-scopes.zh-CN.md)

Private storage belongs to an extension identity and a data scope. The host allocates paths; do not derive a project's data folder from the package path or process working directory. IDs of apps, plugins and skills live in separate namespaces.

| Scope | Directory | Purpose |
| --- | --- | --- |
| `project` | `<project>/.pi/data/<kind>.<id>/` | State and settings for one project |
| `global` | `userdata/.pi/data/<kind>.<id>/` | Explicitly shared state for this installation |
| `system` | `resources/.pi/data/<kind>.<id>/` | Read-only extension defaults |

`kind` is `app`, `plugin` or `skill`. Omitting `dataScopes` means `["project"]`, even for global or bundled installations. An empty list allocates no private data or default settings directory. A project package may declare only project data; a global package may also declare global data; a system package may declare all three. An out-of-scope declaration is rejected. Reading matching higher-level defaults is different from gaining a writable directory in those layers.

```json
{"dataScopes": ["project", "global"]}
```

Use `pinory.data.project`, `.global` or `.system` only when allocated. `data.default` prefers a declared project directory, then global regardless of array order. System data is never the default write target. For an external backend, parse `PINORY_DATA_DIRS`; do not invent an absent path. Use a host-provided lock or database transaction when multiple workers can update the same data. Check [backend interfaces](extension-backends.md) for details.

Private storage does not grant general project access. An extension delegated to an Agent retains its original permissions. A Bot's writable extension state belongs to its own authorized view, distinct from any read-only author data. Host-unrestricted native code additionally has the permissions of the OS account; use real isolation for untrusted code. See [security](security.md) and [Bots](bots.md).

Clearing project data removes the selected project's state, not the installed package or another project's data. Uninstallation and clearing data are different operations. Never store the only copy of a user's document in a rebuildable dependency cache.

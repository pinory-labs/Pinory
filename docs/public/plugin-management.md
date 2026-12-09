# Install and manage plugins

**English** · [简体中文](plugin-management.zh-CN.md)

Plugins and apps have separate manifests, directories, IDs and configuration namespaces. They share the mechanisms for permissions, data, settings, tools, skills, MCP and project services. Install a plugin when you need capabilities without a main workspace page. Select an app when users also need that page.

## Install, preview and enable

Import the finished package through extension management and review its type, identity, destination and compatibility. Keep the manifest at the ZIP root. A directory present on disk is not sufficient to load it: enable the package in the intended project. An installation at project scope is visible only in that project. For marketplace packages, verify [runtime targets](marketplace-offline-dependencies.md).

```json
{
  "plugins": {
    "entries": {
      "my-plugin": {"enabled": true, "config": {"limit": 10}}
    }
  }
}
```

The import preview and apply operations are separate. Preview is not installation or authorization. Only request overwrite after verifying the existing identity and the replacement. The manifest's config schema describes saved settings; use [host-rendered forms](configuration-panels.md) when ordinary fields suffice.

```json
{
  "id": "my-plugin",
  "name": "Example Plugin",
  "version": "1.0.0",
  "dataScopes": ["project"],
  "configSchema": {
    "type": "object",
    "properties": {"limit": {"type": "integer", "minimum": 1, "default": 10}},
    "additionalProperties": false
  },
  "uiHints": {"limit": {}}
}
```

## Permissions, background work and removal

Enable background operation separately when the extension needs schedules or listeners. Permission decisions are made by the host for the current project, source and operation; another extension's grants do not carry over. A skill or delegated Agent cannot escape its parent's permissions. See [security](security.md), [data scopes](plugin-data-scopes.md) and [background work](extension-background.md).

Disable a package to stop its operations without treating its project files as disposable. Uninstall it through the package manager to release its runtime and remove the applicable package-owned files and dependencies. Use project storage to inspect or clear the selected package's data without uninstalling its code. Installed global or built-in program bodies are not charged to a project's private storage.

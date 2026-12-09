# Inspect and stop project processes

**English** · [简体中文](process-management.zh-CN.md)

The project Agent can use `manage_process` to inspect registered commands, app or plugin workers, managed stdio MCP services and the bundled browser. Child processes belong to their managed execution tree. Use the project resource identity returned by inspection, not an arbitrary host PID.

Inspect first to determine which project and package own an entry and whether useful work is in progress. A resource can be idle but still retained for warm reopening. Stopping an active job can interrupt it. The host checks the current source, project and permission for `process.signal`; `cancelActive` permits cancellation of work within that authorized operation and grants no additional access.

An extension that asks an Agent for help does not acquire unrestricted project process management. Stopping a view, cancelling a job, disabling background operation and uninstalling a package have different effects. See [backend lifecycle](extension-backends.md), [background work](extension-background.md) and [browser cleanup](browser.md).

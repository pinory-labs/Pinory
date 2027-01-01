# Inspect and stop project processes

**English** · [简体中文](process-management.zh-CN.md)

Open **Project Task Manager** from the active theme's controls. The standard theme keeps its entry in the chat toolbar; the desktop theme uses its taskbar and its phone layout uses the bottom toolbar. A theme can draw its own panel or use the optional `ProjectProcessManager` from `@pinory/theme-ui`. The disclosure button expands child processes in place. Child rows are read-only: **Stop this run** stops the registered execution and its managed descendants, not a selected PID, a neighbouring job, or the project container. A shared extension backend has one usage row; stopping a member uses its own cleanup instead of terminating the shared host process. Manage scheduled or listening services with the extension's **Auto-run** setting. If Pinory cannot confirm cleanup, the task stays in the list instead of being reported as stopped.

CPU usage is sampled over an interval; one busy logical core is 100%. Memory is an estimate of resident memory, not a project or Docker container total. Shared pages may appear in more than one process. Sampling runs only while the panel is open and visible.

Closing a page or switching projects does not stop a running command. An Agent may run an installed CLI directly; it does not have to package it as an extension. Ordinary commands can set a time limit, subject to the execution policy; otherwise the Runner uses its default. When the command exits, the Runner reclaims its managed descendants, including children that still hold its output pipes. Stopping a run does not uninstall its CLI, clear cached dependencies or delete saved files.

The project Agent can use `manage_process` to inspect registered commands, app or plugin workers, managed stdio MCP services and the bundled browser. Child processes belong to their managed execution tree. Use the project resource identity returned by inspection, not an arbitrary host PID.

Inspect first to determine which project and package own an entry and whether useful work is in progress. A resource can be idle but still retained for warm reopening. Stopping an active job can interrupt it. The host checks the current source, project and permission for `process.signal`; `cancelActive` permits cancellation of work within that authorized operation and grants no additional access.

An extension that asks an Agent for help does not acquire unrestricted project process management. Stopping a view, cancelling a job, disabling background operation and uninstalling a package have different effects. See [backend lifecycle](extension-backends.md), [background work](extension-background.md) and [browser cleanup](browser.md).

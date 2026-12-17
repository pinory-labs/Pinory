# Execution modes and permissions

**English** · [简体中文](security.zh-CN.md)

The project is the trust boundary. The host evaluates the source, operation, resource and caller chain for agents, apps, plugins, skills, MCP and background services. A theme can display an approval entry point, but cannot approve a request. A declaration of capability is not authorization.

## Choose the execution mode

Open **Settings → Permissions**, choose the project's execution mode and save. In `project-isolated` mode, the host runs tasks with a restricted filesystem view. Work given directly to the project Agent can access project files and local `.pi` state. An extension normally sees permitted business files, its own package and its own data. The separate permission to modify project configuration exposes the project's `.pi`; it does not expose the host's authoritative permission database. If isolation is unavailable, the task fails instead of running natively. On personal local installations, the first project starts with full native access; later projects default to isolation only after the isolation environment passes its check.

In `host-unrestricted` mode native code runs with the operating-system account's permissions. A project working directory does not confine a program to relative paths. Managed interfaces still check permissions and protect host authentication and model credentials, but cannot stop arbitrary native code from using system APIs. Use isolation when code should not see the host's other files.

The project execution mode, approvals and authorization records live in the host control database outside the project. Editing `.pi/settings.json` cannot grant a broader mount or change the authoritative approval policy. A skill inherits its caller; an extension does not gain authority by calling an Agent. Selecting more tools does not grant filesystem or credential access.

## Confirm an operation

Execution mode determines where code can run; approval determines whether an eligible operation proceeds. Normal automatic approval can still require confirmation for credentials and background side effects. The more restrictive mode permits ordinary reads but asks about writes, commands and external tools. Advanced automatic approval does not override explicit denials, parent restrictions, identity checks or the isolation boundary.

If you switch from full host access to isolation and back before the project requests a container, Pinory can switch back immediately. After a server restart or a container request, Pinory checks for a running project container and stops it without deleting its data. On Windows, a stopped WSL distribution stays off. If Docker is starting, the check waits for it. If Pinory cannot verify the container state, the project stays isolated. Check WSL and Docker, then save again.

The current foreground request is shown centrally on desktop or at the bottom on mobile. Background and other-session requests can be handled from the pending queue. Deferring keeps a pending request; expanding a notification never approves it. Credential use and vault unlocking use trusted host forms. Cancelling, refusing or reaching a deadline does not execute the pending operation.

| Scope | Effect |
| --- | --- |
| Once | Applies to this request and is consumed. Concurrent requests remain distinct. |
| Conversation or task | Applies to the matching project, caller, scope and capability; kept in memory until restart. |
| Project | Reusable for the matching source and capability in this project until revoked. |

Ordinary app and plugin permission prompts offer allow/deny for that extension's capability in the current project. Change or revoke the decision in settings. Credentials are narrower: account, field and purpose matter. An ordinary network or browser grant does not authorize use of a password. Ignoring the current request is distinct from persisting a denial.

## What the boundary protects

The supervisor constructs the actual task view. Host control records, authentication configuration, the container socket and other projects are not generally available to an isolated task. The trusted supervisor's own management mounts are not the mounts visible to ordinary code. A shared file needs both a valid share and the caller's applicable permissions. Never infer a grant from an absolute path, a PID or a value received in a request body.

Opening an app, reloading it or accepting a UI action cannot promote a background caller into a foreground one. When a granted capability changes, the affected worker is drained or replaced under the new policy. A project container need not be rebuilt solely to change one extension's task view. Inspect project-owned resources in [process management](process-management.md). See [sandbox adapters](sandbox-adapters.md), [secrets](secrets.md), [Bot data boundaries](bots.md) and [file sources](file-sources.md).

## Server errors

Request validation and authorization failures return their documented client-facing message. Unexpected server failures are logged on the host and return a generic error; responses do not include stack traces, local paths, database details or raw transaction errors. Uninstall responses retain only the phase summary and any backup path needed for recovery.

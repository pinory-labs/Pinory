# Publish an Agent as a Bot

**English** · [简体中文](bots.zh-CN.md)

A Bot exposes the capabilities of a source Agent to invited or entitled callers. Create it from the Agent menu on an account-connected, authorized Pinory host using a Linux-isolated project. Set its display name, purpose, context limits and allowed data in Bot settings. An authorized host can invite a friend without publishing a marketplace listing. Callers can use a normal local project: the author's host performs the isolated work and returns the result to the caller's Bot conversation.

The Bot follows the source Agent's current prompt, enabled extensions, skills and model. If the Agent uses the project default, the Bot uses it too; without a usable model it cannot accept new work. Changes apply to subsequent runs without republishing the Bot. Check service eligibility separately from local runtime readiness.

If you already have a plan, you can keep chatting after the author sends you a free invitation. Choose **Accept free invitation** in the conversation to use it for new tasks. If the author withdraws it, an active plan can still cover new tasks. When your allowance runs out, **View renewal plans** looks for plans your account can still acquire. If the author permanently retires the Bot, its entry shows that status until you remove it yourself.

A term plan can limit how many units you use in a time window. The first reservation starts that plan’s clock. Each task uses one price and at most one plan’s window. Top-ups at the same price can supplement the plan under that limit. If two term plans are active, each retains its own window. An active plan with unlimited units and no window covers new tasks before a metered pack.

## Caller data and permissions

Only explicitly selected author data is mounted for reading. Author directories and incoming attachments are read-only. The Bot can write its own conversation project, extension runtime data, deliveries and temporary files under the caller's task view. The author and other callers do not receive access to this caller's private files merely because they share the source host. Extension SDKs, MCP, skills, managed commands and file tools must see the same limits. A delegated Agent or a native path cannot promote a read-only share into a writable one.

Native tools can work directly with files in the authorized task view. The Bot Host API still limits a single `files.request` content read or commit, and a single `files.upload`, to 15 MiB; transport limits may be lower. These are not native filesystem limits. Bot retention and delivery have separate quotas: a successful delivery can contain at most 64 MiB across 32 files. Download or save a delivery to your own project before opening it as an ordinary project file. The [standard App browser binary API](app-platform.md#large-files) does not open the Bot task view or grant access from a delivery-only App view.

Bots from the same project share a Bot container. Deleting the last Bot schedules removal after running tasks finish. If the container service is offline, Pinory retries automatically. Archiving a hosted Bot keeps its service.

MCP services and Skill scripts load their dependencies on first use. Extensions that register tools at startup load theirs during registration. Prepared Linux dependencies and managed runtimes can be reused read-only without sharing author business data. Prepare missing dependencies in the source project before serving callers. The Bot must not install them during a customer's turn. Pure model replies need not start a tools task; when tools are needed, the host sets up the authorized task environment.

Bots have no interactive author approval screen. Operations requiring human confirmation fail closed rather than borrowing an unrelated grant. Run data, extension output and deliveries follow finite retention and storage cleanup rules. Do not use global memory as an implicit store for another person's conversation.

When capacity is in use, new messages queue. The caller can see and cancel the queued turn. The same conversation must finish or cancel its current turn before sending another. For sharing and execution, see [permissions](security.md), [data scopes](plugin-data-scopes.md) and [MCP](mcp.md).

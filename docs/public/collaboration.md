# Delegate work and share original files

**English** · [简体中文](collaboration.zh-CN.md)

Built-in Agent collaboration is within one project. Agents share project files and the execution environment but have separate identities and histories. Pick members by stable `agentId` and describe each assignment. Delegation consumes model capacity and retains the source's permissions; it does not authorize access to another project.

Use `collaboration.start` to create the task, `collaboration.dispatch` to register stable assignment keys and dependencies, and `collaboration.wait` to await results. Read or cancel an existing task by ID. Cancelling a wait does not cancel the assignments. Reconnecting a caller must not redispatch already accepted work. Inspect a worker's bounded result at the source conversation rather than copying all of its history into chat.

Deleting the source conversation also removes its delegated tasks and archives their work sessions, even if a worker has since been archived. The worker stays archived. Other conversations and project files are kept.

For access across projects, use a **file share** instead. The source chooses the original, recipients and read-only or edit access. The recipient must accept before the source becomes available. A source grant and the receiving caller's file permission are both needed. A reference can keep changes attached to the original; copying an attachment creates an independent file. Revoke access when the collaboration ends. See [file sources](file-sources.md) and [Host API](extension-backends.md).

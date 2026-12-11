# Work with projects

**English** · [简体中文](projects.zh-CN.md)

A project gives a set of files, Agents, conversations, extensions and tools a common working directory. Selecting a project changes the active view and subscriptions. A project name is a display name; it should not be used as a filesystem identity. The host registry lives outside the project in `userdata/.pi/pinory/control.sqlite`.

Add an existing working directory or create a project from the project selector. A native path must be meaningful on the machine running Pinory, not just on the device displaying the web page. Use the project list to switch or rename projects. Check the actual path and active Agent before asking it to edit files. Opening an existing project is different from copying, moving or deleting its data.

On a personal local installation, the first project uses full native access. Later projects use isolation only after the isolation environment has passed its check; until then they are created with full native access. Project mode is saved per project and is not changed when the environment status changes. The local owner can manage projects from the existing project selector regardless of the selected project's execution mode.

Project-local resources under `.pi` can change the Agent's instructions and enabled extensions. Individual Agents share the business directory and project environment, but each has its own identity and conversation history. Project configuration is not an authority for its own sandbox. The authenticated host controls the project's execution mode and grants.

Use the Files app for project files, the review view to inspect file changes, and the session list to resume an Agent's conversation. A local file, an uploaded attachment and a shared original have different owners. Choose a reference when changes should affect the original; upload a copy when they should not.

See [project paths](project-paths.md), [agents](agents.md), [sessions](sessions.md), [permissions](security.md) and [data directories](directories.md).

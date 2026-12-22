# Installation, runtime and project directories

**English** · [简体中文](directories.zh-CN.md)

The installation directory contains Pinory itself. A project is the independent working directory containing the files you want the Agent to handle. Replacing program files should not replace a project's files or the host control database.

| Location | Owner and contents |
| --- | --- |
| `resources/` | Bundled extensions, prompts, skills, themes and other program resources |
| `resources/themes/<id>/` | One built-in workspace theme package per directory |
| `sdk/` | Public author SDK workspace, separated by extension kind |
| `sdk/theme/` | Workspace-theme contract, optional React helpers and starter |
| `sdk/app/` | App authoring boundary; versioned public App contracts will live here |
| `sdk/plugin/` | Plugin and Skill authoring boundary; versioned public Node contracts will live here |
| `sdk/shared/` | Framework-neutral contracts deliberately shared by extension kinds |
| `runtime/` | Managed interpreters, browsers and toolchains |
| `userdata/` or `PINORY_HOME` | Installation-specific configuration, global resources and persistent host state |
| `userdata/.pi/pinory/control.sqlite` | Host identities, project registry and control records |
| `<project>/` | User work files; ordinary folders remain ordinary project files |
| `<project>/.pi/` | Recognized project settings, sessions, resources, extension data and private dependencies |

Use `.pi/data/<kind>.<id>/` for assigned package state. Do not create ad hoc top-level `.pi` directories for business files. A project's dependency area is separate from mutable app data; reusable platform interpreters belong in `runtime/`. The host's storage page can clear selected data or dependencies, while package bodies are managed by installation and uninstallation. For exact ownership across install scopes see [data scopes](plugin-data-scopes.md).

When moving or backing up Pinory, include the user data root and actual project directories. Use a consistent SQLite backup or stop the writer before copying live database files; copying a database without its WAL can miss recent changes. For launch and container paths see [startup](startup-runtime.md) and [Docker](docker.md).

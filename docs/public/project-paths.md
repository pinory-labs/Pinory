# File paths that survive changes of execution environment

**English** · [简体中文](project-paths.zh-CN.md)

Keep project paths relative to the project root in persisted data. A native path is only meaningful inside its current execution environment. A Windows host and its Linux project container can refer to the same file by different native paths. Do not construct a host pathname in the browser or store a container mount point as a durable project ID.

Use the host file contract for authorized originals. Keep a stable `pinory-share://` reference for a shared source, or an appropriate `pinory-data://` reference for extension data. A bound execution can ask `files.path` to convert references to native paths for that execution. It can then use that language's filesystem calls within the granted view. Do not reuse a native result in another project, process environment or caller context.

`packageDir` locates packaged assets; the project working directory locates ordinary relative input; allocated private storage belongs to the package identity. These roots are not interchangeable. A path is not a grant: cancellation, revocation, isolation mode, outside shares and read-only mounts still apply.

See [file sources](file-sources.md), [data scopes](plugin-data-scopes.md), [Host API](extension-backends.md) and [sandbox adapters](sandbox-adapters.md).

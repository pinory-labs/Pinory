# Work with original files and external sources

**English** · [简体中文](file-sources.zh-CN.md)

Distinguish a local project path, an accepted shared original, an external server and an uploaded copy. Register the source and scope it to the intended recipients. Shared files remain at the source until explicitly copied. Editing an authorized original changes that original; merely receiving a reference does not consume disk space for another full copy.

Use `files.sources` to manage or accept sources and `files.request` for supported managed operations. Use `files.path` only when execution is bound to a native source view. Persist the stable reference rather than the native path. Read-only access, the caller's file permission and source revocation still apply.

An isolated backend reads its authorized project files directly with the language's filesystem APIs. Core sets up the execution view and grants; it does not carry the bytes for ordinary reads in that view. A Docker worker with native source access can also resolve an authorized share into its execution view and read it directly. A read grant does not grant writes or access to sibling files. If execution has no native source view (for example, the isolated HTTP gateway), use the supported managed operations instead. Private host configuration is not mounted to make these operations possible.

A browser App retains the reference and can use the [managed binary API](app-platform.md#large-files) for supported originals. This is separate from `files.request`, backend native paths and external protocol mounts. A successful listing or reference lookup does not imply that every transfer operation is supported.

When you use the Pinory workspace in a browser, chat attachments upload and download as streams. The same attachment action works for small and large files. An accepted shared attachment downloads the original rather than a project copy. Access is checked while the file is being transferred, and a single-file share does not expose neighboring files.

On Linux Core, the Files App also streams authorized originals shared within the same Pinory instance and stored on supported local filesystems. Inline media can request byte ranges, and revalidating the browser cache still checks current access. Windows and macOS Core do not provide this transfer for registered local shared roots.

The Files App can download individual files from registered WebDAV, SMB and SFTP servers in a Docker-isolated project with file-protocol support. It uses the saved connection and checks its file, network and credential permissions; the browser receives neither credentials nor a native path. Core opens a read-only download on demand through the project's protocol service, without waiting for the App's backend or copying the file to the project. The download stops if the connection or its credentials are revoked. External downloads currently transfer the whole file from the beginning rather than offering byte-range resume.

WebDAV, SMB and SFTP registration and editing can save connection information without connecting immediately. Actual I/O requires a compatible execution path. An independent HTTP process does not automatically inherit another worker's mount. A listing's `operations` field describes supported operations, not permission. For external sources, only offer operations the current transport supports; do not assume atomic creation, recursive search or binary stream upload.

If an external file cannot open, distinguish a stale reference or revoked share from missing credentials, an unreachable server or an execution environment without a mount. See [project paths](project-paths.md), [collaboration](collaboration.md) and [secrets](secrets.md).

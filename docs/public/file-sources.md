# Work with original files and external sources

**English** · [简体中文](file-sources.zh-CN.md)

Distinguish a local project path, an accepted shared original, an external server and an uploaded copy. Register the source and scope it to the intended recipients. Shared files remain at the source until explicitly copied. Editing an authorized original changes that original; merely receiving a reference does not consume disk space for another full copy.

Use `files.sources` to manage or accept sources and `files.request` for supported managed operations. Use `files.path` only when execution is bound to a native source view. Persist the stable reference rather than the native path. Read-only access, the caller's file permission and source revocation still apply.

WebDAV, SMB and SFTP registration and editing can save connection information without connecting immediately. Actual I/O requires a compatible execution path. An independent HTTP process does not automatically inherit another worker's mount. A listing's `operations` field describes supported operations, not permission. For external sources, only offer operations the current transport supports; do not assume atomic creation, recursive search or binary stream upload.

If an external file cannot open, distinguish a stale reference or revoked share from missing credentials, an unreachable server or an execution environment without a mount. See [project paths](project-paths.md), [collaboration](collaboration.md) and [secrets](secrets.md).

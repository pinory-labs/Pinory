# Declare runtimes and private dependencies

**English** · [简体中文](runtime-environments.zh-CN.md)

Use the managed `runtime/` for interpreters and toolchains. Keep extension libraries in a compatible writable package location where permitted, or in the assigned project dependency area when the package cannot hold them. Do not use business data as a substitute for an interpreter installation or assume paths from another project's process. Apps, plugins and skills use the same policy.

## Select a runtime

Declare the language and compatible version required by your entry point. The host resolves an interpreter for the **execution target**, which can differ from the host OS. Native Node, Python, Go, Rust and .NET are supported paths; other executables can use explicit versioned platform distributions with a digest. A Windows binary on the host is not a Linux binary for the isolated project.

## Preparing shared runtimes

An isolated workload cannot write the shared `runtime/` mount. Its project Agent can request a catalog-listed component through Pinory's host manager, which selects the execution target and exact installation directory. The workload continues to see the mount as read-only. Use the `manage_runtime` Agent tool to inspect supported components, check status or request a missing component.

The built-in catalog covers Node.js, Python, Go, .NET Runtime, ASP.NET Core Runtime, .NET SDK, ripgrep and fd for the targets supported by each upstream distribution. Omit `version` to select the newest supported release, or provide an exact version or compatible range. Pinory controls the official download origins, checksums and destination; extensions cannot supply a URL, target platform or host path. Network access and the exact runtime destination are permission-checked separately. Installation returns a job ID immediately; poll `status` with that ID for `authorizing`, `resolving`, `installing`, `ready` or `failed`.

Browser programs are also in the catalog: `browsers/chromium`, `browsers/fingerprint-chromium` (the build supported by the App), and `browsers/obscura`. In an isolated project on Windows, the project Agent can request `{"action":"install","component":"browsers/obscura","version":"0.2.9"}`. The host targets Linux, not Windows. Use a `ready` result immediately; otherwise query `{"action":"status","jobId":"<returned id>"}`. Installation does not switch accounts, restart sessions, or give the browser App write access.

During a browser download, job status includes `progress.received` in bytes and `progress.total` when the upstream reports the size. A completed download is not a ready installation: wait for `ready` after verification and extraction.

```json
{
  "language": "another-language",
  "version": "^7.2",
  "distribution": {
    "version": "7.2.1",
    "platforms": {
      "linux-x64": {
        "url": "https://vendor.example/sdk-7.2.1-linux-x64.tar.gz",
        "sha256": "replace-with-the-actual-64-character-lowercase-hex-sha256",
        "root": "sdk",
        "executable": "bin/compiler"
      }
    }
  }
}
```

For a managed stdio MCP server, declare its command, arguments and environment. A packaged executable may be the entry itself; an interpreted script needs the matching interpreter. Here are Python and .NET examples:

```json
{
  "transport": "stdio",
  "protocolVersion": "2026-07-28",
  "command": "python",
  "args": ["./server.py"],
  "environment": {
    "language": "python",
    "version": "~3.12",
    "dependencies": {"lockFiles": {
      "default": "./requirements.lock",
      "linux-x64": "./requirements-linux-x64.lock",
      "win32-x64": "./requirements-win32-x64.lock"
    }}
  }
}
```

```json
{
  "command": "dotnet",
  "args": ["./backend/Worker.dll"],
  "environment": { "language": "dotnet", "version": "10.0" }
}
```

## Dependencies and startup

Provide lockfiles for private dependencies. Select the correct platform, architecture and ABI, including transitive dependencies. Do not run a compiler or fetch a private registry on a customer's first isolated launch. For an isolated marketplace target, ship the verified Linux dependencies and test offline. For native mode, preparation follows local permission and lockfile rules. See [offline packaging](marketplace-offline-dependencies.md).

When a Node extension ships `vendor/npm`, dependency preparation uses the included archives and lockfile offline in both native and isolated mode. Missing or mismatched archives fail preparation.

Keep heavy initialization out of top-level module code. Prepare the actual backend or tool at first use; a static page should not have to wait for unrelated MCP discovery. Release the process through the host when its owner stops. A cached runtime or warmed connection is reusable only when its identity, package and permission boundary still match.

Skill scripts can carry their own runtime declaration; this affects interpreter and dependency resolution, not caller identity or permissions. See [plugin data scopes](plugin-data-scopes.md), [MCP](mcp.md) and the [polyglot example](examples/polyglot-app/README.md).

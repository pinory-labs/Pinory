# Declare runtimes and private dependencies

**English** · [简体中文](runtime-environments.zh-CN.md)

Use the managed `runtime/` for interpreters and toolchains. Keep extension libraries in a compatible writable package location where permitted, or in the assigned project dependency area when the package cannot hold them. Do not use business data as a substitute for an interpreter installation or assume paths from another project's process. Apps, plugins and skills use the same policy.

## Select a runtime

Declare the language and compatible version required by your entry point. The host resolves an interpreter for the **execution target**, which can differ from the host OS. Native Node, Python, Go, Rust and .NET are supported paths; other executables can use explicit versioned platform distributions with a digest. A Windows binary on the host is not a Linux binary for the isolated project.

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

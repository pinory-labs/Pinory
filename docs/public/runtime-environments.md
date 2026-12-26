# Declare runtimes and private dependencies

**English** · [简体中文](runtime-environments.zh-CN.md)

Use the managed `runtime/` for interpreters and toolchains. Install dependencies in the project's assigned `.pi/dependencies` area, separate from package code and business data. Each project prepares its own environment, even for a global installation. Apps, plugins and skills use the same policy.

Native installations and isolated projects on Linux filesystems with reliable package permissions use directories. On Windows, macOS, and incompatible shared filesystems, the isolated runner builds Linux dependencies in temporary disk space and publishes `.pi/dependencies/<identity>/linux.squashfs` in the project. Workers and authorized Bots read it on demand. Removing the container does not remove the image. Clearing the project dependencies makes the next use prepare them again.

### Download sources

The default sources include PyPI and Tsinghua TUNA for Python packages, and the npm registry, Yarn and Huawei Cloud for npm packages. Node.js distributions also have Tsinghua and USTC mirrors, and Rust has a USTC mirror. The Python interpreter uses its own distribution source, not PyPI. Mirror selection never relaxes checksum checks.

On an independent host open **Settings → Account → Download sources** from a native project. Linking a personal account does not change ownership. On a managed host the administrator edits the host's settings in the account system. The host keeps its last confirmed configuration while disconnected. Before the first sync, or when the account system has no override for this host, runtime and package downloads use the built-in sources. A new binding never inherits another host’s overrides.

Only override groups you need. For example, `{"packages":{"npm":{"mode":"fixed","source":"npm-origin"}}}` selects the official npm source. A custom source needs an ID, matching protocol and an HTTPS directory without credentials. `auto` ranks candidates when files are missing. `fixed` uses one source and stops on failure. Restore defaults to remove overrides. Changing sources does not reinstall ready dependencies.

```json
{
  "catalog": { "company-npm": { "protocol": "npm", "base": "https://packages.example.org/npm/" } },
  "packages": { "npm": { "mode": "auto", "sources": ["company-npm", "npm-origin"] } }
}
```

## Select a runtime

Declare the language and compatible version required by your entry point. The host resolves an interpreter for the **execution target**, which can differ from the host OS. Native Node, Python, Go, Rust and .NET are supported paths; other executables can use explicit versioned platform distributions with a digest. A Windows binary on the host is not a Linux binary for the isolated project.

## Preparing shared runtimes

An isolated workload cannot write the shared `runtime/` mount. Its project Agent can request a catalog-listed component through Pinory's host manager, which selects the execution target and exact installation directory. The workload continues to see the mount as read-only. Use the `manage_runtime` Agent tool to inspect supported components, check status or request a missing component.

The built-in catalog covers Node.js, Python, Go, Rust, .NET Runtime, ASP.NET Core Runtime, .NET SDK, ripgrep and fd for the targets supported by each upstream distribution. Omit `version` to select the newest supported release, or provide an exact version or compatible range. Pinory controls the official download origins, checksums and destination; extensions cannot supply a URL, target platform or host path. Network access and the exact runtime destination are permission-checked separately. Installation returns a job ID immediately; poll `status` with that ID for `authorizing`, `resolving`, `installing`, `ready` or `failed`.

For a Rust WebAssembly build, request `{"action":"install","component":"rust","buildTarget":"wasm32-unknown-unknown"}`. If the source pins Rust, pass its exact `version`. With no compatible installation, Rust uses stable unless an exact release was requested. A base `rust` installation does not include the optional WASM standard library. The build-target request reuses a matching Rust installation, installs only the missing target, and checks that it can compile and link before reporting `ready`. Installation needs the Pinory host and the project runner to have the same OS and architecture. After `ready`, check `cargo --version` and run the source's build, for example `cargo build --locked --release --target wasm32-unknown-unknown`. Install project-specific build tools and satisfy any native linker requirements separately. A package that ships the compiled WASM and its required assets does not need Rust at runtime.

Browser programs are also in the catalog: `browsers/chromium`, `browsers/fingerprint-chromium` (the build supported by the App), and `browsers/obscura`. In an isolated project on Windows, the project Agent can request `{"action":"install","component":"browsers/obscura","version":"0.2.9"}`. The host targets Linux, not Windows. Use a `ready` result immediately; otherwise query `{"action":"status","jobId":"<returned id>"}`. Installation does not switch accounts, restart sessions, or give the browser App write access.

For browser, Node.js, Python, Go and .NET archive downloads, job status includes `progress.received` in bytes and `progress.total` when the upstream reports the size. A completed download is not a ready installation: wait for `ready` after verification and extraction.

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

Provide lockfiles for private dependencies. Select the actual runner's platform, architecture and ABI, including transitive dependencies. Ship prebuilt binaries for other toolchains. See [light packages and offline delivery](marketplace-offline-dependencies.md).

Ready dependencies are reused first. Pinory verifies supplied archives, then fetches missing ones when authorized. Wrong hashes stop installation. Installers clean up their temporary files. Bots can only reuse prepared dependencies.

Switching from isolated Linux to native Windows requires Windows dependencies. The App shows the current step, elapsed time and bytes downloaded. When the server provides a usable total for the download, the bar tracks bytes, not how many packages have finished. The verified package count is shown separately. Installation and checks follow the download. If a checksum differs, the author should verify and regenerate the lock for the target platform and Python version.

Once authorized, preparation can finish in the background while Pinory stays running. Close the App and reopen it to see the same job or reuse the ready environment. Closing the last view does not start the business backend for a cancelled request. Check workspace activity for background failures.

If installation fails, reconnecting the open App does not restart the download. Resolve the reported problem, then choose **Retry** or reopen the App. Pinory estimates the space needed to unpack verified Python wheels. When space is tight it installs in batches, deleting only temporary downloads from completed batches. The environment is ready only after the final dependency check passes.

Failed installs remove temporary downloads and roll back to the last ready dependencies. After a crash, Pinory checks native project dependencies at startup and on the next install. An interrupted batch may need downloading again. Incomplete images are removed on restart; shared runtime staging is reclaimed on retrying that target. Uninstalling removes private dependencies no other installation uses, not shared runtimes or your work. Clearing installed dependencies does not require a running container engine.

Keep heavy initialization out of top-level module code. Prepare the actual backend or tool at first use; a static page should not have to wait for unrelated MCP discovery. Release the process through the host when its owner stops. A cached runtime or warmed connection is reusable only when its identity, package and permission boundary still match.

Skill scripts can carry their own runtime declaration; this affects interpreter and dependency resolution, not caller identity or permissions. See [plugin data scopes](plugin-data-scopes.md), [MCP](mcp.md) and the [polyglot example](examples/polyglot-app/README.md).

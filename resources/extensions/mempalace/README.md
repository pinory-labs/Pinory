# MemPalace PiAgentUI Extension

## Layout

MemPalace is a PiAgentUI system plugin.

```text
Plugin source:
resources/extensions/mempalace

Plugin-bundled Python package dependencies:
resources/extensions/mempalace/vendor

Global plugin data:
userdata/.pi/data/plugin.mempalace

Project-local memory:
<project>/.pi/data/plugin.mempalace
```

`resources/extensions/mempalace` is the plugin boundary. MemPalace-specific Python packages belong under `resources/extensions/mempalace/vendor`. The Python interpreter itself is a reusable language runtime and belongs under `runtime/python` for portable starts, or on the system `PATH` when no bundled runtime is used.

## Runtime Boundary

Keep these layers separate:

```text
runtime/<language>/                         optional reusable language runtime
resources/extensions/<plugin-id>/           system plugin code and metadata
resources/extensions/<plugin-id>/vendor/    plugin-owned package dependencies
userdata/.pi/                               global PiAgentUI data
<project>/.pi/                              project-local PiAgentUI data
```

Python is a language runtime. MemPalace is a plugin dependency. A Windows packaged build should use `runtime/python` or system Python for the interpreter, while `resources/extensions/mempalace/launcher.py` adds `resources/extensions/mempalace/vendor/Lib/site-packages` to `sys.path` before starting MemPalace.

Do not add MemPalace-specific paths or environment variables to PiAgentUI core. If the MemPalace command must be overridden, use the plugin config field:

```text
plugins.entries.mempalace.config.command
```

## Command Resolution

The plugin resolves the command in this order:

```text
1. plugins.entries.mempalace.config.command
2. python resources/extensions/mempalace/launcher.py cli on Windows
3. python3 resources/extensions/mempalace/launcher.py cli on Linux/macOS
```

There is no plugin-specific system environment variable for MemPalace command override. MemPalace is configured through the normal plugin configuration path only.

## Enable Model

MemPalace is disabled by default. If the plugin is not enabled for a project, PiAgentUI should not load it for that project and should not start MemPalace work.

When enabled, MemPalace uses mixed memory:

```text
project-local memory first + global user memory
```

Project-local memory is fixed at:

```text
<project>/.pi/data/plugin.mempalace
```

Global memory is stored under:

```text
userdata/.pi/data/plugin.mempalace
```

## Settings

Configuration lives in the unified PiAgentUI settings model:

```text
Global settings:
userdata/.pi/settings.json

Project settings:
<project>/.pi/settings.json
```

Example project opt-in:

```json
{
  "plugins": {
    "entries": {
      "mempalace": {
        "enabled": true,
        "config": {
          "autoSearch": true
        }
      }
    }
  }
}
```

MemPalace embedding is local to MemPalace. It does not use PiAgentUI capability
models or OpenAI-compatible `/embeddings`.

```json
{
  "plugins": {
    "entries": {
      "mempalace": {
        "config": {
          "embedding": {
            "model": "",
            "device": ""
          }
        }
      }
    }
  }
}
```

`embedding.model` can be empty, `minilm`, or `embeddinggemma`. Empty means
follow MemPalace's default or existing native config. `minilm` is lighter and
English-oriented; `embeddinggemma` is better for multilingual content but
downloads a larger local ONNX model on first use. Changing the embedding model
for an existing palace requires rebuilding the index because the vector space
changes.

LLM-assisted refinement is controlled by plugin config and is disabled by default:

```json
{
  "plugins": {
    "entries": {
      "mempalace": {
        "config": {
          "llm": {
            "enabled": false,
            "model": {
              "primary": "provider/model"
            }
          }
        }
      }
    }
  }
}
```

When `llm.enabled` is `false`, MemPalace init/rebuild always runs with `--no-llm` and will not fall back to local Ollama.

When `llm.enabled` is `true`, MemPalace uses the selected PiAgentUI provider/model through OpenAI-compatible chat completions. Missing model selection, missing provider, missing `baseUrl`, missing API key environment variables, or unsupported API types fail fast with a clear error instead of silently falling back to Ollama.

## Windows Dependency Install

For a Windows packaged build, install Python as the reusable runtime and keep MemPalace packages with the plugin:

```bash
runtime/python/python.exe -m pip install --target resources/extensions/mempalace/vendor/Lib/site-packages mempalace
runtime/python/python.exe resources/extensions/mempalace/launcher.py cli --help
```

This keeps MemPalace dependencies with the MemPalace plugin, while Python remains a shared runtime selected by the launcher or by the host system.

Docker/Linux builds may instead install `mempalace` into the image or host Python environment. The plugin still uses the same command-resolution rule.

## Native Side Effects

MemPalace native commands may create files such as `mempalace.yaml`, `entities.json`, or native cache/registry state. This plugin redirects native HOME-like state to:

```text
<project>/.pi/data/plugin.mempalace/runtime-home
```

`/mem-init` only prepares PiAgentUI-managed memory directories. It does not mine project files and does not run broad native initialization against arbitrary project folders.

Data roots come from the shared host context. Project data is the default runtime home; global memory uses the explicitly declared global layer. If project isolation excludes global data, mixed search uses the available project layer, while explicit global operations fail instead of writing into the project layer.

## Tools And Commands

The normal workflow is natural language, not slash commands.

When enabled, the plugin registers:

```text
mempalace_remember
mempalace_list
mempalace_search
mempalace_delete
mempalace_maintain
```

The normal user workflow is limited to saving, listing/searching, and deleting
memories. `mempalace_maintain` is an internal diagnostic/governance tool; it is
not the normal deletion path and its list action is not a promise to expose
implementation files.

Slash commands remain available for debugging and maintenance:

```text
/mem-config [show|on|off]
/mem-status
/mem-init
/mem-search <query>
/mem-wakeup
/mem-maintain list|rebuild [scope]
```

Automatic injection is controlled by:

```text
plugins.entries.mempalace.config.autoSearch
```

Automatic injection should not make every chat request wait for the full manual search timeout. It uses a separate short timeout:

```text
plugins.entries.mempalace.config.autoSearchTimeoutMs
```

The default is 2500 ms. If automatic search times out, this chat turn simply skips memory injection. Manual `/mem-search`, `mempalace_search`, memory writes, and rebuild/maintenance commands still use the normal search/write timeouts.

Search uses MemPalace's MCP process first, not a fresh CLI process per request. The worker is managed by the PiAgentUI background service host under the `mempalace` plugin ID. It starts only when the plugin is enabled, automatic search is enabled, and a searchable palace exists, then is reused for later searches while the project remains active. It is local stdio only, has no network listener, and is stopped on plugin disable, automatic search disable, project reload, project delete, or app shutdown. Empty palaces without `chroma.sqlite3` are skipped without starting MemPalace. Automatic injection does not fall back to the slower CLI path; manual search commands can still use CLI fallback for diagnostics.

## Index Lifecycle

The active memory set is stored as one UUID-named JSONL source per memory under
the managed active directory. The sibling `archive` directory is audit-only.
It is never passed to native MemPalace, never listed as active memory, and never
used for search or automatic injection. Legacy `inbox/.archived` data is moved
out of the active directory during the first migration.

Native `mine` receives a temporary directory containing only a whitelist copy of
the current active source files. It never receives the parent data directory,
an archive, a staging directory, an old Palace, or a backup directory.

A rebuild is transactional per palace:

```text
serialize operations for the palace
build and validate a clean source snapshot and complete sibling staging index
stop workers that hold the live index
atomically rename live index and active sources into temporary old paths
atomically rename both staged paths into place
archive removed source files and invalidate search caches
```

Local maintenance stops the current project's MemPalace workers. Global maintenance stops MemPalace workers for every project because every global worker opens the same `global-palace`. Search, warm-up, memory writes, and rebuilds use the same per-palace operation queue so a worker cannot reopen the old index between stop and activation.

If staging or validation fails, the live index and active source set are
unchanged. If activation fails after moving either live path aside, the
transaction restores both. A delete is reported successful only after the
source snapshot and derived index have both been activated. Restarting a worker
or rebuilding from sources therefore cannot restore a deleted memory.

The application heartbeat is only the HTTP event-stream keepalive; it does not
maintain MemPalace data and is intentionally outside this lifecycle.

## Sources

- https://github.com/MemPalace/mempalace
- https://pypi.org/project/mempalace/
- https://mempalaceofficial.com

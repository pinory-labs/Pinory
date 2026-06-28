# MemPalace PiAgentUI Extension

## Layout

MemPalace is a PiAgentUI system plugin.

```text
Plugin source:
resources/extensions/mempalace

Plugin-bundled executable dependency:
resources/extensions/mempalace/vendor

Global plugin data:
userdata/.pi/agent/data/mempalace

Project-local memory:
<project>/.pi/data/mempalace
```

`resources/extensions/mempalace` is the plugin boundary. If the plugin needs an executable dependency, that dependency belongs under `resources/extensions/mempalace/vendor`, not under a shared application directory and not under `runtime`.

## Runtime Boundary

Keep these layers separate:

```text
runtime/<language>/                         optional reusable language runtime
resources/extensions/<plugin-id>/           system plugin code and metadata
resources/extensions/<plugin-id>/vendor/    plugin-owned executable dependency
userdata/.pi/agent/                         global PiAgentUI data
<project>/.pi/                              project-local PiAgentUI data
```

Python is a language runtime. MemPalace is a plugin dependency. A Windows packaged build may ship MemPalace's executable environment under `resources/extensions/mempalace/vendor`, but PiAgentUI core must not treat that as the global Python runtime.

Do not add MemPalace-specific paths or environment variables to PiAgentUI core. If the MemPalace command must be overridden, use the plugin config field:

```text
plugins.entries.mempalace.config.command
```

## Command Resolution

The plugin resolves the command in this order:

```text
1. plugins.entries.mempalace.config.command
2. resources/extensions/mempalace/vendor/Scripts/mempalace.exe on Windows
3. resources/extensions/mempalace/vendor/bin/mempalace on Linux/macOS
4. mempalace from PATH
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
<project>/.pi/data/mempalace
```

Global memory is stored under:

```text
userdata/.pi/agent/data/mempalace
```

## Settings

Configuration lives in the unified PiAgentUI settings model:

```text
Global settings:
userdata/.pi/agent/settings.json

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

## Windows Vendor Install

For a Windows packaged build, install the MemPalace executable dependency inside the plugin boundary from the PiAgentUI root:

```bash
python -m venv resources/extensions/mempalace/vendor
resources/extensions/mempalace/vendor/Scripts/python.exe -m pip install --upgrade pip
resources/extensions/mempalace/vendor/Scripts/python.exe -m pip install mempalace
resources/extensions/mempalace/vendor/Scripts/mempalace.exe --help
```

This keeps the MemPalace dependency with the MemPalace plugin. It does not make Python a PiAgentUI runtime dependency and does not require system PATH changes.

Docker/Linux builds may instead install `mempalace` into the image or host PATH. The plugin still uses the same command-resolution rule.

## Native Side Effects

MemPalace native commands may create files such as `mempalace.yaml`, `entities.json`, or native cache/registry state. This plugin redirects native HOME-like state to:

```text
userdata/.pi/agent/data/mempalace/runtime-home
```

`/mem-init` only prepares PiAgentUI-managed memory directories. It does not mine project files and does not run broad native initialization against arbitrary project folders.

## Tools And Commands

The normal workflow is natural language, not slash commands.

When enabled, the plugin registers:

```text
mempalace_remember
mempalace_search
mempalace_maintain
```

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

## Sources

- https://github.com/MemPalace/mempalace
- https://pypi.org/project/mempalace/
- https://mempalaceofficial.com

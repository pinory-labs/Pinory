# MemPalace Pi Extension

## PiAgentUI bundled layout

In PiAgentUI this extension is bundled as a built-in program dependency:

```text
Extension source:
resources/extensions/mempalace

MemPalace CLI app:
resources/apps/mempalace

Plugin data:
userdata/.pi/agent/data/mempalace for global memory and runtime cache
<project>/.pi/data/mempalace for project-local memory
```

The extension is discoverable from `resources/extensions`, but PiAgentUI does not load it until the user enables it in `Skill/插件 -> 插件`.

PiAgentUI core does not set a MemPalace-specific command. Command resolution is:

```text
plugin config command
PIAGENTUI_MEMPALACE_COMMAND
Windows bundled resources/apps/mempalace/Scripts/mempalace.exe
Linux/Docker PATH command: mempalace
```

Global available pi extension that bridges pi to a portable local `mempalace` CLI.

## Core rule

Follow pi's native conventions first.

If pi already provides a standard mechanism, use that mechanism. Only use custom files/config/workflows when pi has no native mechanism for the need.

For plugin settings, use PiAgentUI's unified settings files and `plugins.entries.mempalace`. Do **not** create a separate per-plugin file such as `<project>/.pi/mempalace.json`.

Prefer portable paths. Use relative paths in project `.pi/settings.json`, and use `~`/`HOME`-derived paths for global resources.

## Directory layering

Keep runtime and application layers separate:

```text
~/runtimes/<language>/   reusable language/runtime layer
~/apps/<app>/            portable application layer
~/agent/                 pi coding-agent layer in this portable install
<project>/.pi/           project-local pi layer
```

MemPalace is an application, not a Python runtime. Its portable app/environment directory is:

```text
~/apps/mempalace/
```

Do not nest an extra `.venv` under it. For this portable install, `~/apps/mempalace/` itself is the Python virtual environment root.

Reusable Python interpreters/runtimes, if needed later, should live separately under:

```text
~/runtimes/python/
```

## Management model

The pi bridge extension code is available but not auto-loaded from:

```text
~/agent/available-extensions/mempalace/index.ts
```

MemPalace is disabled globally by default. A project must explicitly load and enable it before the extension calls the MemPalace CLI or injects memory.

This preserves pi's small, on-demand extension style:

```text
global default = not auto-loaded + disabled
per-project opt-in = loaded + enabled
```

When enabled for a project, MemPalace uses fixed mixed mode:

```text
mixed = current project memory first + global user memory
```

## Settings files

Configuration lives in pi's unified settings files:

```text
Global settings:
~/agent/settings.json

Project settings:
.pi/settings.json
```

## Current global default

```json
{
  "plugins": {
    "entries": {
      "mempalace": {
        "enabled": false,
        "config": {
          "autoSearch": true,
          "command": "~/apps/mempalace/Scripts/mempalace.exe",
          "globalPalace": "$PI_CODING_AGENT_DIR/data/mempalace/global-palace",
          "globalResults": 2,
          "localResults": 3,
          "maxGlobalChars": 1200,
          "maxLocalChars": 1800,
          "maxInjectedChars": 3000,
          "timeoutMs": 8000
        }
      }
    }
  }
}
```

The extension expands `~` and `$HOME` using `os.homedir()`.

## Per-project opt-in

Enable the extension in a specific project by adding it to that directory's `.pi/settings.json`:

```json
{
  "extensions": [
    "../../agent/available-extensions/mempalace"
  ],
  "plugins": {
    "entries": {
      "mempalace": {
        "enabled": true
      }
    }
  }
}
```

Paths in project `.pi/settings.json` resolve relative to `.pi`.

## Portable file layout

```text
MemPalace app/private environment root:
~/apps/mempalace/

MemPalace CLI:
~/apps/mempalace/Scripts/mempalace.exe

Global shared memory managed by pi:
$PI_CODING_AGENT_DIR/data/mempalace/global-palace

Current project local memory:
<project>/.pi/data/mempalace/palace

Current project local memory inbox:
<project>/.pi/data/mempalace/inbox

MemPalace runtime HOME for native locks/cache:
$PI_CODING_AGENT_DIR/data/mempalace/runtime-home
```

## Portable install

From the PiAgentData HOME directory, install MemPalace into its portable app directory:

```bash
mkdir -p ~/apps
python -m venv ~/apps/mempalace
~/apps/mempalace/Scripts/python.exe -m pip install --upgrade pip
~/apps/mempalace/Scripts/python.exe -m pip install mempalace
~/apps/mempalace/Scripts/mempalace.exe --help
```

This avoids global `uv`, `pipx`, user-site installs, and system PATH changes.

## MemPalace native side effects

MemPalace 3.4.0's native `mempalace init <dir>` writes `mempalace.yaml` and `entities.json` into the target directory, and can write `~/.mempalace/known_entities.json` for global entity registry state.

To keep pi projects clean, this extension's `/mem-init` does **not** call native `mempalace init`. It only prepares palace directories. Use native `mempalace init` or `mempalace mine` manually only after confirming the source directory is safe and those side effects are acceptable.

The extension runs MemPalace child processes with `HOME`/`USERPROFILE` pointed at `$PI_CODING_AGENT_DIR/data/mempalace/runtime-home`, so native locks, caches, and incidental `~/.mempalace` state stay under pi-managed data.

## Natural usage

The normal user-facing workflow is natural language, not slash commands.

When `enabled=true`, the extension registers a model-callable `mempalace_remember` tool. The agent should call it when the user explicitly says to remember something, states future/default preferences, or confirms durable project decisions.

When `autoSearch=true`, the extension searches mixed memory during pi's context transform before the provider request and injects only capped, relevant memory snippets. It does not run the slow search in `before_agent_start`.

Slash commands remain available for debugging and maintenance.

## Commands

- `/mem-config` — show effective config for this project
- `/mem-config on` — write `plugins.entries.mempalace.enabled=true` to current `.pi/settings.json`
- `/mem-config off` — write `plugins.entries.mempalace.enabled=false` to current `.pi/settings.json`
- `/mem-status` — when enabled, show MemPalace CLI status for local + global palaces; when disabled, only show config and skip CLI calls
- `/mem-init` — prepare local + global palace directories, only when enabled; does not mine files and does not run `mempalace init`
- `/mem-search <query>` — search local + global memories, only when enabled
- `/mem-wakeup` — show wake-up context from local + global memories, only when enabled

Legacy aliases:

- `/mem-config enable` = `/mem-config on`
- `/mem-config disable` = `/mem-config off`

## Token policy

Automatic injection is controlled by `plugins.entries.mempalace.config.autoSearch` and capped by `maxInjectedChars`.
The current default is:

```json
"autoSearch": true
```

Recommended workflow:

1. Install MemPalace with the portable install commands.
2. Run `/reload`.
3. In a project that should use memory, add the extension path to `.pi/settings.json` and set `plugins.entries.mempalace.enabled=true`.
4. Run `/mem-status`.
5. Run `/mem-init` if needed. This only prepares directories.
6. Mine files only after explicitly confirming the source directory has no sensitive data.
7. Test manually with `/mem-search <query>`.
8. Disable `autoSearch` only for debugging or if a specific project should use manual/tool-triggered memory retrieval only.

## Official sources

- https://github.com/MemPalace/mempalace
- https://pypi.org/project/mempalace/
- https://mempalaceofficial.com

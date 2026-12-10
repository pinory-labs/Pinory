# Write project and Agent instructions

**English** · [简体中文](prompts.zh-CN.md)

Pinory supplies its built-in prompts, documentation pointer, and isolated project instructions in English. The Agent’s configured name, role, and custom rules appear in the language you wrote them in.

Edit common rules from Agent settings or the corresponding `AGENTS.md`. Global and project rules can both apply. If neither exists the built-in default is used. A named Agent's role and extra instructions are separate from rules shared by every Agent in the project.

The conversation's system prompt panel replays the latest recorded prompt on the selected branch, not a preview of current settings. A branch without a system message has no recorded prompt. In isolated projects, use each Skill's listed execution path as given, not a host path.

| File | Purpose and precedence |
| --- | --- |
| `AGENTS.md` | Shared working rules. Global rules load before project additions. |
| `SYSTEM.md` | Replacement system prompt. A project version takes precedence over the global one, then the built-in default. |
| `APPEND_SYSTEM.md` | Supplementary instructions accumulated from bundled, global and project resources. |

Project-local files belong in `<project>/.pi/`; global overrides belong in `userdata/.pi/`; bundled defaults are under `resources/prompts/`. Avoid duplicating the same instruction across layers. Never put private credentials in a prompt. Instructions can guide behavior but cannot grant a forbidden host operation or widen a filesystem mount. For per-Agent settings see [agents](agents.md) and for resource discovery see [resources](resources.md).

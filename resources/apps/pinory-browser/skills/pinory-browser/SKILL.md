---
name: pinory-browser
description: Control web pages with fixed identities, humanized CDP, deterministic Workflows and manual handoff.
---

# Pinory Browser

Discover current qualified names with `pinory_search_tools`; do not reuse names from history. `Tool ... not found` means an unavailable name, not a disconnected service.

## Choose A Mode

- **Explore**: unfamiliar, one-off or changing pages. Read state before acting; Token cost grows with actions.
- **Workflow**: repeated, stable or batch operations. Explore once, publish a deterministic Unified Workflow, replay with one compact call. Token cost should not grow with item count.

Recurring work defaults to Workflow. Read [workflow-modes.md](references/workflow-modes.md) for authoring/conversion; not for normal replay.

## Explore

1. Use `browser_open({ session, url, confirm: true })` without preflight; it reuses that session or starts the configured default. Use `headed=true` if a new browser needs visible UI. `account_list` selects/manages identities; `browser_environment` diagnoses/finds unknown sessions. Preserve explicit identities; omit unspecified accountScope. Never invent or silently switch accounts.
2. Call `browser_state` before ref-based actions and again after navigation or material page changes.
3. Use indexed browser actions; use `browser_frames` and switch frame context when needed.
4. Verify state, URL, popup, dialog, download or business confirmation. A click or quiet DOM alone is not success.
5. If the task will recur, record/promote the successful trace instead of exploring again.

## Workflow

- Call the procedure's required lifecycle and Workflow tools. Project Skills must name `browser_launch` and `workflow_replay` when required.
- Preserve identity parameters. `accountScope` selects Account/Profile storage, not execution or Skill scope. Omit it when the procedure omits it (project first, then available global); explicit scope searches only that layer. Missing accounts do not justify switching identity, creating an account or crash recovery.
- Verify the requested session is live before replay. An unknown session needs an explicit launch with a configured account, not repeated replay attempts.
- Verify business completion with observable waits; ordinary clicks only deliver input. See [workflow-modes.md](references/workflow-modes.md) for action postconditions.
- Replay a known local or hash-pinned Skill Workflow once with `workflow_replay`; read `workflow_run_result` only on failure.
- Global Skill scope is the default. Use `skillScope="project"` only for a Workflow bundled under the current project's `.pi/skills` root.
- Pass large inputs by one-time `parameterSetId`, without arrays or traces in context.
- Authoring: clean trace -> promote -> TargetPlans/assertions -> validate/dry-run -> end-to-end replay -> publish.
- Actions require one target; deliberate sets use bounded `foreachTarget` (see workflow guide).

## Hard Gates

- Use `interactionMode="humanized"`; use `direct` only when the user explicitly requests it. Humanized CDP input does not make automation undetectable.
- Reuse the intended fixed Profile before requesting credentials. Never store passwords, cookies, tokens, or authenticated proxy URLs in accounts or Workflows.
- Missing program: check platform, metadata and mounts before installation. Install/update and global account edits require local permissions; existing programs/global accounts remain usable. New accounts generate omitted seeds; seed search is optional. See backends.
- Login, submit, upload, publish, delete, purchase, payment, identity changes, browser lifecycle changes, and sensitive Workflow actions require explicit confirmation.
- Prefer environment references or authorized SecretRef values for sensitive input; literal secrets require the explicit plaintext-risk flags.
- Named credentials: `local_credentials_get({ label })`; fuzzy lookup: `local_credentials_find`. Read [security.md](references/security.md) before lookup/login. Never decrypt vault files or request plaintext to bypass a lock.
- Login timeout does not prove a challenge. Inspect the failed step/page and report evidence. Never guess or resubmit automatically.
- Stop on CAPTCHA, 2FA, device verification, security notice, rate limit, account-risk evidence, or `waiting_for_user`. Never bypass a challenge.
- Do not run detection experiments in a real authenticated Profile without explicit scope-specific approval.

Read only the reference needed for the task:
- [security.md](references/security.md): credentials, proxies, sensitive actions, detection testing.
- [backends.md](references/backends.md): Chrome/fingerprint choice, accounts, Profiles, frames, platform limits.
- [interaction-behavior.md](references/interaction-behavior.md): pointer, keyboard, timing, challenge and humanization limits.
- [canvas-audit.md](references/canvas-audit.md): Canvas diagnostics and authenticated-Profile restrictions.

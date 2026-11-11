---
name: pinory-browser
description: Control rendered web pages with fixed browser identities, humanized CDP input, deterministic Unified Workflows, and manual challenge handoff.
---

# Pinory Browser

Discover required tools with `pinory_search_tools` when available; use exact current qualified names, never names copied from chat history. `Tool ... not found` means an unavailable name, not a disconnected browser/MCP service. Do not skip deferred tools.

## Choose A Mode

- **Explore**: one-off, unfamiliar, short-lived, or frequently changing pages. The model reads state before each action; adaptation is better but Token cost grows with actions.
- **Workflow**: repeated, stable, batch, or long-term operations. Explore once, publish a deterministic Unified Workflow, then use one compact replay call. Token cost should not grow with item count.

Recurring work defaults to Workflow. Read [workflow-modes.md](references/workflow-modes.md) when authoring or converting a flow; normal replay does not need that document.

## Explore

1. Inspect live sessions with `browser_environment`. Reuse the intended session; before launch, select an existing identity with `account_list`. Never invent `default` or silently switch identity.
2. Call `browser_state` before ref-based actions and again after navigation or material page changes.
3. Use indexed browser actions; use `browser_frames` and switch frame context when needed.
4. Verify resulting state, URL, popup, dialog, download, or business confirmation. A click alone is not success, and DOM quiet is not proof that framework or business state finished updating.
5. If the task will recur, record/promote the successful trace instead of exploring again.

## Workflow

- Before replay, call every named lifecycle and Workflow tool required by the procedure. In particular, project Skills should name both `browser_launch` and `workflow_replay` when they require them.
- Preserve the procedure's identity parameters. `accountScope` selects Account/Profile storage, not local/container execution or Skill scope: omit it when the procedure omits it (project first, then available global data); an explicit scope searches only that layer. A missing account is not a browser crash; do not switch identity scope or create an account as an automatic recovery.
- Verify the requested session is live before replay. An unknown session needs an explicit launch with a configured account, not repeated replay attempts.
- Verify business completion with observable waits; ordinary clicks only deliver input. See [workflow-modes.md](references/workflow-modes.md) for action postconditions.
- Replay a known local or hash-pinned Skill Workflow once with `workflow_replay`; read `workflow_run_result` only on failure.
- Global Skill scope is the default. Use `skillScope="project"` only for a Workflow bundled under the current project's `.pi/skills` root.
- Large structured inputs should use one-time `parameterSetId`; keep arrays and step traces out of model context.
- Authoring path: clean trace/recording -> promote -> TargetPlans/assertions -> validate/dry-run -> end-to-end replay -> publish.
- Ordinary actions require one target; process deliberate target sets with bounded `foreachTarget` as described in [workflow-modes.md](references/workflow-modes.md).

## Hard Gates

- Use `interactionMode="humanized"`; use `direct` only when the user explicitly requests it. Humanized CDP input does not make automation undetectable.
- Reuse the intended fixed Profile before requesting credentials. Never store passwords, cookies, tokens, or authenticated proxy URLs in accounts or Workflows.
- Login, submit, upload, publish, delete, purchase, payment, identity changes, browser lifecycle changes, and sensitive Workflow actions require explicit confirmation.
- Prefer environment references or authorized SecretRef values for sensitive input; literal secrets require the explicit plaintext-risk flags.
- For named local credentials, use `local_credentials_get({ label })`; `local_credentials_find` is for fuzzy discovery. Read [security.md](references/security.md) before lookup or login for scope, unlock and field-binding rules. Never read/decrypt vault files or request plaintext to bypass a lock.
- A login timeout alone is not evidence of CAPTCHA or device verification. On failure, read the failed step and inspect the current page once when needed. Report observed validation or challenge evidence; otherwise report the exact failure without guessing or automatically submitting again.
- Stop on CAPTCHA, 2FA, device verification, security notice, rate limit, account-risk evidence, or `waiting_for_user`. Never bypass a challenge.
- Do not run detection experiments in a real authenticated Profile without explicit scope-specific approval.

Read only the reference needed for the task:
- [security.md](references/security.md): credentials, proxies, sensitive actions, detection testing.
- [backends.md](references/backends.md): Chrome/fingerprint choice, accounts, Profiles, frames, platform limits.
- [interaction-behavior.md](references/interaction-behavior.md): pointer, keyboard, timing, challenge and humanization limits.
- [canvas-audit.md](references/canvas-audit.md): Canvas diagnostics and authenticated-Profile restrictions.

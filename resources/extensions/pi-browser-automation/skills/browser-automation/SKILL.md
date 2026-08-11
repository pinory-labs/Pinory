---
name: browser-automation
description: Control rendered web pages with fixed browser identities, humanized CDP input, deterministic Unified Workflows, and manual challenge handoff.
---

# Browser Automation

Use the exact browser tool names specified by each procedure. Host runtimes may qualify tool names; local names such as `browser_launch` remain the procedure-level identifiers.

If a required tool is not currently available, use the host runtime's normal capability discovery path. Never skip a required step because its tool was initially deferred.

## Choose A Mode

- **Explore**: one-off, unfamiliar, short-lived, or frequently changing pages. The model reads state before each action; adaptation is better but Token cost grows with actions.
- **Workflow**: repeated, stable, batch, or long-term operations. Explore once, publish a deterministic Unified Workflow, then use one compact replay call. Token cost should not grow with item count.

Recurring work defaults to Workflow. Read [workflow-modes.md](references/workflow-modes.md) when authoring or converting a flow; normal replay does not need that document.

## Explore

1. Call `browser_environment`; reuse a matching session or launch the fixed `default` fingerprint identity.
2. Call `browser_state` before ref-based actions and again after navigation or material page changes.
3. Use indexed browser actions; use `browser_frames` and switch frame context when needed.
4. Verify resulting state, URL, popup, dialog, download, or business confirmation. A click alone is not success, and DOM quiet is not proof that framework or business state finished updating.
5. If the task will recur, record/promote the successful trace instead of exploring again.

## Workflow

- Before replay, call every named lifecycle and Workflow tool required by the procedure. In particular, project Skills should name both `browser_launch` and `workflow_replay` when they require them.
- Keep action mechanics separate from business completion. `check`, `uncheck`, and `selectOption` verify their declared control state; after ordinary clicks use `waitForSelector`, `waitForHidden`, `waitForText`, `waitForUrl`, or allowlisted `waitForState` conditions. Do not use a fixed-duration `wait` when an observable condition exists.
- Replay a known local or hash-pinned Skill Workflow once with `workflow_replay`; read `workflow_run_result` only on failure.
- Global Skill scope is the default. Use `skillScope="project"` only for a Workflow bundled under the current project's `.pi/skills` root.
- Large structured inputs should use one-time `parameterSetId`; keep arrays and step traces out of model context.
- Authoring path: clean trace/recording -> promote -> TargetPlans/assertions -> validate/dry-run -> end-to-end replay -> publish.
- Anchor TargetPlans may intentionally return multiple visible elements. Ordinary actions still require one target; use the bounded `foreachTarget` Workflow step and `{ "$target": "item" }` inside its child steps when each matching element must be processed.

## Hard Gates

- Use `interactionMode="humanized"`; use `direct` only when the user explicitly requests it. Humanized CDP input does not make automation undetectable.
- Reuse the intended fixed Profile before requesting credentials. Never store passwords, cookies, tokens, or authenticated proxy URLs in accounts or Workflows.
- Login, submit, upload, publish, delete, purchase, payment, identity changes, browser lifecycle changes, and sensitive Workflow actions require explicit confirmation.
- Prefer environment references or authorized SecretRef values for sensitive input; literal secrets require the explicit plaintext-risk flags.
- Stop on CAPTCHA, 2FA, device verification, security notice, rate limit, account-risk evidence, or `waiting_for_user`. Never bypass a challenge.
- Do not run detection experiments in a real authenticated Profile without explicit scope-specific approval.

Read only the reference needed for the task:
- [security.md](references/security.md): credentials, proxies, sensitive actions, detection testing.
- [backends.md](references/backends.md): Chrome/fingerprint choice, accounts, Profiles, frames, platform limits.
- [interaction-behavior.md](references/interaction-behavior.md): pointer, keyboard, timing, challenge and humanization limits.
- [canvas-audit.md](references/canvas-audit.md): Canvas diagnostics and authenticated-Profile restrictions.

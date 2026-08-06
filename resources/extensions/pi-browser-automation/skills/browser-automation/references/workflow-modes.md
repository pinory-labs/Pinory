# Browser Automation Modes

## Exploration Mode

Use exploration for one-off tasks, short-lived diagnostics, unfamiliar pages, or frequently changing interfaces.

Loop:
1. Read `browser_state`.
2. Act through current refs.
3. Re-read state after navigation or material DOM changes.
4. Verify the intended result rather than trusting a click.

This mode lets the model adapt to page changes, but every state read and action consumes context. Do not use it for recurring batch work.

## Workflow Mode

Use Unified Workflow for repeated business operations, batches, stable authenticated flows, or any task expected to run more than once. Normal replay should be one `workflow_replay` call with compact parameters or a one-time `parameterSetId`; inspect full run diagnostics only on failure.

Author once:
1. Complete the flow successfully in exploration mode.
2. Record a clean trace or start deterministic recording.
3. Promote to Unified Workflow version 1.
4. Replace fragile ordinals with top-level TargetPlans and `targetRef`; use bounded anchor relations for nearby business semantics.
5. Add explicit postconditions, assertions, side-effect boundaries, popup/frame lifecycle, outputs, and challenge behavior.
6. Validate, dry-run, and replay end to end before publishing.
7. Bundle the Workflow as a hash-pinned direct `references/*.json` file in a global or project Skill.

Replay rules:
- Runtime values fill declared parameters; they never become selector or formula code.
- Targets must resolve to exactly one visible element.
- Plain `click`, key, hover, and drag steps promise event delivery, not an inferred business result. Follow them with `waitForSelector`, `waitForHidden`, `waitForText`, `waitForUrl`, or `waitForState` when later steps depend on asynchronous state.
- `waitForState` is an allowlisted element-state wait for `visible`, `text`, `value`, `attribute`, `count`, `checked`, `selected`, `expanded`, or `disabled`. Use `stableMs` when a transient match must not pass; do not replace observable conditions with fixed sleeps.
- `check`, `uncheck`, and `selectOption` are semantic actions and verify their declared target state through the shared bounded postcondition engine, including selector re-resolution after framework node replacement.
- Formal replay does not auto-heal selectors.
- A challenge pauses as `waiting_for_user`; resume only after explicit user handling.
- Keep model-visible output compact. Persist detailed steps and target proofs for failure diagnostics.
- For large structured inputs, use a bounded one-time parameter set so model Token cost does not grow with batch size.

## Selection Rule

Choose exploration when adaptation is the product. Choose Workflow when repetition, cost, determinism, auditability, or batch size matters. If an exploratory task succeeds and will recur, promote it instead of repeating model-driven actions.

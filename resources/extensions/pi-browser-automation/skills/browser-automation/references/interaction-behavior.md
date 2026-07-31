# Interaction Behavior

A browser fingerprint and stable Profile are not sufficient by themselves. Sites may score input cadence, pointer paths, scrolling, focus changes, navigation timing, retries, and task-level behavior.

## Current Implementation

- Clicks use bounded Bezier pointer paths with 14-24 primary points.
- Long pointer moves may use a small overshoot followed by a corrective path.
- Click targets vary within a bounded area near the element center.
- Pointer hover, down/up, and post-action pauses use bounded timing.
- ASCII text uses per-key `keyDown` and `keyUp` events with key codes and Shift modifiers.
- Non-ASCII text uses CDP IME composition plus text insertion.
- Natural typing may make and correct one low-probability adjacent-key mistake in non-sensitive long text.
- Sensitive input always uses precise typing without mistakes.
- Scrolls use 6-10 eased wheel segments and may perform one small reverse-and-return review motion.
- Clicks, scrolling, tab switches, and direct navigation wait for DOM/layout/resource-count stability.
- Post-action pauses are derived from action type, visible text length, and control density.
- Actions activate their CDP page target before pointer or keyboard input. This is required after popup and tab changes; otherwise real `Input` commands can hang on a background target. On the accepted Windows build, `Page.bringToFront` switched the active Chromium tab without changing the operating-system foreground-window PID.
- Visible CAPTCHA, human verification, device verification, security challenge, rate-limit, and account-risk indicators stop automation before further interaction.
- `browser_state` reports a detected challenge without trying to interact with it.

These controls model action mechanics and basic page-aware pacing. They do not make automation undetectable or reproduce every operating-system input detail.

## Interaction Modes

- `humanized`: project default; enables pointer paths, page-aware timing, per-key input, corrected mistakes, eased scrolling, and reading pauses.
- `direct`: explicit override for tasks where the user says simulation is unnecessary; uses direct pointer movement, bulk text insertion, single-step scrolling, and no humanized pause. Challenge detection and state-settling safety remain enabled.

Do not select `direct` merely for speed. The user must explicitly request it or change the saved account configuration.

## Typing Styles

- `natural`: default for ordinary non-sensitive text; uses per-key events and may include one corrected mistake in sufficiently long alphabetic text.
- `precise`: uses per-key events without intentional mistakes.
- Sensitive input is forced to `precise` even if another style is requested.

Recorded workflows preserve the selected typing style.

## Remaining Limits

- Content understanding is approximated by visible text length and control density, not semantic reading comprehension.
- IME events are produced through CDP and do not reproduce a specific installed Windows input method's complete candidate-window behavior.
- Clipboard paste, drag-and-drop, text selection, and multi-step keyboard shortcuts do not yet have separate behavior models.
- DOM/layout/resource-count stability is not a complete network-idle detector for WebSockets, streaming responses, or background requests.
- Challenge detection is heuristic and may need target-specific indicators; screenshots and manual handoff remain necessary.
- Account-specific calibrated behavior profiles are not yet persisted separately from workflows.

## Navigation Behavior

- Avoid direct deep-link navigation and manually constructed URLs during an in-site workflow.
- Use the site's visible navigation, search box, search results, menus, pagination, and links when those paths are available.
- Direct `browser_open` navigation is appropriate for the initial trusted entry page, an explicitly requested URL, a public diagnostic page, or recovery when the normal UI path is unavailable.
- Prefer the site's homepage or normal entry route over a deep content URL when starting an authenticated workflow.
- Preserve normal referrer, history, SPA state, and route transitions. Do not replace a click with direct navigation merely because the destination URL is known.
- Do not repeatedly reopen or refresh a URL after an error. Inspect state and stop on challenges or unexpected redirects.

## Rules

- Do not add random delays everywhere. Randomness without task semantics can be as abnormal as constant timing.
- Prefer state-driven waits, then add bounded timing variation appropriate to the action.
- Keep a single account's interaction settings stable across sessions.
- Never use humanized input as a claim that automation is undetectable.
- Stop on CAPTCHA, device verification, security notices, rate limits, or unexpected login state changes.
- Sensitive actions still require explicit confirmation regardless of interaction style.

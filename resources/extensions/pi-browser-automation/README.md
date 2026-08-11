# Pi Browser Automation

Built-in PiAgentUI system plugin for direct Chromium control through CDP. It remains disabled until enabled globally or for a project, and its MCP worker starts lazily on first use.

Capabilities:

- Existing Chrome and managed Chrome sessions.
- fingerprint-chromium stealth sessions with fixed account seeds and profiles.
- Compact indexed page state for agents.
- Humanized click, hover, typing, key chords, select, check/uncheck, double/right click, drag/drop, scrolling, and scroll-into-view.
- Account registry without embedded secrets.
- Disposable logged-out sessions with mandatory domain allowlists and automatic Profile cleanup.
- Managed-session recovery after an unexpected MCP worker exit.
- PiAgentUI screenshot-backed Browser Panel with tabs, navigation, bounded manual page input, and cross-process control leases.
- Native dialog state/handling, bounded session events, confirmed uploads, download completion waiting, and popup/new-tab waiting.
- Deterministic workflow recording, natural-language trace promotion, replay, persisted run diagnostics, and self-contained global Skill export.
- Optional pinned fingerprint-chromium downloader with SHA-256 verification.

The plugin has no runtime npm dependencies. It requires Node.js 22 or newer.

## Platform support

Windows x64 and Linux x64 are the officially supported fingerprint-chromium platforms. The pinned binary, installer, process lifecycle, and identity calibration are platform-selected and SHA-256 verified. The Windows Canvas audit remains Windows-specific; Linux/Docker support uses the same CDP backend and Linux fingerprint build, with the host's display availability determining headed versus headless operation.

On Linux, each browser launch verifies that the inherited temporary filesystem preserves private `0700` directories. Filesystems that add group/other permission bits are bypassed only for the Chromium child process by using `/tmp/pi-browser-automation-<uid>`. Set `PI_BROWSER_AUTOMATION_TMP_DIR` to choose another browser-only directory; an explicitly configured directory that cannot preserve strict permissions fails closed. Profiles remain in their configured project or global data scope.

Managed ordinary Chrome retains an experimental macOS path. Linux uses the installed Chromium/Chrome path when available. The fingerprint backend is rejected outside Windows x64 and Linux x64 instead of forcing a mismatched platform identity.

Browser binaries are not bundled. `browser_environment` only inspects availability. The first confirmed fingerprint launch
automatically downloads the pinned platform archive (Windows ZIP or Linux TAR.XZ), verifies its SHA-256, and installs it into the shared runtime location.
`fingerprint_install` remains available for explicit pre-installation or diagnostics.

The downloaded fingerprint browser is installation-scoped at `${PIAGENTUI_RUNTIME_DIR}/browsers/fingerprint-chromium` (or `runtime/browsers/fingerprint-chromium` when unset). Workflows, runs,
downloads, artifacts, and default accounts/Profiles are project-scoped under `<cwd>/.pi/data/pi-browser-automation`.
Global accounts and Profiles live under `userdata/.pi/data/pi-browser-automation` and are never selected by fallback;
pass `accountScope: "global"` explicitly. A bare `default` always means the current project's `project:default`.

The project default is the saved `default` fingerprint-chromium account with `interactionMode: "humanized"`. An implicit `browser_launch` resolves to that identity. Ordinary Chrome or `interactionMode: "direct"` must be explicitly requested. Use `fingerprint_seed_search` to rank seeds against an ephemeral `127.0.0.1` calibration page, then use `browser_identity_probe` to inspect the chosen identity without contacting a detection website. Use `canvas_consistency_probe` to compare real and spoofed Canvas output across repeated draws, reloads, restarts, PNG APIs, iframe, OffscreenCanvas, and Worker contexts using disposable local Profiles only.

Managed browser identities persist a fixed `viewport` with a default of `1920x1080`. `account_save` changes that identity default for future launches. An optional `viewport` on `browser_launch` or `browser_disposable_launch` overrides it only for that browser session; it does not mutate the account and expires on `browser_stop` or process exit. Resolution is scoped to a browser session rather than a chat turn or tab, so exploratory actions and every tab in the same session remain stable while separate sessions can use different sizes. Updating an account does not resize a running browser; the new value applies on its next launch. Runtime summaries expose both the requested `viewport` and measured `actualViewport`.

Long diagnostics run as persistent background jobs by default. Poll with `browser_job_status`, retrieve a completed result with `includeResult=true`, or cancel with `browser_job_cancel`. Set `background=false` only when a synchronous result is required. Jobs persist their state and become `interrupted` rather than falsely completed if the MCP worker exits.

Account updates use an inter-process registry lock and revision counter. Profile locks prevent different MCP workers or agents from launching the same Profile concurrently and record the actual browser PID obtained through browser-level CDP, not only the short-lived Windows launcher PID. Browser-level CDP disconnects plus a bounded local health check remove stale runtime records and release the Profile lock; normal stop waits until the CDP endpoint and delayed Profile writes are quiet.

After an unexpected or idle MCP worker exit, a new worker automatically restores managed sessions whose verified browser PID remains alive. A graceful worker shutdown preserves eligible managed browser processes instead of closing them, then recovery atomically adopts the existing Profile lock only when the old owner PID is dead and the lock's browser PID matches the persisted runtime. Attached sessions are not adopted. Disposable sessions and sessions backed by an authenticated loopback proxy gateway are also not preserved because the gateway dies with its worker; restarting that identity is safer than exposing a browser with a broken proxy path.

## Browser Panel

PiAgentUI discovers the static `uiPanels` manifest entry without starting the MCP worker or a browser. Opening the Browser tab loads a sandboxed same-origin iframe and calls the plugin's project-scoped `browser-panel` Server API only on bootstrap or user action. The panel does not poll screenshots, start a screencast, invoke a model, write chat history, or change Token usage.

A panel refresh uses a separate CDP client for an already running local browser target, captures the visible viewport as JPEG quality 78 with Chromium's speed-optimized encoder, and writes it to the PiAgentUI-owned project media directory. The client is reused only for that panel/target lifecycle, panel actions are serialized, and the connection closes on target or session change, panel close, bounded state eviction, or five minutes of inactivity. This avoids repeated `Runtime.enable` / `Page.enable` handshakes without adding polling or a resident service:

```text
<cwd>/.pi/data/pi-browser-automation/ui-panels/browser/<pi-session-id>/view-0.jpg
<cwd>/.pi/data/pi-browser-automation/ui-panels/browser/<pi-session-id>/view-1.jpg
```

PiAgentUI streams those files through its authenticated `no-store` media route. The two-slot ring prevents per-refresh accumulation; only the newest 40 panel-session directories are retained when a panel bootstraps. Screenshot bytes do not pass through `/api/plugin-api` JSON and are not added to workflows, traces, run records, or model context. A screenshot gets one bounded retry only after a CDP timeout; no timer-driven capture is introduced.

The panel supports read-only session/tab selection and explicit `Take control` / `Return to Agent` handoff. While a 90-second renewable manual lease is active, the MCP worker rejects CDP input, navigation, upload, dialog handling, and foreground activation before those commands reach the browser. Agent mutations publish a 1.5-second cross-process quiet window, so the panel cannot take control in the middle of a pointer or keyboard sequence. The iframe renews its lease with one small JSON request every 30 seconds only while controlled and releases on close; stale leases expire automatically.

Pointer and wheel input carries the screenshot epoch and target ID. The server rejects stale coordinates after any newer capture. Drag gestures are sampled in the iframe and sent as one bounded request with at most 80 points; wheel deltas are merged for 130 ms; keyboard presses are batched for 60 ms and trigger one delayed screenshot refresh after input becomes idle. Manual input is never recorded in Agent traces. On handback, the selected target ID is persisted; the MCP manager rebinds that tab and clears frame/ref state before the next Agent read or input.

The panel deliberately does not implement noVNC, Xvfb, video streaming, DOM mirroring, target-site iframe embedding, or automatic screenshots into the model. JavaScript dialogs, file upload paths, browser chrome, extension popups, and OS dialogs continue to use their existing structured tools or the owned native Windows browser window.

Use `browser_disposable_launch` for public diagnostics and low-risk logged-out tasks. It does not write an account record, requires a non-empty exact-host allowlist, blocks sensitive click/type actions and uploads, and removes its uniquely named Profile after normal stop or stale-runtime cleanup. It is not a temporary login container.

Native `alert`, `confirm`, `prompt`, and `beforeunload` dialogs are captured from CDP before page evaluation so a frozen JavaScript thread does not make `browser_state` time out. Use `browser_dialog` to inspect, accept, or dismiss them. `browser_events` exposes a 200-item bounded, drainable buffer for dialog and download lifecycle events. Open Shadow DOM controls are indexed with ref-local `shadowpath` selectors and can use the normal click/type flow. `browser_frames` merges the page frame tree with attached out-of-process targets and labels each frame as `same-process` or `oopif`. Use `browser_switch_frame` to select a frame for state/click/type/upload, and omit `targetId` to return to the main document. OOPIF commands use a flat CDP child session; same-process Runtime commands use an isolated execution context while physical mouse events use element content quads on the root session. Same-process upload resolves the file input's remote object and calls `DOM.setFileInputFiles` without reading file contents. Frame URLs are sanitized in output and rechecked against the account domain policy before selection; cross-origin interaction is never faked through the main document. Recorded frame click/type/scroll actions store a sanitized versioned locator (frame kind, URL path, title, sibling ordinal, and parent chain) rather than unstable frame or target IDs, then resolve the current frame tree during replay. Managed sessions configure a per-session download directory and report completion through CDP. `browser_upload` uses `DOM.setFileInputFiles`; it always requires confirmation and accepts the absolute local path only through an uppercase environment-variable reference. Download event URLs have credentials, query strings, and fragments removed before they reach tool output.

These patterns were adapted from the MIT-licensed Browser Harness, BrowserAct, and Stagehand interfaces, the AGPL-3.0 workflow-use design, plus the Apache-2.0 Playwright, Puppeteer, and agent-browser flat-session designs. See `THIRD_PARTY_NOTICES.md` for pinned upstream commits, source snapshots, and scope. No source from workflow-use is copied into this plugin. Their Python daemon, hosted caches, cloud services, CAPTCHA handling, TLS/proxy rotation, and remote handoff are not bundled.

## Deterministic workflows

The plugin exposes one current **Unified Workflow** format (`version: 1`). It directly includes typed parameters, stable frame and element locators, reusable top-level `targets` referenced by `targetRef`, structured parameter/variable/item references, declared outputs, nested `if`, bounded `foreach`, and explicit `foreachTarget` set processing, per-step timeout/retry/on-error policy, all supported humanized interactions, wait/assert/extract steps, and persistent run IDs with redacted timing and attempt records. A `foreach` may deterministically collect a structured result for each completed data iteration; `foreachTarget` can process each visible DOM target from a locator without weakening unique-target checks for ordinary actions. There are no user-facing legacy workflow generations or migration choices. The condition interpreter accepts only a bounded operator allowlist and never evaluates workflow-provided JavaScript.

Every live session keeps a bounded 500-action privacy-aware successful-action trace. This lets an agent complete an exploratory task from natural language first and then call `workflow_promote_trace` to create a validated Unified Workflow draft. Input actions become typed parameters; sensitive input values are represented only by parameter names and must still be supplied through uppercase environment-variable references. Use `workflow_trace(clear=true)` before a new exploratory task when the resulting workflow should contain only that task. Promotion is deterministic and intentionally produces a reviewable draft: add explicit assertions, outputs, and conditions with `workflow_validate` and `workflow_save` before treating it as a production workflow.

Recorded elements carry a versioned locator candidate set using stable attributes, labels, role plus accessible name, visible text, XPath, and structural selectors. Reusable target plans may also use an `anchor` candidate: a broad control set is narrowed by nearby semantic evidence through a bounded jQuery-style relation DSL (`closest`, `parent`, `parents`, `find`, `children`, `next`, `prev`, `siblings`, `filter`, `has`, `not`, `eq`, `first`, and `last`). Formulas are compiled to a restricted AST; workflow JavaScript is never executed. A normal action requires one visible surviving element; an intentional multi-target workflow uses `foreachTarget`. Ambiguity fails with bounded target receipts instead of silently clicking the first match. Current input values are excluded from compact page-state text so passwords and form contents do not become locator context.

Anchor resolution is main-first: every Anchor starts again from the same `$(this)` main candidate, and all Anchors filter main candidates with AND semantics. Failure receipts identify main count, each Anchor's before/pass/filter counts, the Anchor that reduced candidates to zero, and final visible uniqueness. `workflow_locator_probe` exposes the same bounded receipt without performing browser mutations. See [Anchor Locator Authoring](skills/browser-automation/references/anchor-locators.md) for JSON examples, parameter escaping, relation methods, diagnostics, and the fixed-column/Portal/virtual-list/Shadow-DOM boundary.

`workflow_export_skill` writes a self-contained `references/workflow.json` and embeds its canonical SHA-256 in the generated Skill instructions. The canonical algorithm is `sha256(stable-json-v1)`: validate the parsed workflow, recursively sort object keys, serialize, and hash that result. It is not the SHA-256 of the raw JSON file bytes. `workflow_skill_inspect` reads and validates a bundled workflow without browser activity or confirmation and returns the canonical hash, algorithm, validation messages, and resolved path. A domain Skill may bundle the same validated format in a direct `references/*.json` file and replay it with `skill`, `workflowFile`, and the inspected canonical hash. Skill names and relative paths are strictly validated below the selected global or current-project Skill root; project loading requires explicit `skillScope: "project"` and host-injected project context. Path escape, files over 1 MiB, schema mismatches, and hash mismatches fail closed. Hash mismatch errors include both supplied and actual canonical hashes plus a review-before-replay recovery hint. Replay can accept either inline parameters or a one-time `parameterSetId` written under the shared workflow-input spool. A parameter set is name-bound, size-limited, expires within 24 hours, and is deleted after terminal execution while remaining available for a paused challenge. Replay and resume return compact summaries without the full step array; spooled runs return only an output reference and bounded output counts. `workflow_run_result` exposes persisted step durations, retries, target diagnostics, redacted outputs, and non-sensitive input-event counts only when requested. Completed runs are retained for 30 days with a 200-file cap; active and `waiting_for_user` runs are preserved. `popupWait` records the originating target, `closePage` closes the child target before returning to that exact page, and confirmed `closeSession` can terminate the managed browser as a final workflow step.

Challenge evidence is classified as `strong`, `medium`, or `weak`. Strong and medium evidence stop automation and persist the run as `waiting_for_user`; weak evidence is reported without blocking. `workflow_resume` requires explicit confirmation and an explicit `retry` or `continue` decision. Retry re-executes the waiting step; continue marks it as manually completed and resumes from the next stable step path. Required parameters must be supplied again; sensitive values use uppercase environment references or provider-backed SecretRefs, and a changed workflow hash blocks resume. `workflow_dry_run` reports parameters, sensitive steps, side effects, outputs, and bounded step count without browser execution; `workflow_delete` removes only the local definition.

All MCP tool failures use one bounded diagnostic contract with the tool name, session, failure phase, current page URL without query or fragment, and a targeted recovery suggestion. Workflow failures additionally include the exact step ID, nested path, action type, attempt, and persisted `failedStep`. Locator ambiguity reports total, visible, and hidden counts for every candidate; bounded element summaries are collected only after all candidates fail, so successful replay does not pay that diagnostic cost. Input values, secret fields, URL queries, screenshots, full DOM, and tool arguments are never added to this report.

## SecretRef login input

`browser_type` strongly prefers `textRef` or a provider-backed `secretRef` for sensitive values. SecretRef requires `sensitive=true` and `confirm=true`, plus a manifest permission for the `browser_type` action. The bundled manifest allows this action for any registered Secret Provider, so users do not have to bind a credential UUID in plugin settings; the SecretRef supplied by the current workflow is still checked and approved individually. The MCP worker requests approval through the PiAgentUI loopback Secret Broker, consumes the approved value for one input action, and releases the lease in `finally`. The value is excluded from MCP arguments, workflows, traces, run records, logs, and result metadata; sensitive input results also omit character counts. Missing Broker identity, provider failure, undeclared references, denied or expired approval, and invalid leases fail closed before input.

A user may explicitly choose literal sensitive input with `sensitive=true`, `confirm=true`, and `allowPlaintext=true`. Workflow replay and resume use the equivalent `allowPlaintextSensitive=true` plus `confirmSensitive=true`. These flags are false by default. Plugin traces, workflow definitions, run records, logs, and results remain redacted, but a literal necessarily enters the chat/MCP request path before the plugin receives it. Workflow definitions and sensitive defaults still cannot contain literals.

Authenticated automation is Profile-first. Reuse the intended fixed Profile and inspect the current page before requesting a credential. Resolve a SecretRef only after the expected login form is confirmed and the user approves the login action. After successful login, preserve that Profile session. 2FA, CAPTCHA, device verification, legal acknowledgement, recovery, payment authorization, and security challenges always require human handoff.

## Proxy security

`proxyServer` accepts only credential-free HTTP, HTTPS, SOCKS4, or SOCKS5 URLs. For an authenticated HTTP(S) upstream proxy, store the complete URL only in an uppercase environment variable and save its name as `proxyRef`. At launch, the plugin starts an ephemeral HTTP gateway bound to `127.0.0.1`, injects upstream authorization in memory for HTTP and CONNECT traffic, and gives Chrome only the credential-free loopback URL. The gateway closes with the browser runtime. A missing or invalid `proxyRef` fails closed before Chrome starts; credentials are never written to account records, workflows, runtime summaries, or logs.

Proxied launches disable QUIC and non-proxied WebRTC UDP to reduce direct network bypass. This does not prove that DNS, WebRTC, IP, or protocol leaks are absent for a real provider; validate those surfaces with a disposable Profile and the intended stable proxy before using an authenticated account. `allowedDomains` is unrestricted when empty or omitted; sensitive accounts should use a non-empty exact-host allowlist. Subdomains are included, while wildcards, URLs, ports, and top-level suffixes are rejected.

The optional `npm run test:stability` gate runs ten fixed-Profile fingerprint restarts against a local workflow covering visible navigation, precise input, click, scroll, result verification, and full identity-signature comparison. The v0.5.0 and v0.13.0 release runs each completed 10/10 cycles successfully with one stable identity signature.

## Fingerprint-chromium 148 Canvas compatibility

Controlled Windows testing isolated Pixelscan's `Masking detected` result to fingerprint-chromium's Canvas spoofing. Font, Audio, ClientRects, and GPU spoofing did not remove the result individually. For sites that reject Canvas masking, configure the account with:

```json
{
  "mode": "fingerprint",
  "disableSpoofing": ["canvas"]
}
```

This retained the tested Sannysoft automation passes and removed the explicit Pixelscan masking result. Pixelscan's overall scan still remained pending, as it also did with ordinary Chrome, so this is not a guarantee of passing every risk engine.

Disabling Canvas spoofing exposes the host's real Canvas output. Multiple accounts on the same machine can therefore become easier to correlate. Keep the setting account-specific and use it only when that tradeoff is acceptable. `account_save`, `account_list`, and `browser_launch` return a warning describing the active side of this tradeoff.

The local consistency probe confirmed that this was not limited to one bad seed. Across four seeds, spoofed main-thread `measureText()` returned implausible near-zero values while Worker metrics remained real, `toDataURL()` changed while `toBlob()` stayed byte-identical to the real output, and Worker OffscreenCanvas disagreed with the main thread. Real Canvas passed every tested local consistency check. See `skills/browser-automation/references/canvas-audit.md` for the evidence and limits.

Because Canvas was the only spoofing surface that produced an explicit failure in the controlled matrix, target-site Canvas usage is the first analysis priority. Public bundles, Worker/Wasm assets, browser cache, and upload payload structure can show whether the site reads or transmits Canvas-derived data. This materially reduces uncertainty around the known fingerprint-chromium issue, but it does not cover IP, TLS, HTTP protocol, behavior, account history, or server-side scoring. See `skills/browser-automation/references/canvas-audit.md`.

## Interaction behavior

The plugin uses bounded Bezier pointer movement with optional overshoot correction, page-aware pauses, per-key keyboard events, CDP IME composition, corrected non-sensitive typing mistakes, eased segmented scrolling, CDP target activation, DOM/layout stability waits, and challenge-stop detection. Target activation is required after a popup or tab change so real CDP mouse and keyboard input does not hang on a background target. Windows acceptance verified that `Page.bringToFront` changed the active Chromium tab without changing the operating-system foreground-window PID; PiAgentUI remained the foreground application. Sensitive text always uses precise typing. These controls improve action mechanics and workflow pacing but do not make automation undetectable or reproduce every operating-system input detail.

Action completion and application completion are separate contracts. DOM/layout quiet only means the page is mechanically ready for another observation; it does not prove that a delayed Vue/React state update, validation request, price recalculation, or business submission finished. Plain `click`, key, hover, and drag actions therefore do not guess an application-specific result. Commands that declare a target control state, currently `check`, `uncheck`, and `selectOption`, use one shared bounded postcondition poller: each sample resolves the original selector again, the expected state must remain stable briefly, and timeout errors persist the same structured action/condition/before/last receipts. Unified Workflows should follow ordinary actions with `waitForSelector`, `waitForHidden`, `waitForText`, `waitForUrl`, or the allowlisted `waitForState` step. `waitForState` supports `visible`, `text`, `value`, `attribute`, `count`, `checked`, `selected`, `expanded`, and `disabled`; it never evaluates workflow-provided JavaScript. Use a fixed-duration `wait` only when no observable condition exists.

Within a site, prefer visible navigation, search, menus, pagination, and links instead of direct deep-link jumps. Direct URLs are mainly for the initial trusted entry, explicitly requested targets, public diagnostics, or recovery when the normal UI route is unavailable. This preserves normal referrer, history, and application state. See `skills/browser-automation/references/interaction-behavior.md`.

## SecretRef credential fields

`browser_type` and sensitive Unified Workflow parameters can resolve either the `secret` or `username` field from one provider-backed SecretRef. Use `field: "username"` for the account identifier and `field: "secret"` for the password; omitting `field` resolves `secret`. Both fields must use `sensitive: true`, explicit confirmation, and the existing one-action Broker lease. Unknown fields, missing usernames, and `username` requests against single-file Docker Secrets fail closed. Only the selected string reaches the input action, and resolved values are removed from traces, runs, logs, and errors.

## Detection-test safety

Do not run fingerprint experiments, injected API hooks, request replay, or multi-backend comparisons in a real authenticated account Profile. Loading an authenticated page alone can alter device trust or trigger verification, rate limits, and suspension. Use public or logged-out pages, offline script analysis, or a dedicated disposable test account. Real-account observation must remain passive, use the existing stable Profile, and require explicit confirmation of the account, site, backend, and exact actions.

# Third-Party Design References

This plugin uses its own Node.js CDP implementation. The following MIT-licensed projects were reviewed and informed specific interface and lifecycle decisions.

## Browser Harness

- Project: `browser-use/browser-harness`
- Reviewed commit: `34e942fd7ca5d8adec129e64bddbb97c334bad1f`
- License: MIT, Copyright (c) 2026 Browser Use
- Reference URL: https://github.com/browser-use/browser-harness

Adapted design patterns:

- Bounded CDP event buffering and drain semantics.
- Pending JavaScript dialog state surfaced before page evaluation.
- Reactive `Page.handleJavaScriptDialog` handling.
- File upload through `DOM.getDocument`, `DOM.querySelector`, and `DOM.setFileInputFiles`.
- Browser download behavior with CDP completion events.
- Explicit cross-origin iframe targeting instead of pretending ordinary document selectors cross origins.

The Python daemon, IPC implementation, editable helper runtime, cloud integration, telemetry, and domain skills are not embedded in this plugin.

## BrowserAct Skills

- Project: `browser-act/skills`
- Reviewed commit: `060f5be942894174722a705b2c450c3e082db379`
- License: MIT, Copyright (c) 2026 BrowserAct
- Reference URL: https://github.com/browser-act/skills

Referenced interface patterns:

- Session-scoped `dialog status/accept/dismiss` semantics.
- Indexed upload actions.
- Explicit session ownership and disposable/privacy-mode documentation.
- Human handoff as a separate product capability.

BrowserAct's CLI engine, stealth service, CAPTCHA solving, TLS rotation, proxy rotation, and remote-assist service are not embedded in this plugin.

## Flat CDP Session References

The following Apache-2.0 implementations informed the v0.10.0-v0.13.0 transport, OOPIF lifecycle, frame-tree, same-process execution-context, DOM quad, and upload design. Their runtime code is not bundled.

- Playwright `CRConnection` and Chromium auto-attach model: one transport, a session map, top-level `sessionId` routing, and `Target.setAutoAttach({flatten:true})`.
- Puppeteer `Connection.ts`: global command IDs, per-session message dispatch, and attach/detach session lifecycle. Reviewed source snapshot SHA-256: `4cca6485620f00a888e9686cde78b862d2cf1c242bd84f248bbdc51ef9ec06de`.
- agent-browser native CDP client, actions, snapshot, browser manager, and iframe issue history: event envelopes retain `session_id`, dynamic iframe events require continuous listening, frame selection starts from `Page.getFrameTree`, and cross-origin frames require their own effective CDP session. Reviewed source snapshot hashes are recorded in `F:\downloads\browser-reference\REFERENCE_NOTES.md`.
- Chrome DevTools Protocol Target domain and Chrome debugger frame guidance: flat-session wire format and the distinction between OOPIF sessions and same-process execution contexts.

The local audit snapshots and URLs are documented in `F:\downloads\browser-reference\REFERENCE_NOTES.md`; they are not project dependencies.

## Workflow Generation And Deterministic Replay References

### workflow-use

- Project: `browser-use/workflow-use`
- Reviewed commit: `fa53b3d4e49356f81f3c70496d54a465da30e93d`
- License: AGPL-3.0, Copyright (c) 2024 Browser Use Inc.
- Reference URL: https://github.com/browser-use/workflow-use

Reviewed design patterns:

- Convert a successful agent history into deterministic semantic steps.
- Identify user-entered values as reusable parameters.
- Keep workflow validation separate from execution.
- Preserve action context while removing exploratory-only history.

No workflow-use source code, Python runtime, Pydantic models, prompts, UI, database, healing service, or AGPL-covered implementation is copied or bundled. The plugin implements an independent workflow schema and executor against its existing Node/CDP interfaces.

### Stagehand

- Project: `browserbase/stagehand`
- Reviewed commit: `fb83722b641171a4d5e6482482ea378c30cdfabf`
- License: MIT, Copyright (c) 2024 Browserbase Inc.
- Reference URL: https://github.com/browserbase/stagehand

Adapted design patterns:

- Use model-assisted exploration once, then prefer a validated deterministic fast path.
- Key reusable actions by stable instruction/parameter shape rather than secret values.
- Validate cached locators against the current page before acting.
- Treat a mismatch as a cache miss or explicit failure instead of silently clicking a different element.

Stagehand's SDK, hosted Browserbase cache, LLM handlers, Playwright-derived browser layer, closed-shadow piercer, and self-healing service are not bundled.

## Other References

Chrome DevTools Protocol, Playwright, Puppeteer, agent-browser, browser-use, Patchright, Camoufox, and fingerprint-chromium are evaluated per capability. General browser-control features must remain compatible with this plugin's fixed Profile/seed/proxy identity model, challenge-stop policy, and separate Chrome/fingerprint backends.

## Visible display runtime

The Linux visible-display implementation preserves the following MIT notices for
the display/session mechanisms that informed its RFB, X11, lease, and launcher
boundaries. Runtime names and environment variables are Pinory-owned.

MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

MIT License

Copyright (c) 2026 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

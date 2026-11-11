# Browser Backends

## Platform Support

Windows x64 and Linux x64 are the supported fingerprint-chromium release platforms. The installer selects the matching fixed binary and verifies its SHA-256 before extraction. The Windows Canvas evidence remains platform-specific; Linux support uses the same CDP control plane and `--fingerprint-platform=linux`.

Ordinary Chrome on macOS remains experimental. On every platform, `browser_launch` in `chrome` mode selects an explicit account `browserPath` first, then Chromium already in the host-provided runtime `browsers/chromium` directory, then system Chrome/Chromium. Launch never downloads or updates programs. If missing, someone with runtime directory write and download permission must run `browser_install` (ordinary Chromium) or `fingerprint_install` first. A project-only caller can use the installed programs as read-only runtime dependencies. An invalid explicit path fails without fallback. When no display service exists, omit `headed` to use headless mode. On Linux/Docker, explicit `headed: true` starts a session-specific virtual desktop through Pinory Browser Display for viewing and manual takeover in the Browser App; it does not require an existing `DISPLAY` or `WAYLAND_DISPLAY`. fingerprint-chromium is rejected outside Windows x64 and Linux x64.

## Interaction and Window Modes

`browser_launch` accepts an optional `interactionMode`: an explicit `humanized` or `direct` overrides the saved account setting for this browser session only. When omitted, the saved account mode applies; without an account setting, it defaults to `humanized`. Launching does not change the saved account setting. Disposable sessions also default to `humanized`.

`headed` is independent of `interactionMode`: humanized input works in either headed or headless sessions. `headed: false` always selects headless; when omitted, Windows defaults to headed and other platforms follow the display environment.

## chrome

Use `chrome` mode for ordinary tasks, preferring the managed runtime browser before system Chrome. Managed sessions use an isolated plugin profile. An explicitly supplied CDP URL takes precedence: use `browser_connect(cdpUrl)` to attach to that running browser without launching another one. The `url` in `browser_launch` is the page to open, not a browser connection address.

## fingerprint

Use fingerprint-chromium for fixed account identities. The saved `default` account is selected when launch omits both `accountId` and `mode`. With `accountScope` omitted, lookup searches project first, then available global data; an explicit scope searches only that layer. Account scope is independent of the execution backend. Each account must retain the same profile and 32-bit seed. On Windows, test both default GPU spoofing and `gpuMode=real`; use the mode with the most internally consistent WebGL/WebGPU results.

Use `fingerprint_seed_search` before freezing the default seed. It launches only temporary profiles against an ephemeral `127.0.0.1` calibration page, ranks CPU/memory/locale/timezone/Canvas/WebGL consistency against the host, and removes temporary data. Use `browser_identity_probe` to inspect an active session locally without contacting a public detection site.

For controlled diagnostics, `disableSpoofing` may contain `font`, `audio`, `canvas`, `clientrects`, or `gpu`. Keep it empty for the normal seed-derived identity. Treat non-empty values as an explicit account decision because disabling a surface exposes the host value and changes the account fingerprint.

On fingerprint-chromium 148 for Windows, public-site testing found that `disableSpoofing: ["canvas"]` removed Pixelscan's `Masking detected` result while retaining Sannysoft's automation passes. This is the current compatibility preset for sites that reject Canvas masking. It exposes the host Canvas fingerprint, so accounts on the same machine become more linkable; do not enable it globally without accepting that tradeoff.

Canvas is the first target-site audit priority because it is the only fingerprint-chromium spoofing surface that produced an explicit failure in controlled testing. Determining whether a site reads or uploads Canvas data can substantially reduce uncertainty around that known issue, but it does not cover network protocol, IP, behavioral, account-history, or server-side signals. Follow `canvas-audit.md`; do not inject runtime hooks into a real authenticated Profile.

## Alternatives

Patchright is reserved for cases that require a Playwright control plane with patched CDP behavior.

ShardX was evaluated on Windows and then removed from the workspace. Its detection results were promising, but its closed-source runtime, mutable ETag-only supply chain, vulnerable ZIP dependency, Widevine installation failure, and locale/voice inconsistency do not justify keeping it in the current implementation. Do not install or select ShardX unless the user explicitly reopens that decision.

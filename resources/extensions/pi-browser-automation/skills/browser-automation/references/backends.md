# Browser Backends

## Platform Support

Windows x64 is the only officially supported release platform. The fingerprint installer, fixed binary, process lifecycle, identity probes, public detection evidence, and stability acceptance suite are validated there. A Windows VM is only a clean release-test environment; normal operation runs directly on the user's Windows machine.

Ordinary Chrome on macOS and Linux is experimental. The generic CDP layer and browser path discovery may work, but those systems have not passed installation, lifecycle, interaction, and workflow acceptance. fingerprint-chromium is rejected outside Windows because presenting a Windows identity from an unvalidated host would create cross-layer inconsistency.

## chrome

Use installed Google Chrome for ordinary tasks and existing trusted environments. Managed sessions use an isolated plugin profile. To control an already running Chrome, it must expose a CDP endpoint and be attached with `browser_connect`.

## fingerprint

Use fingerprint-chromium for fixed account identities and as the project default backend. The saved `default` account is selected when launch omits both `accountId` and `mode`. Each account must retain the same profile and 32-bit seed. On Windows, test both default GPU spoofing and `gpuMode=real`; use the mode with the most internally consistent WebGL/WebGPU results.

Use `fingerprint_seed_search` before freezing the default seed. It launches only temporary profiles against an ephemeral `127.0.0.1` calibration page, ranks CPU/memory/locale/timezone/Canvas/WebGL consistency against the host, and removes temporary data. Use `browser_identity_probe` to inspect an active session locally without contacting a public detection site.

For controlled diagnostics, `disableSpoofing` may contain `font`, `audio`, `canvas`, `clientrects`, or `gpu`. Keep it empty for the normal seed-derived identity. Treat non-empty values as an explicit account decision because disabling a surface exposes the host value and changes the account fingerprint.

On fingerprint-chromium 148 for Windows, public-site testing found that `disableSpoofing: ["canvas"]` removed Pixelscan's `Masking detected` result while retaining Sannysoft's automation passes. This is the current compatibility preset for sites that reject Canvas masking. It exposes the host Canvas fingerprint, so accounts on the same machine become more linkable; do not enable it globally without accepting that tradeoff.

Canvas is the first target-site audit priority because it is the only fingerprint-chromium spoofing surface that produced an explicit failure in controlled testing. Determining whether a site reads or uploads Canvas data can substantially reduce uncertainty around that known issue, but it does not cover network protocol, IP, behavioral, account-history, or server-side signals. Follow `canvas-audit.md`; do not inject runtime hooks into a real authenticated Profile.

## Alternatives

Patchright is reserved for cases that require a Playwright control plane with patched CDP behavior.

ShardX was evaluated on Windows and then removed from the workspace. Its detection results were promising, but its closed-source runtime, mutable ETag-only supply chain, vulnerable ZIP dependency, Widevine installation failure, and locale/voice inconsistency do not justify keeping it in the current implementation. Do not install or select ShardX unless the user explicitly reopens that decision.

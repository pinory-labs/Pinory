# Canvas Fingerprint Audit

## Why Canvas Is the First-Priority Vector

Controlled testing on Windows with fingerprint-chromium 148 isolated Pixelscan's explicit `Masking detected` result to Canvas spoofing. Disabling only Canvas spoofing removed that explicit result; disabling Font, Audio, ClientRects, or GPU spoofing individually did not.

For a single long-lived account, the current compatibility choice is usually:

```json
{
  "mode": "fingerprint",
  "disableSpoofing": ["canvas"]
}
```

This exposes the stable host Canvas instead of returning a modified value. It reduces the known masking risk but makes accounts on the same host easier to correlate. It does not address IP, TLS, HTTP/2 or HTTP/3, WebGL, behavior, account history, or server-side risk scoring.

## Local Consistency Probe

Use `canvas_consistency_probe` before involving a target site. It creates disposable fingerprint identities for the same seed, compares real Canvas with spoofing enabled, and removes both temporary account records and Profiles afterward. It checks:

- Three identical draws in one document.
- Two page loads per browser start.
- One to three browser restarts with the same temporary Profile.
- `getImageData`, `toDataURL`, `toBlob`, and pixel reconstruction.
- Main document, same-origin iframe, main-thread OffscreenCanvas, and Worker OffscreenCanvas.
- Text metrics alongside rendered pixels.

An inconsistency is evidence that the spoofing mechanism exposes a contradiction. Fully stable results do not prove safety: a detector may recognize output distributions, native implementation details, different drawing operations, known engine signatures, or server-side correlations that the local probe does not cover.

## Observed v148 Results

The local probe reproduced the following behavior on Windows with fingerprint-chromium 148:

- Real Canvas was stable within a document, across reloads, and across browser restarts. PNG APIs, iframe, OffscreenCanvas, Worker, pixel reconstruction, and text metrics agreed.
- Spoofed Canvas was deterministic across reloads and restarts, so nondeterministic noise was not the failure.
- For ordinary text whose real `measureText().width` was `191.135742`, spoofed main-document values were approximately zero, including `-0.000052` for seed `424242`. Worker text metrics remained at the real value.
- `toDataURL()` changed while `toBlob()` remained byte-identical to real Canvas output, exposing selective API modification.
- Main-thread and Worker OffscreenCanvas outputs disagreed under spoofing.
- Seeds `1`, `424242`, `20260721`, and `987654321` all reproduced implausible near-zero main-thread text metrics, PNG API disagreement, Worker disagreement, and selective `toDataURL()` modification.

This evidence points to the v148 Canvas spoofing mechanism rather than one bad seed. It provides a concrete explanation for the controlled Pixelscan `Masking detected` result. Keep `disableSpoofing=["canvas"]` for the current single-account identity unless a later browser build is re-audited and resolves these contradictions.

A follow-up public Pixelscan run used a disposable Profile with Canvas spoofing enabled and the fixed default seed. Pixelscan completed the scan and reported `Your Browser Fingerprint is Inconsistent` with an explicit `Masking detected` Canvas result. The same run reported `No proxy detected` and `No automated behavior detected`, isolating the visible failure to fingerprint masking rather than those two checks. After the original screenshot was accidentally deleted, an explicitly approved disposable-profile rerun on 2026-07-22 reproduced the same result; the replacement is stored as `artifacts/pixelscan-canvas-spoof-result.png` in plugin data. A Canvas-disabled comparison remained at `scanning...` while showing `No proxy detected` and `No automated behavior detected`; it is not evidence that Pixelscan accepted the Canvas fingerprint. All disposable accounts, Profiles, and browser processes were removed afterward.

## Safe Audit Order

1. Analyze the site's logged-out public pages and public CDN bundles.
2. Download JavaScript, Worker, Service Worker, iframe, and WebAssembly resources and analyze them offline.
3. After the user's normal browser session is closed, inspect already-cached script resources read-only when public bundles are insufficient.
4. Use a disposable test account for runtime API hooks, debugger breakpoints, request replay, or backend comparison.
5. Do not inject hooks, switch backends, alter the fingerprint, or replay requests in a real authenticated account Profile.

## Static Indicators

Search source code and parsed JavaScript ASTs for direct, aliased, and computed access to:

```text
HTMLCanvasElement
OffscreenCanvas
CanvasRenderingContext2D
getContext("2d")
toDataURL
toBlob
getImageData
putImageData
measureText
isPointInPath
isPointInStroke
fillText
strokeText
convertToBlob
transferToImageBitmap
WebGLRenderingContext.readPixels
WebGL2RenderingContext.readPixels
```

Also inspect:

- Worker and Service Worker scripts.
- Same-origin and third-party iframes.
- WebAssembly imports and exports that exchange image buffers or hashes.
- Dynamic property construction, string decoding, and runtime-generated functions.
- Crypto or hash calls immediately after Canvas reads.
- Network payload fields receiving Canvas output, hashes, dimensions, text metrics, or consistency flags.

A simple string search is not sufficient because scripts may use aliases, computed properties, encrypted strings, bundles, or WebAssembly. Prefer an AST parser and data-flow inspection when practical.

## Evidence Levels

- **Confirmed read**: code or a disposable-account runtime trace shows Canvas output or pixel/text metrics being read.
- **Confirmed upload**: a request payload includes the Canvas value, derived hash, or consistency result.
- **Suspected**: the bundle contains Canvas and hashing logic, but execution or upload is not established.
- **Not observed**: no evidence was found in the inspected assets. This does not prove the site never reads Canvas; authenticated, remotely configured, Worker, iframe, or server-selected code may be missing.

## Interpretation

If the site reads Canvas but does not test for modification, a stable real Canvas is normally less suspicious for a single account than noisy or seed-modified output. If the site explicitly checks determinism, native function behavior, pixel consistency, or cross-context differences, active Canvas spoofing is higher risk.

Canvas analysis substantially reduces uncertainty around the one fingerprint-chromium vector that failed controlled testing. It is not a general bypass and must not be used to claim that the account or browser is undetectable.

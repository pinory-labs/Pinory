# Hash a file in a dedicated WebAssembly worker

**English** · [简体中文](README.zh-CN.md)

This sample computes a real SHA-256 digest for text or a file using the bundled MIT `hash-wasm` 4.12.0 implementation. The package includes its Wasm in the UMD distribution. It uses a single-threaded, self-contained classic Blob worker with no network, browser storage or `SharedArrayBuffer` dependency.

Run `npm ci` and `npm run build` in the sample directory. From a Pinory checkout with development dependencies installed, run `node scripts/package-app.mjs /path/to/wasm-worker-app /path/to/worker-package`. [Preview and install](../../extension-contract.md#build-install-and-verify) the output directory. The UI connects only to the public App Bridge. Try a known input and compare its digest. Closing the view terminates the worker and revokes the Blob URL. Files are transferred to the worker; the example still needs memory proportional to the input size and does not implement streaming file hashing.

The vendor license is in the sample. Upstream archive: `https://registry.npmjs.org/hash-wasm/-/hash-wasm-4.12.0.tgz`. SHA-512: `+/2B2rYLb48I/evdOIhP+K/DD2ca2fgBjp6O+GBEnCDk2e4rpeXIK8GvIyRPjTezgmWn9gmKwkQjjx6BtqDHVQ==`. The sample's own source is MIT.

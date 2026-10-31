import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";

test("bundled App file watching runs independently and still delivers changes", { timeout: 10000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-app-watch-")), directory = join(root, "files"), bundle = join(root, "app.mjs");
  mkdirSync(directory);
  let stop, interval, timer;
  try {
    await build({ entryPoints: [new URL("../../resources/extension-runtime/app-file-watcher.mjs", import.meta.url).pathname.replace(/^\/([a-z]:)/i, "$1")],
      outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
    const { watchAppFiles } = await import(pathToFileURL(bundle).href);
    const changed = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Bundled watcher did not report file changes")), 6000);
      stop = watchAppFiles([directory], resolve);
    });
    let revision = 0;
    interval = setInterval(() => writeFileSync(join(directory, "state.txt"), String(++revision)), 100);
    await changed;
    assert.ok(revision > 0);
  } finally {
    clearInterval(interval); clearTimeout(timer); stop?.();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

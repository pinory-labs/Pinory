import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { watchAppFiles } from "../../resources/extension-runtime/app-file-watcher.mjs";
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

test("App watchers skip managed trees but follow new business directories and explicit data roots", { timeout: 10000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-app-watch-filter-"));
  const ignored = [".pi", "node_modules", "dependencies", ".pinory-installed", "runtime-home"];
  for (const name of ignored) mkdirSync(join(root, name, "nested"), { recursive: true });
  let events = 0;
  const stop = watchAppFiles([root], () => { events++; });
  const waitForChange = async file => {
    const before = events, deadline = Date.now() + 4000;
    while (events === before && Date.now() < deadline) { writeFileSync(file, String(Date.now())); await delay(100); }
    assert.ok(events > before, `No watch event for ${file}`);
  };
  let stopExplicit;
  try {
    await waitForChange(join(root, "ready.txt"));
    await delay(250);
    const before = events;
    for (let count = 0; count < 4; count++) {
      for (const name of ignored) writeFileSync(join(root, name, "nested", "cache.txt"), String(count));
      await delay(100);
    }
    assert.equal(events, before, "dependency and runtime-cache writes do not invalidate business state");
    const business = join(root, "business", "nested");
    mkdirSync(business, { recursive: true });
    await delay(250);
    await waitForChange(join(business, "state.json"));
    let explicitEvents = 0;
    const explicitRoot = join(root, ".pi");
    stopExplicit = watchAppFiles([explicitRoot], () => { explicitEvents++; });
    const deadline = Date.now() + 4000;
    while (!explicitEvents && Date.now() < deadline) { writeFileSync(join(explicitRoot, "state.json"), String(Date.now())); await delay(100); }
    assert.ok(explicitEvents, "an explicitly selected data root is watched even if its name is normally ignored");
  } finally {
    stopExplicit?.(); stop();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

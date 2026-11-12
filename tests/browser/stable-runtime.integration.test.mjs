import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { stopRuntime } from "./stop-runtime.mjs";

test("official Stable browser downloads, registers, starts through CDP and reuses without a second archive", {
  skip: process.env.PINORY_TEST_INSTALL_STABLE_BROWSER !== "1" ? "Set PINORY_TEST_INSTALL_STABLE_BROWSER=1 for the real network/runtime test" : false,
  timeout: 600000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-official-browser-"));
  const values = { PINORY_PROJECT_DIR: join(root, "project"), PINORY_AGENT_DIR: join(root, "agent"),
    PINORY_RUNTIME_DIR: join(root, "runtime"), PINORY_RUNTIME_INSTALL_ALLOWED: "1" };
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  let manager;
  const server = createServer((_request, response) => { response.setHeader("content-type", "text/html; charset=utf-8");
    response.end('<!doctype html><title>Stable runtime verification</title><input id="value"><button id="save" onclick="document.body.dataset.value=document.querySelector(\'#value\').value">Save</button>'); });
  try {
    const { paths, withBrowserContext } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
    await withBrowserContext({ projectDir: values.PINORY_PROJECT_DIR, agentDir: values.PINORY_AGENT_DIR }, async () => {
      const { installManagedChromium, inspectManagedChromium } = await import("../../resources/apps/pinory-browser/lib/managed-chromium.mjs");
      const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
      const { evaluate } = await import("../../resources/apps/pinory-browser/lib/cdp.mjs");
      const { probeIdentity } = await import("../../resources/apps/pinory-browser/lib/identity.mjs");
      const installed = await installManagedChromium({ confirm: true });
      assert.equal(installed.reused, false); assert.equal(existsSync(installed.path), true);
      assert.equal(inspectManagedChromium().version, installed.version);
      console.log(`Verified official browser download: ${installed.version} (${process.platform}-${process.arch})`);
      await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
      manager = new BrowserManager();
      await manager.launch({ session: "stable-verification", mode: "chrome", headed: false, url: `http://127.0.0.1:${server.address().port}` });
      const runtime = await manager.ensurePage("stable-verification");
      assert.equal(await evaluate(runtime.connection, "document.title"), "Stable runtime verification");
      assert.equal(await evaluate(runtime.connection, "document.querySelector('#value').value='cdp-ok'; document.querySelector('#save').click(); document.body.dataset.value"), "cdp-ok");
      const identity = await probeIdentity(manager, "stable-verification");
      assert.equal(identity.browser.canvas.hash.length, 8);
      assert.equal(identity.browser.canvas.probe, "pinory-canvas-v1");
      assert.ok(identity.browser.userAgent.includes(installed.version.split(".")[0] + "."));
      const requests = [];
      const reused = await installManagedChromium({ confirm: true, fetchImpl: (...args) => { requests.push(args[0]); return fetch(...args); } });
      assert.equal(reused.reused, true); assert.equal(reused.path, installed.path); assert.equal(requests.length, 1);
      assert.equal(await evaluate(runtime.connection, "document.body.dataset.value"), "cdp-ok", "an update check must not disturb a running task");
      assert.deepEqual(readdirSync(paths.runtimeDownloadsDir), []);
      console.log("Verified CDP page operations, rendering probe, metadata-only reuse and undisturbed running task");
      await stopRuntime(manager, "stable-verification"); manager = undefined;
    });
  } finally {
    if (manager) for (const session of [...manager.sessions.keys()]) await stopRuntime(manager, session);
    if (server.listening) await new Promise(resolve => server.close(resolve));
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    const absolute = join(tmpdir(), root.split(/[\\/]/).at(-1));
    assert.equal(absolute, root, "only remove the disposable test directory");
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";

const source = process.env.PINORY_BROWSER_TEST_SOURCE;
const { BrowserManager } = await import(pathToFileURL(join(source, "lib/browser-manager.mjs")).href);
const { saveAccount } = await import(pathToFileURL(join(source, "lib/storage.mjs")).href);
const { startDisplay, stopDisplay, openDisplayStream, displayMetadata } = await import(pathToFileURL(join(source, "lib/display-runtime.mjs")).href);

if (process.platform === "linux") {
  const session = "display-cleanup-fixture";
  let closed = false;
  try {
    const desktop = await startDisplay(session, { width: 800, height: 600 });
    await openDisplayStream({ id: "display-cleanup", session, viewer: "fixture" }, message => { if (message.closed) closed = true; });
    desktop.child.kill("SIGTERM");
    const deadline = Date.now() + 10000;
    while (!closed && Date.now() < deadline) await pause(50);
    assert.equal(closed, true, "unexpected desktop exit must close its display streams");
    assert.equal(existsSync(desktop.directory), false, "desktop exit must reclaim its temporary auth/socket directory");
    assert.equal(displayMetadata(session).backend, "cdp");
    await startDisplay(session, { width: 800, height: 600 });
    await openDisplayStream({ id: "display-cleanup", session, viewer: "fixture" }, () => {});
    await stopDisplay(session);
    console.log(JSON.stringify({ desktopCrashCleanup: true, streamIdReused: true }));
  } finally { await stopDisplay(session); }
}
const manager = new BrowserManager();
// Accelerate only this isolated fixture's clock; production remains five minutes.
manager.activityTracker().idleMs = 1200;
saveAccount({ accountId: "idle-fixture", mode: "fingerprint", gpuMode: "real", disableSpoofing: ["canvas"] });
const options = { session: "idle-fixture", accountId: "idle-fixture", headed: false, url: "about:blank" };
try {
  let first;
  await manager.withActivity(async () => {
    first = await manager.launch(options);
    const runtime = manager.get(options.session);
    const saved = await runtime.connection.send("Network.setCookie", {
      name: "pinory_idle_fixture", value: "persistent-login-test", url: "https://pinory-idle.test/",
      expires: Math.floor(Date.now() / 1000) + 3600
    });
    assert.equal(saved.success, true);
    await pause(1700);
    assert.ok(!runtime.stopping, "an executing operation is not idle");
    assert.ok(manager.sessions.has(options.session));
  });
  const runtime = manager.sessions.get(options.session), browser = runtime.browser;
  const deadline = Date.now() + 18000;
  let passiveReads = 0;
  while (manager.sessions.size && Date.now() < deadline) {
    if (!runtime.stopping) await manager.withActivity(async () => {
      manager.get(options.session); passiveReads++;
    }, { touch: false });
    await pause(150);
  }
  assert.ok(passiveReads >= 3);
  assert.equal(manager.sessions.size, 0, JSON.stringify(runtime.cleanupBlocker));
  assert.equal(browser.healthTimer, null);
  assert.equal(manager.activity.states.get(browser).timer, null);
  assert.equal(existsSync(runtime.profileDir), true, "idle close must preserve the Profile");
  await manager.withActivity(async () => {
    const second = await manager.launch(options);
    assert.equal(second.reused, undefined);
    const cookies = await manager.get(options.session).connection.send("Network.getAllCookies");
    assert.ok(cookies.cookies.some(cookie => cookie.name === "pinory_idle_fixture" && cookie.value === "persistent-login-test"), "persistent login cookies survive process exit");
  });
  console.log(JSON.stringify({ platform: process.platform, idleClose: true, activeOperationProtected: true,
    passiveReads, cookiePreserved: true, relaunched: true, timersReleased: true }));
} finally {
  const result = await manager.shutdown();
  assert.equal(result.failures, 0);
}

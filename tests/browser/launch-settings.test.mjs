import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "pinory-launch-settings-"));
process.env.PINORY_PROJECT_DIR = root;
process.env.PINORY_AGENT_DIR = join(root, "agent");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const { browserLaunchSettings, launchSettingsDifferences } = await import("../../resources/apps/pinory-browser/lib/launch-settings.mjs");
const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
test.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const account = { id: "default", profileName: "default", accountScope: "project", mode: "fingerprint", fingerprintSeed: 127041,
  gpuMode: "real", disableSpoofing: ["canvas"], allowedDomains: ["b.test", "a.test"], viewport: { width: 1368, height: 872 } };
const settings = (identity = account, options = {}, running) => browserLaunchSettings(identity, options, running, () => false);

test("launch identity ignores record timestamps, probe references and per-session interaction defaults", () => {
  assert.deepEqual(settings(), settings({ ...account, createdAt: "new", updatedAt: "new", fingerprintReference: { capturedAt: "new" }, interactionMode: "direct" }));
  assert.deepEqual(settings(), settings({ ...account, gpuMode: "seed", disableSpoofing: ["gpu", "canvas"], allowedDomains: ["a.test", "b.test", "a.test"] }));
  assert.deepEqual(launchSettingsDifferences(settings(), settings({ ...account, fingerprintSeed: 99 })), [{ field: "fingerprintSeed" }]);
  for (const change of [{ profileName: "another" }, { locale: "zh-CN" }, { timezone: "Asia/Shanghai" }, { allowedDomains: [] }, { browserPath: "other" }, { proxyServer: "http://proxy.test" }]) {
    assert.notDeepEqual(settings(), settings({ ...account, ...change }));
  }
});

test("omitted window options inherit the running process while explicit requirements stay strict", () => {
  const running = settings(account, { headed: true, viewport: { width: 1368, height: 872 } });
  assert.deepEqual(settings({ ...account, viewport: { width: 1920, height: 1080 } }, {}, running), running);
  assert.deepEqual(launchSettingsDifferences(running, settings(account, { headed: false, viewport: { width: 1920, height: 1080 } }, running)), [
    { field: "headed", running: true, requested: false },
    { field: "viewport", running: { width: 1368, height: 872 }, requested: { width: 1920, height: 1080 } }
  ]);
});

function fixture(t) {
  const manager = new BrowserManager();
  t.mock.method(manager, "activityTracker", () => ({ observe() {} }));
  let launches = 0, joins = 0;
  t.mock.method(manager, "launchOwned", async options => {
    launches++;
    const runtime = { session: options.session, interactionMode: options.interactionMode ?? options.resolvedAccount?.interactionMode ?? "humanized" };
    runtime.browser = { owner: runtime, members: new Set([runtime]) };
    manager.sessions.set(runtime.session, runtime);
    // Retain the real asynchronous startup gap in which the session exists
    // but the physical browser has not published its signature yet.
    await new Promise(resolve => setImmediate(resolve));
  });
  t.mock.method(manager, "joinBrowser", async (browser, options) => { joins++; return { session: options.session, viewport: browser.owner.viewport }; });
  return { manager, counts: () => ({ launches, joins }) };
}

test("simultaneous starts of one session coalesce and compare settings after startup", async t => {
  const { manager, counts } = fixture(t);
  const options = { session: "coalesced", resolvedAccount: account, headed: true };
  const [first, again] = await Promise.all([manager.launch(options), manager.launch({ ...options, headed: undefined })]);
  assert.equal(first.session, again.session); assert.equal(again.reused, true);
  assert.deepEqual(counts(), { launches: 1, joins: 0 });
  await assert.rejects(manager.launch({ ...options, headed: false }), error => {
    assert.equal(error.code, "BROWSER_SESSION_CONFIGURATION_MISMATCH");
    assert.deepEqual(error.launchSettingsDifferences, [{ field: "headed", running: true, requested: false }]); return true;
  });
});

test("different sessions inherit a starting Profile's options without a duplicate browser", async t => {
  const { manager, counts } = fixture(t);
  const options = { resolvedAccount: account };
  await Promise.all([manager.launch({ ...options, session: "owner", headed: true }), manager.launch({ ...options, session: "member" })]);
  assert.deepEqual(counts(), { launches: 1, joins: 1 });
  await assert.rejects(manager.launch({ ...options, session: "conflict", headed: false }), error => {
    assert.equal(error.code, "BROWSER_PROFILE_CONFIGURATION_MISMATCH");
    assert.deepEqual(error.launchSettingsDifferences, [{ field: "headed", running: true, requested: false }]); return true;
  });
  assert.deepEqual(counts(), { launches: 1, joins: 1 });
});

test("a saved interaction default does not mutate an existing session and explicit changes are diagnosed", async t => {
  const { manager } = fixture(t);
  await manager.launch({ session: "interaction", resolvedAccount: account, interactionMode: "direct" });
  assert.equal((await manager.launch({ session: "interaction", resolvedAccount: { ...account, interactionMode: "humanized" } })).reused, true);
  await assert.rejects(manager.launch({ session: "interaction", resolvedAccount: account, interactionMode: "humanized" }), error => {
    assert.equal(error.code, "BROWSER_SESSION_CONFIGURATION_MISMATCH");
    assert.deepEqual(error.launchSettingsDifferences, [{ field: "interactionMode", running: "direct", requested: "humanized" }]); return true;
  });
});

test("a new session cannot hide a fingerprint or Profile change", async t => {
  const { manager, counts } = fixture(t);
  await manager.launch({ session: "identity", resolvedAccount: account });
  await assert.rejects(manager.launch({ session: "different-seed", resolvedAccount: { ...account, fingerprintSeed: 99 } }), error => {
    assert.equal(error.code, "BROWSER_PROFILE_CONFIGURATION_MISMATCH");
    assert.deepEqual(error.launchSettingsDifferences, [{ field: "fingerprintSeed" }]); return true;
  });
  await assert.rejects(manager.launch({ session: "identity", resolvedAccount: { ...account, profileName: "another" } }), error => {
    assert.equal(error.code, "BROWSER_SESSION_CONFIGURATION_MISMATCH");
    assert.deepEqual(error.launchSettingsDifferences, [{ field: "profileName" }]); return true;
  });
  assert.deepEqual(counts(), { launches: 1, joins: 0 });
});

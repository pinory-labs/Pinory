import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("the panel closes the requested Chromium tab and keeps the displayed neighbors", {
  skip: !process.env.PINORY_TEST_BROWSER_PATH, timeout: 90000
}, async () => {
  const root = await mkdtemp(join(tmpdir(), "pinory-panel-tabs-"));
  const projectDir = join(root, "project");
  process.env.PINORY_PROJECT_DIR = projectDir;
  process.env.PINORY_AGENT_DIR = join(root, "agent");
  process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
  const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
  const { saveAccount } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
  const { handleBrowserPanelRequest, setBrowserPanelManager } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
  const manager = new BrowserManager();
  setBrowserPanelManager(manager);
  const call = (action, payload = {}) => handleBrowserPanelRequest({ projectDir, sessionId: "tab-viewer", action, payload });
  try {
    saveAccount({ accountId: "tabs", mode: "chrome", browserPath: process.env.PINORY_TEST_BROWSER_PATH });
    await manager.launch({ session: "tabs", accountId: "tabs", headed: false, url: "about:blank" });
    const first = (await call("bootstrap")).view.targetId;
    await assert.rejects(call("close_tab", { targetId: first }));
    await call("take_control", { waitForIdle: true });
    const second = (await call("new_tab")).view.targetId;
    const third = (await call("new_tab")).view.targetId;
    const fourth = (await call("new_tab")).view.targetId;
    const selected = await call("switch_tab", { targetId: second });
    assert.deepEqual(selected.tabs.map(t => t.id), [first, second, third, fourth]);
    const background = await call("close_tab", { targetId: fourth });
    assert.equal(background.view.targetId, second);
    assert.deepEqual(background.tabs.map(t => t.id), [first, second, third]);
    const right = await call("close_tab", { targetId: second });
    assert.equal(right.view.targetId, third);
    const left = await call("close_tab", { targetId: third });
    assert.equal(left.view.targetId, first);
    assert.deepEqual(left.tabs.map(t => [t.id, t.active]), [[first, true]]);
    await assert.rejects(call("close_tab", { targetId: first }), /only tab/);
  } finally {
    await call("close_panel").catch(() => {});
    await manager.shutdown();
    setBrowserPanelManager(undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

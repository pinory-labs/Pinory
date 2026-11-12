import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprintCanvasIssue } from "../../resources/apps/pinory-browser/lib/runtime-diagnostics.mjs";
import { formatToolError, getToolErrorReport } from "../../resources/apps/pinory-browser/lib/error-report.mjs";

test("Canvas issue diagnostics match the affected version and respect the selected policy", () => {
  const input = { mode: "fingerprint", version: "150.0.7871.186", disableSpoofing: [] };
  assert.ok(fingerprintCanvasIssue(input));
  assert.equal(fingerprintCanvasIssue({ ...input, disableSpoofing: undefined }), undefined);
  assert.equal(fingerprintCanvasIssue({ ...input, disableSpoofing: ["canvas"] }), undefined);
  assert.equal(fingerprintCanvasIssue({ ...input, version: "151.0.0.0" }), undefined);
  assert.equal(fingerprintCanvasIssue({ ...input, mode: "chrome" }), undefined);
});

test("runtime errors explain retained sessions without exposing arbitrary diagnostic fields", () => {
  const report = getToolErrorReport(Object.assign(new Error("renderer crashed"), {
    code: "BROWSER_PAGE_CRASHED", sessionRetained: true,
    browserRuntime: { platform: "win32", version: "150.0.7871.186", mode: "fingerprint", processAlive: true,
      secret: "private", knownIssue: { id: "fingerprint-150-canvas-readback", message: "private", url: "private" } }
  }));
  assert.match(formatToolError(report), /浏览器主进程仍在运行/);
  assert.match(formatToolError(report), /会话已保留/);
  assert.match(report.suggestion, /无需重新 browser_launch/);
  assert.equal(JSON.stringify(report).includes("private"), false);
});

test("a refused CDP endpoint clears the panel and passive refreshes avoid repeating failed page discovery", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-cdp-disconnected-"));
  process.env.PINORY_PROJECT_DIR = join(root, "project");
  process.env.PINORY_AGENT_DIR = join(root, "agent");
  process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
  const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
  const { setBrowserPanelManager, handleBrowserPanelRequest } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
  const manager = new BrowserManager();
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const cdpUrl = `http://127.0.0.1:${listener.address().port}`;
  await new Promise(resolve => listener.close(resolve));
  const runtime = { session: "gone", pid: process.pid, cdpUrl, browser: {}, ownedTargets: new Set(["page"]) };
  manager.sessions.set(runtime.session, runtime);
  setBrowserPanelManager(manager);
  const request = action => handleBrowserPanelRequest({ projectDir: process.env.PINORY_PROJECT_DIR, agentDir: process.env.PINORY_AGENT_DIR, sessionId: "viewer", action });
  let discoveries = 0;
  const pageTargets = manager.pageTargets.bind(manager);
  manager.pageTargets = current => { discoveries++; return pageTargets(current); };
  try {
    const panel = await request("bootstrap");
    assert.equal(panel.runtime.pageStatus, "disconnected");
    assert.equal(panel.view, null);
    assert.match(panel.message, /连接已断开/);
    for (let index = 0; index < 3; index++) assert.equal((await request("refresh")).view, null);
    assert.equal(discoveries, 1, "passive polling reuses the failure state until the existing monitor confirms recovery");
    manager.pageTargets = pageTargets;
    await assert.rejects(manager.tabs(runtime.session), error => error.code === "CDP_HTTP_REQUEST_FAILED" && error.browserRuntime.processAlive === true);
  } finally {
    await request("close_panel");
    manager.sessions.clear();
    setBrowserPanelManager(undefined);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("panel polling does not discover a browser until its launch has completed", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-cdp-starting-"));
  const { withBrowserContext } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
  await withBrowserContext({ projectDir: join(root, "project"), agentDir: join(root, "agent") }, async () => {
    const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
    const { setBrowserPanelManager, handleBrowserPanelRequest } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
    const manager = new BrowserManager();
    manager.sessions.set("pending", { session: "pending", starting: true });
    manager.launchingSessions.set("pending", { promise: Promise.resolve() });
    let probes = 0;
    manager.pageTargets = async () => { probes++; throw new Error("not ready"); };
    setBrowserPanelManager(manager);
    const request = action => handleBrowserPanelRequest({ projectDir: join(root, "project"), agentDir: join(root, "agent"), sessionId: "viewer", action });
    try {
      for (const action of ["bootstrap", "refresh", "refresh"]) {
        const panel = await request(action);
        assert.equal(panel.starting, true);
        assert.equal(panel.session, null);
        assert.equal(panel.runtime, null);
        assert.equal(panel.display, null);
        assert.equal(panel.view, null);
      }
      assert.equal(probes, 0);
      assert.deepEqual(manager.environment().activeSessions, []);
      manager.sessions.clear(); manager.launchingSessions.clear();
      assert.equal((await request("refresh")).starting, false);
    } finally {
      await request("close_panel"); setBrowserPanelManager(undefined);
    }
  });
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

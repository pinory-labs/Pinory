import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

for (const executionMode of ["host-unrestricted", "project-isolated"]) {
  test(`fingerprint browser survives panel and tool calls (${executionMode})`, {
    skip: process.env.PINORY_BROWSER_E2E !== "1" || executionMode === "project-isolated" && !process.env.PINORY_TEST_SUPERVISOR_IMAGE,
    timeout: 120000
  }, async () => {
    const project = mkdtempSync(join(tmpdir(), "pinory-browser-panel-lifecycle-"));
    const previousImage = process.env.PINORY_CONTAINER_IMAGE;
    if (process.env.PINORY_TEST_SUPERVISOR_IMAGE) process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
    const { browserCall, browserPanelCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
    const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
    const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
    const call = async (name, args = {}) => {
      const result = await browserCall(project, name, args);
      assert.equal(result.isError, false, JSON.stringify(result.structuredContent));
      return result.structuredContent;
    };
    const viewer = "lifecycle-viewer";
    try {
      writeProjectRuntimeSettings(project, { executionMode, approvalMode: "trusted" });
      await call("account_save", { accountId: "default", mode: "fingerprint", fingerprintSeed: Number(process.env.PINORY_TEST_PANEL_SEED ?? 4294967295),
        locale: "en-US", gpuMode: "real", disableSpoofing: ["canvas"], viewport: { width: 1920, height: 1080 }, confirm: true });
      const url = process.env.PINORY_TEST_PANEL_URL ?? "about:blank";
      const args = { session: "fixture", accountId: "default", headed: true, url, confirm: true };
      const launched = await call("browser_launch", args);
      for (let index = 0; index < 3; index++) {
        const [panel, environment] = await Promise.all([
          browserPanelCall(project, viewer, index ? "refresh" : "bootstrap"), call("browser_environment")
        ]);
        assert.ok(panel.view, JSON.stringify(panel));
        assert.equal(environment.activeSessions.length, 1);
        assert.equal(environment.activeSessions[0].pid, launched.pid);
        const reused = await call("browser_launch", args);
        assert.equal(reused.reused, true);
        assert.equal(reused.pid, launched.pid);
        const tabs = await call("browser_tabs", { session: "fixture" });
        assert.ok(JSON.stringify(tabs).includes(launched.target.id));
      }
      await call("browser_stop", { session: "fixture", confirm: true });
    } finally {
      await browserPanelCall(project, viewer, "close_panel").catch(() => {});
      await stopBrowserServices(project);
      if (executionMode === "project-isolated") await projectContainers.removeProject(project);
      await (await import("../../app/core/security/audit.ts")).flushSecurityAuditLogs();
      rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE;
      else process.env.PINORY_CONTAINER_IMAGE = previousImage;
    }
  });
}

test("the Core Browser App keeps Canvas readback stable without changing GPU or seed", {
  skip: process.env.PINORY_BROWSER_E2E !== "1" || process.platform !== "win32", timeout: 90000
}, async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-browser-canvas-stability-"));
  const { browserCall, browserPanelCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const args = { session: "canvas-fixture", accountId: "default", headed: true, confirm: true };
  const page = "<!doctype html><script>const c=document.createElement('canvas');c.width=220;c.height=30;const x=c.getContext('2d');x.fillStyle='#f60';x.fillRect(0,0,100,20);x.fillStyle='#069';x.fillText('probe-1',2,2);x.getImageData(0,0,220,30);c.toDataURL();document.title='Canvas readback passed';</script>";
  const server = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(page); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const call = (name, params = {}) => browserCall(project, name, params);
  try {
    writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    await call("account_save", { accountId: "default", mode: "fingerprint", fingerprintSeed: 2048069166, gpuMode: "real", confirm: true });
    const result = await call("browser_launch", { ...args, url: `http://127.0.0.1:${server.address().port}` });
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(result.structuredContent.target.title, "Canvas readback passed");
    const identity = await call("browser_identity_probe", { session: args.session });
    assert.deepEqual(identity.structuredContent.renderingPolicy, { gpu: "real", canvas: "real" });
    const pid = result.structuredContent.pid;
    const reused = await call("browser_launch", { ...args, url: "about:blank" });
    assert.equal(reused.structuredContent.reused, true);
    assert.equal(reused.structuredContent.pid, pid);
    assert.equal(reused.structuredContent.target.title, "Canvas readback passed", "repeated launch cannot silently replay navigation");
    const second = await call("browser_launch", { ...args, session: "second", url: "about:blank" });
    assert.equal(second.isError, false, JSON.stringify(second));
    assert.equal(second.structuredContent.pid, pid);
    const account = await call("account_list");
    assert.equal(account.structuredContent.items[0].disableSpoofing.includes("canvas"), true);
    assert.equal(account.structuredContent.items[0].fingerprintSeed, 2048069166);
    assert.equal(account.structuredContent.items[0].gpuMode, "real");
  } finally {
    await browserPanelCall(project, "crash-viewer", "close_panel").catch(() => {});
    await stopBrowserServices(project);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await (await import("../../app/core/security/audit.ts")).flushSecurityAuditLogs();
    rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a real renderer crash during startup retains the session and physical Profile ownership", {
  skip: process.env.PINORY_BROWSER_E2E !== "1" || process.platform !== "win32", timeout: 90000
}, async () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-browser-retained-crash-"));
  const { withBrowserContext } = await import("../../resources/apps/pinory-browser/lib/paths.mjs");
  const { BrowserManager } = await import("../../resources/apps/pinory-browser/lib/browser-manager.mjs");
  const { saveAccount } = await import("../../resources/apps/pinory-browser/lib/storage.mjs");
  const { setBrowserPanelManager, handleBrowserPanelRequest } = await import("../../resources/apps/pinory-browser/lib/browser-panel.mjs");
  await withBrowserContext({ projectDir: project, agentDir: join(project, ".pi") }, async () => {
    saveAccount({ accountId: "default", mode: "fingerprint", fingerprintSeed: 2048069166 });
    const manager = new BrowserManager();
    setBrowserPanelManager(manager);
    const panel = action => handleBrowserPanelRequest({ projectDir: project, sessionId: "crash-viewer", action });
    const ensurePage = manager.ensurePage.bind(manager);
    let injected = false;
    manager.ensurePage = async (...params) => {
      const runtime = await ensurePage(...params);
      if (!injected) {
        injected = true;
        await assert.rejects(runtime.connection.send("Page.crash", {}, 10000), { code: "BROWSER_PAGE_CRASHED" });
      }
      return runtime;
    };
    const args = { session: "retained", accountId: "default", headed: false, url: "about:blank" };
    try {
      await assert.rejects(manager.launch(args), error => error.code === "BROWSER_PAGE_CRASHED" && error.sessionRetained && error.browserRuntime.processAlive);
      const pid = manager.get(args.session).pid;
      assert.equal(manager.environment().activeSessions[0].pageStatus, "crashed");
      const view = await panel("bootstrap");
      assert.equal(view.view.crashed, true);
      assert.equal(view.view.image, undefined);
      const reused = await manager.launch(args);
      assert.equal(reused.pid, pid);
      assert.equal(reused.pageStatus, "crashed");
      await manager.open(args.session, "about:blank");
      assert.equal(manager.environment().activeSessions[0].pageStatus, "connected");
      const joined = await manager.launch({ ...args, session: "joined" });
      assert.equal(joined.pid, pid);
    } finally {
      await panel("close_panel").catch(() => {});
      await manager.shutdown();
      setBrowserPanelManager(undefined);
    }
  });
  rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

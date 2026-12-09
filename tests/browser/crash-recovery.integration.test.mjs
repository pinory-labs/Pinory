import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const root = mkdtempSync(join(tmpdir(), "pinory-browser-crash-"));
process.env.PINORY_PROJECT_DIR = join(root, "project");
process.env.PINORY_AGENT_DIR = join(root, "agent");
process.env.PINORY_RUNTIME_DIR = join(root, "runtime");
const browserLib = process.env.PINORY_TEST_RESOURCE_ROOT
  ? pathToFileURL(join(process.env.PINORY_TEST_RESOURCE_ROOT, "apps", "pinory-browser", "lib") + "/")
  : new URL("../../resources/apps/pinory-browser/lib/", import.meta.url);
const browserModule = (name) => import(new URL(name, browserLib));
const { BrowserManager, discoverSystemChrome } = await browserModule("browser-manager.mjs");
const { saveAccount } = await browserModule("storage.mjs");
const { state } = await browserModule("interactions.mjs");
const { handleBrowserPanelRequest, setBrowserPanelManager } = await browserModule("browser-panel.mjs");
const executable = process.env.PINORY_TEST_BROWSER_PATH ?? discoverSystemChrome();
test.after(async () => {
  if (process.platform === "win32") {
    // A system Chrome crash reporter can outlive this test's browser and keep
    // the dump file and inherited stderr open. Match only our temporary Profile.
    await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
      $profile = [IO.Path]::GetFullPath((Join-Path $env:PINORY_TEST_CRASH_ROOT 'project/.pi/data/app.pinory-browser/profiles/shared'))
      $pattern = '(?:^|\\s)--user-data-dir=(?:"' + [regex]::Escape($profile) + '"|' + [regex]::Escape($profile) + '(?=\\s|$))'
      Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe'" |
        Where-Object { $_.CommandLine -match '--type=crashpad-handler(?:\\s|$)' -and $_.CommandLine -match $pattern } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop }
    `], { env: { ...process.env, PINORY_TEST_CRASH_ROOT: root }, windowsHide: true, timeout: 30000 });
  }
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test("a crashed page fails immediately, can reconnect and recover without interrupting another Agent", { skip: !executable, timeout: 90000 }, async () => {
  let failedOpenRequests = 0;
  const server = createServer((request, response) => {
    if (request.url === "/failed-open") failedOpenRequests++;
    response.setHeader("content-type", "text/html");
    response.end('<title>Local crash recovery</title><button id="action">Local action</button>');
  });
  await new Promise(resolve => server.listen(0, "0.0.0.0", resolve));
  const firstUrl = "http://127.0.0.1:" + server.address().port + "/first";
  const secondUrl = "http://localhost:" + server.address().port + "/second";
  let manager;
  const panelRequest = (action, payload = {}) => handleBrowserPanelRequest({ projectDir: process.env.PINORY_PROJECT_DIR, sessionId: "crash-test-viewer", action, payload });
  try {
    saveAccount({ accountId: "shared", profileName: "shared", mode: process.env.PINORY_TEST_BROWSER_MODE ?? "chrome", fingerprintSeed: 2048069166, browserPath: executable, interactionMode: "direct" });
    manager = new BrowserManager();
    setBrowserPanelManager(manager);
    await manager.launch({ session: "first", accountId: "shared", headed: false, interactionMode: "direct", url: firstUrl });
    await manager.launch({ session: "second", accountId: "shared", headed: false, interactionMode: "direct", url: secondUrl });
    const first = manager.get("first"), second = manager.get("second");
    const pid = first.pid, targetId = first.target.id;
    assert.equal(first.pid, second.pid);
    await state(manager, "first", 20);
    assert.ok(first.refs.size > 0);
    const started = Date.now();
    await assert.rejects(first.connection.send("Page.crash", {}, 10000), { code: "BROWSER_PAGE_CRASHED" });
    assert.ok(Date.now() - started < 8000, "the crash event terminates the request before its deadline");
    assert.equal(first.refs.size, 0);
    assert.equal(manager.environment().activeSessions.find(item => item.session === "first").pageStatus, "crashed");
    assert.ok(manager.events("first", false).events.some(event => event.type === "page_crashed"));
    await assert.rejects(state(manager, "first", 20), { code: "BROWSER_PAGE_CRASHED" });
    assert.equal((await state(manager, "second", 20)).data.title, "Local crash recovery");

    first.connectionUnsubscribe?.();
    first.connectionUnsubscribe = null;
    first.connection.close();
    first.connection = null;
    await manager.ensurePage("first");
    assert.equal(first.connection.isCrashed(), true, "reconnecting detects a previously crashed renderer");
    await manager.open("first", firstUrl + "-recovered");
    assert.equal(first.pid, pid, "recovery does not restart the shared browser");
    assert.equal(first.target.id, targetId, "explicit navigation recovers the existing tab");
    assert.equal(first.connection.isCrashed(), false);
    assert.equal(manager.environment().activeSessions.find(item => item.session === "first").pageStatus, "connected");
    assert.equal((await state(manager, "first", 20)).data.title, "Local crash recovery");
    assert.equal((await state(manager, "second", 20)).data.title, "Local crash recovery");

    await assert.rejects(first.connection.send("Page.crash", {}, 10000), { code: "BROWSER_PAGE_CRASHED" });
    const opened = await manager.open("first", firstUrl + "-new-tab", true);
    assert.notEqual(opened.targetId, targetId);
    assert.equal(first.pid, pid);
    assert.equal((await state(manager, "second", 20)).data.title, "Local crash recovery");
    const previousConnection = first.connection;
    const previousTarget = first.target.id;
    const configure = manager.configureRuntimeConnection;
    manager.configureRuntimeConnection = async (runtime, connection) => {
      if (runtime === first && runtime.target.id !== previousTarget) throw new Error("simulated connection failure");
      return await configure.call(manager, runtime, connection);
    };
    try {
      await assert.rejects(manager.open("first", `http://127.0.0.1:${server.address().port}/failed-open`, true), /simulated connection failure/);
    } finally { manager.configureRuntimeConnection = configure; }
    await delay(200);
    assert.ok(failedOpenRequests <= 1, "a failed new tab must not replay its URL");
    assert.equal(first.connection, previousConnection, "failure retains the prior connection");
    assert.equal(first.target.id, previousTarget);
    assert.equal((await state(manager, "first", 20)).data.title, "Local crash recovery");
    await manager.ensurePage("first", targetId);

    await assert.rejects(first.connection.send("Page.crash", {}, 10000), { code: "BROWSER_PAGE_CRASHED" });
    first.connectionUnsubscribe?.();
    first.connectionUnsubscribe = null;
    first.connection.close();
    first.connection = null;
    await manager.ensurePage("first");
    await panelRequest("bootstrap");
    const watching = await panelRequest("switch_tab", { targetId });
    assert.equal(watching.runtime.pageStatus, "crashed");
    assert.equal(watching.view.crashed, true);
    assert.equal(watching.view.image, undefined, "a crashed page does not display a stale screenshot");
    // Manual takeover observes the same quiet window as the browser UI.
    await delay(1600);
    assert.equal((await panelRequest("take_control")).lease.heldByCurrentPanel, true);
    const agentConnectionBeforePanel = first.connection;
    const healthyTab = await panelRequest("new_tab", { url: firstUrl + "-other-tab" });
    assert.equal(first.connection, agentConnectionBeforePanel, "panel navigation must not replace or discard the Agent connection");
    await assert.rejects(first.connection.send("Runtime.evaluate", { expression: "document.title" }), { code: "MANUAL_CONTROL_ACTIVE" });
    await assert.rejects(manager.open("first", firstUrl + "-blocked", true), /manual browser control is active/);
    assert.equal(healthyTab.runtime.pageStatus, "connected");
    assert.notEqual(healthyTab.view.crashed, true, "a crashed tab does not mark a healthy tab as crashed");
    assert.ok(healthyTab.view.image);
    const crashedTab = await panelRequest("switch_tab", { targetId });
    assert.equal(crashedTab.view.crashed, true);
    const restored = await panelRequest("history", { action: "reload" });
    assert.notEqual(restored.runtime.pageStatus, "crashed");
    await panelRequest("release_control");
    assert.equal((await state(manager, "first", 20)).data.title, "Local crash recovery");
    assert.equal(first.needsPageInitialization, false);
    assert.equal((await state(manager, "second", 20)).data.title, "Local crash recovery");
  } finally {
    await panelRequest("close_panel").catch(() => {});
    await manager?.shutdown();
    setBrowserPanelManager(undefined);
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

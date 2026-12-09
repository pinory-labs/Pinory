import { flushSecurityAuditLogs } from "../../core/security/audit.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverApps } from "../../core/apps/registry.ts";
import { openAppConnection, closeAppConnection } from "../../core/apps/service.ts";
import { writeProjectRuntimeSettings } from "../../core/project-settings.ts";
import { createExtensionHostApi } from "../../core/extension-host-api.ts";
import { withSecurityContext } from "../../core/security/context.ts";
import { authorizeBrowser, stopBrowserServices } from "./service.ts";
import { listMcpRuntimes } from "../../core/mcp-runtime-registry.ts";
import { collectMcpServerPlans } from "../../core/mcp-plan.ts";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { agentDir } from "../../core/paths.ts";
import { createMcpConnection } from "../../core/mcp-client.ts";
import { disposeExtensionModules } from "../../core/extension-module-host.ts";
import { browserRoot } from "./plan.ts";
import { installBuiltinBrowserService } from "./host-port.ts";
import { createServer } from "node:http";
import { verificationBrowserExecutable } from "../../../tests/verification/context.mjs";

installBuiltinBrowserService();

test("manual browsing exits only its own tabs and releases the last Chromium process", { skip: process.env.PINORY_BROWSER_E2E !== "1", timeout: 150000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-manual-browsing-"));
  const server = createServer((req, res) => { res.setHeader("Content-Type", "text/html"); res.end(`<title>${req.url}</title>`); });
  let opened: ReturnType<typeof openAppConnection> | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
    const app = discoverApps(root).find(value => value.packageId === "pinory-browser")!;
    opened = openAppConnection(root, "fixture", app.key);
    const host = createExtensionHostApi({ cwd: root, extensionKind: "app", extensionId: "pinory-browser" });
    const panel = (action: string, viewer?: string, payload = {}) => withSecurityContext({ projectDir: root, appConnectionId: opened!.instanceId }, () => host.browser.panel(action, viewer, payload));
    const tool = async (name: string, args: Record<string, unknown>) => {
      const result = await host.browser.call(name, args);
      assert.ok(!result.isError, JSON.stringify(result.structuredContent));
      return result.structuredContent as any;
    };
    const viewer = await panel("observe");
    assert.equal(viewer.session, null);
    await tool("account_save", { accountId: "default", mode: "chrome", browserPath: verificationBrowserExecutable(), allowedDomains: ["127.0.0.1"], confirm: true });
    const { pid } = await tool("browser_launch", { session: "manual", url: `${base}/agent`, headed: false, confirm: true });
    const watching = await panel("refresh", viewer.viewerId);
    await assert.rejects(panel("exit_manual", viewer.viewerId, { session: watching.session }), /manual browser/);
    const own = await panel("open_manual", viewer.viewerId, { url: `${base}/mine` });
    assert.equal(own.lease.heldByCurrentPanel, true);
    assert.equal(own.session, viewer.manualSession);
    assert.notEqual(own.session, watching.session);
    assert.equal(own.view.url, `${base}/mine`);
    const remaining = await panel("exit_manual", viewer.viewerId, { session: watching.session });
    assert.equal(remaining.view.url, `${base}/agent`);
    assert.equal(remaining.runtimes.length, 1);
    const solo = await panel("open_manual", viewer.viewerId, { url: `${base}/solo` });
    await tool("browser_stop", { session: "manual", confirm: true });
    assert.ok(Number.isInteger(pid) && pid > 0);
    assert.ok(solo.lease.heldByCurrentPanel);
    process.kill(pid, 0);
    assert.equal((await panel("exit_manual", viewer.viewerId)).session, null);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally {
    if (opened) closeAppConnection(opened.token);
    await stopBrowserServices(root); await flushSecurityAuditLogs();
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("browser App views bind permissions to the App and closing a view invalidates its viewer", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-app-"));
  let opened: ReturnType<typeof openAppConnection> | undefined;
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
    const app = discoverApps(root).find(value => value.packageId === "pinory-browser");
    assert.ok(app?.enabled && app.available);
    opened = openAppConnection(root, "fixture", app.key);
    const host = createExtensionHostApi({ cwd: root, extensionKind: "app", extensionId: "pinory-browser" });
    const call = <T>(fn: () => T) => withSecurityContext({ projectDir: root, appConnectionId: opened!.instanceId }, fn);
    const auth = await authorizeBrowser(root, "display.observe", {}, { extensionId: "pinory-browser", extensionKind: "app" });
    assert.equal(auth.request.principal.chain.at(-1)?.kind, "app");
    assert.equal(auth.request.principal.chain.at(-1)?.id, "pinory-browser");
    const viewer = await call(() => host.browser.panel("observe"));
    assert.ok(viewer.viewerId); assert.deepEqual(viewer.runtimes, []);
    assert.equal(viewer.session, null); assert.equal(viewer.runtime, null);
    assert.equal(viewer.display, null); assert.equal(viewer.view, null);
    assert.equal(viewer.starting, false);
    assert.equal(listMcpRuntimes({ cwd: root }).length, 0, "opening the UI never starts a browser Worker");
    await assert.rejects(host.browser.panel("refresh", viewer.viewerId), /App/);
    const peer = openAppConnection(root, "fixture", app.key);
    try {
      await assert.rejects(withSecurityContext({ projectDir: root, appConnectionId: peer.instanceId }, () => host.browser.panel("refresh", viewer.viewerId)), /连接/);
    } finally { closeAppConnection(peer.token); }
    closeAppConnection(opened.token);
    await assert.rejects(call(() => host.browser.panel("refresh", viewer.viewerId)), /unavailable/i);
  } finally { if (opened) closeAppConnection(opened.token); await stopBrowserServices(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("browser MCP discovery has one App facade and retains workflow timeouts", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-discovery-"));
  try {
    const plans = await collectMcpServerPlans({ cwd: root, agentDir, settingsManager: SettingsManager.create(root, agentDir, { projectTrusted: true }) });
    const browser = plans.filter(p => p.pluginId === "pinory-browser");
    assert.equal(browser.length, 1); assert.equal(browser[0]!.extensionKind, "app");
    assert.equal(browser[0]!.config.entry?.replaceAll("\\", "/").endsWith("runtime/mcp.ts"), true);
    assert.equal(browser[0]!.config.toolTimeouts?.workflow_replay, 3660000);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("ordinary App MCP calls share one project Worker and disconnect preserves it", { timeout: 60000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-facade-"));
  let client: Awaited<ReturnType<typeof createMcpConnection>> | undefined;
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
    const plans = await collectMcpServerPlans({ cwd: root, agentDir, settingsManager: SettingsManager.create(root, agentDir, { projectTrusted: true }) });
    const plan = plans.find(p => p.pluginId === "pinory-browser")!;
    client = await createMcpConnection(plan.config, undefined, { projectDir: root, extensionKind: "app", extensionId: "pinory-browser" });
    await client.connect(); assert.equal((await client.listTools()).length, 59);
    const result = await client.callTool({ name: "account_list" }); assert.equal(Boolean(result.isError), false);
    assert.equal(listMcpRuntimes({ cwd: root }).filter(r => r.pluginId === "pinory-browser" && r.serverName === "browser").length, 1);
    await client.close(); client = undefined;
    assert.equal(listMcpRuntimes({ cwd: root }).filter(r => r.pluginId === "pinory-browser" && r.serverName === "browser").length, 1);
  } finally { await client?.close(); await stopBrowserServices(root); await disposeExtensionModules(browserRoot, root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

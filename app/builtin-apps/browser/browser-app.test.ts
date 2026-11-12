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

installBuiltinBrowserService();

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

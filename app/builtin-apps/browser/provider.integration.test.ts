import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("project browser selection routes the unchanged facade, binds the display and fails closed", { timeout: 120000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-provider-"));
  const project = join(root, "project"), other = join(root, "other");
  const before = process.env.PINORY_HOME;
  process.env.PINORY_HOME = join(root, "home");
  const { controlPlane, closeControlPlane } = await import("../../core/control-plane/index.ts");
  const { browserProviderSettings, changeBrowserProvider, selectedBrowserProvider } = await import("./provider.ts");
  const { browserMcpConnection, stopBrowserServices } = await import("./service.ts");
  const { installBuiltinBrowserService } = await import("./host-port.ts");
  const { collectMcpServerPlans } = await import("../../core/mcp-plan.ts");
  const { createMcpConnection } = await import("../../core/mcp-client.ts");
  const { disposeExtensionModules } = await import("../../core/extension-module-host.ts");
  const { agentDir } = await import("../../core/paths.ts");
  const { SettingsManager } = await import("@earendil-works/pi-coding-agent");
  installBuiltinBrowserService();
  const { browserPanel } = await import("./panel.ts");
  const { openAppConnection, getAppConnection, invalidateAppConnections } = await import("../../core/apps/service.ts");
  const { writeAppSettings } = await import("../../core/apps/registry.ts");
  const { writeProjectRuntimeSettings } = await import("../../core/project-settings.ts");
  const { acquireProjectTask } = await import("../../core/project-execution-gate.ts");
  const { flushSecurityAuditLogs } = await import("../../core/security/audit.ts");
  t.after(async () => {
    invalidateAppConnections(undefined, project);
    await stopBrowserServices(project);
    await disposeExtensionModules(undefined, project);
    await flushSecurityAuditLogs(); closeControlPlane();
    if (before === undefined) delete process.env.PINORY_HOME; else process.env.PINORY_HOME = before;
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  });
  mkdirSync(other);
  const id = "example-browser-provider", pkg = join(project, ".pi", "apps", id);
  cpSync(fileURLToPath(new URL("../../../docs/public/examples/browser-provider", import.meta.url)), pkg, { recursive: true });
  for (const [name, path] of [["fixture", project], ["other", other]] as const) {
    controlPlane().projects.create({ id: name, path, name, summary: "", executionMode: "host-unrestricted" });
    writeProjectRuntimeSettings(path, { executionMode: "host-unrestricted", approvalMode: "off" });
  }
  const key = `${id}:main`;
  const connect = (view: string) => {
    const app = openAppConnection(project, "fixture", view), connection = getAppConnection(app.token);
    return { extensionId: connection.packageId, extensionKind: "app" as const, connectionId: connection.id };
  };
  assert.equal(selectedBrowserProvider(project), undefined);
  const caller = connect(key);
  await assert.rejects(browserPanel(project, caller, "observe"));
  const facade = browserMcpConnection(project);
  const choice = () => browserProviderSettings(project).candidates.find(item => item.id === id)!;
  const lease = await acquireProjectTask(project);
  try { await assert.rejects(changeBrowserProvider(project, choice()), /任务/); } finally { lease.release(); }
  await changeBrowserProvider(project, choice());
  assert.equal(selectedBrowserProvider(other), undefined);
  const result = await facade.callTool({ name: "browser_environment", arguments: {} });
  assert.equal(result.structuredContent?.provider, id);
  const plans = await collectMcpServerPlans({ cwd: project, agentDir, settingsManager: SettingsManager.create(project, agentDir, { projectTrusted: true }) });
  const builtinPlan = plans.find(plan => plan.pluginId === "pinory-browser")!;
  const client = await createMcpConnection(builtinPlan.config, undefined, { projectDir: project, extensionKind: "app", extensionId: "pinory-browser" });
  try {
    await client.connect();
    assert.equal((await client.callTool({ name: "browser_environment", arguments: {} })).structuredContent?.provider, id);
  } finally { await client.close(); }
  const failure = await facade.callTool({ name: "browser_launch", arguments: { session: "trial", confirm: true, accountId: "default" } });
  assert.equal(failure.isError, true);
  assert.match(JSON.stringify(failure.content), /Unsupported browser tool: browser_launch/);
  await assert.rejects(browserPanel(project, caller, "observe"));
  writeAppSettings(project, [{ packageId: id, scope: "project", enabled: false }]);
  await assert.rejects(facade.callTool({ name: "browser_environment", arguments: {} }), /unavailable/);
  writeAppSettings(project, [{ packageId: id, scope: "project", enabled: true }]);
  appendFileSync(join(pkg, "provider.mjs"), "\n");
  await assert.rejects(facade.callTool({ name: "browser_environment", arguments: {} }), /changed/);
  await changeBrowserProvider(project, null);
  const manifest = JSON.parse(readFileSync(join(pkg, "app.json"), "utf8"));
  delete manifest.browserProvider.entry;
  writeFileSync(join(pkg, "app.json"), JSON.stringify(manifest));
  const builtin = connect("pinory-browser:browser");
  const prior = await browserPanel(project, builtin, "observe");
  await changeBrowserProvider(project, choice());
  await assert.rejects(browserPanel(project, builtin, "refresh", prior.viewerId));
  const panel = connect(key), viewer = await browserPanel(project, panel, "observe");
  assert.ok(viewer.viewerId);
  await assert.rejects(browserPanel(other, panel, "refresh", viewer.viewerId));
  await changeBrowserProvider(project, null);
  await assert.rejects(browserPanel(project, panel, "refresh", viewer.viewerId));
  assert.ok((await browserPanel(project, connect("pinory-browser:browser"), "observe")).viewerId);
});

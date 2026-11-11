import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { agentDir } from "../../app/core/paths.ts";
import { collectMcpServerPlans } from "../../app/core/mcp-plan.ts";
import { createMcpConnection, connectMcpConnection } from "../../app/core/mcp-client.ts";
import { disposeExtensionModules } from "../../app/core/extension-module-host.ts";
import { writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { clearSecurityRuntime } from "../../app/core/security/runtime.ts";
import { flushSecurityAuditLogs } from "../../app/core/security/audit.ts";
import { getRunnerCapabilities } from "../../app/core/security/runner.ts";
import { projectContainers } from "../../app/core/security/sandbox/project-containers.ts";

const available = getRunnerCapabilities().some(item => item.backend === "container" && item.available);
const testImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
if (testImage) process.env.PINORY_CONTAINER_IMAGE = testImage;
test("isolated MCP negotiation loads the shared SDK for packages and built-in Apps", {
  skip: available && testImage ? false : "Requires PINORY_TEST_SUPERVISOR_IMAGE and a container runtime", timeout: 120000
}, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pinory-sdk-negotiation-"));
  const pkg = join(root, ".pi/extensions/sdk-fixture");
  mkdirSync(join(pkg, "runtime"), { recursive: true });
  const dependency = { name: "sdk-fixture", version: "1.0.0", type: "module", dependencies: { zod: "4.3.6" } };
  writeFileSync(join(pkg, "package.json"), JSON.stringify(dependency));
  writeFileSync(join(pkg, "package-lock.json"), JSON.stringify({
    name: dependency.name, version: dependency.version, lockfileVersion: 3, requires: true,
    packages: {
      "": dependency,
      "node_modules/zod": { version: "4.3.6", resolved: "https://registry.npmmirror.com/zod/-/zod-4.3.6.tgz",
        integrity: "sha512-rftlrkhHZOcjDwkGlnUtZZkvaPHCsDATp4pGpuOOMDaTdDDXF91wuVDJoWoPsKX/3YPQ5fHuF3STjcYyKr+Qhg==" }
    }
  }));
  writeFileSync(join(pkg, "plugin.json"), JSON.stringify({ id: "sdk-fixture", name: "SDK fixture", version: "1.0.0",
    mcp: { servers: { main: { transport: "streamable-http", entry: "./runtime/mcp.ts", handler: "handleMcp", protocolVersion: "2026-07-28" } } } }));
  writeFileSync(join(pkg, "runtime/mcp.ts"), `
    import {createAppServer,appResult} from '../../../extension-runtime/app-server.ts';
    import {getExtensionDataDirectories} from '../../../extension-runtime/extension-context.ts';
    import {z} from 'zod/v4';
    const server=createAppServer({name:'sdk-fixture',resourceUri:'ui://sdk-fixture/main',htmlPath:'unused.html',
      stateUri:'sdk-fixture://state',readState:()=>({ok:true}),configure(mcp){
        mcp.registerTool('sdk_probe',{description:'Read SDK fixture status',inputSchema:z.object({})},()=>appResult({ok:true}));
      }});
    export function handleMcp(request,context){
      if(context.projectDir!==context.pinory.cwd)throw Error('Module context and SDK project paths differ');
      getExtensionDataDirectories(context.extensionId,context.projectDir,context.extensionKind);
      return server.fetch(request);
    }
  `);
  writeFileSync(join(root, ".pi/settings.json"), JSON.stringify({
    plugins: { entries: { "sdk-fixture": { enabled: true } } },
    apps: { entries: Object.fromEntries(["pinory-files", "pinory-tasks", "pinory-browser"].map(id => [id, { enabled: true }])) }
  }));
  writeProjectRuntimeSettings(root, { approvalMode: "trusted", executionMode: "project-isolated" });
  const failures: unknown[] = [];
  let phase = "collect MCP plans";
  try {
    const plans = await collectMcpServerPlans({ cwd: root, agentDir,
      settingsManager: SettingsManager.create(root, agentDir, { projectTrusted: true }), includeCachedTools: false });
    for (const id of ["sdk-fixture", "pinory-files", "pinory-tasks", "pinory-browser"]) {
      phase = `${id} MCP negotiation`;
      const plan = plans.find(item => item.pluginId === id);
      assert.ok(plan, `${id} MCP plan missing`);
      const execution = {
        projectDir: root, agentDir, extensionId: id, extensionKind: plan.extensionKind, sessionId: "sdk-negotiation-test"
      };
      const connection = await createMcpConnection({ ...plan.config, connectionTimeoutMs: 30000 }, undefined, execution);
      try {
        await connectMcpConnection(connection, 30000, `${id} MCP negotiation timed out`);
        const tools = await connection.listTools({ timeout: 20000 });
        assert.ok(tools.length, `${id} has no registered tools`);
        if (id === "sdk-fixture") {
          const result = await connection.callTool({ name: "sdk_probe", arguments: {} });
          assert.deepEqual(result.structuredContent, { ok: true });
        }
        t.diagnostic(`${id}: MCP negotiation and tool listing passed`);
      } finally { await connection.close(); }
    }
    assert.ok(projectContainers.status().some(entry => entry.project === root));
  } catch (error) {
    t.diagnostic(`Failed during ${phase}`);
    failures.push(error);
  } finally {
    try { await disposeExtensionModules(); } catch (error) { failures.push(error); }
    let projectRemoved = false;
    try { await projectContainers.removeProject(root); projectRemoved = true; } catch (error) { failures.push(error); }
    try { await flushSecurityAuditLogs(); } catch (error) { failures.push(error); }
    clearSecurityRuntime(root);
    if (projectRemoved) {
      try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (error) { failures.push(error); }
    } else t.diagnostic(`Retained mounted test directory until container cleanup: ${root}`);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "SDK verification and cleanup failed");
});

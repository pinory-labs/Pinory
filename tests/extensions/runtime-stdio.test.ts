import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { collectMcpServerPlans } from "../../app/core/mcp-plan.ts";
import { createMcpConnection } from "../../app/core/mcp-client.ts";
import { writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { clearSecurityRuntime } from "../../app/core/security/runtime.ts";
// @ts-expect-error Verification helpers also run without a TypeScript loader.
import { verificationTemp } from "../verification/context.mjs";

for (const kind of ["app", "plugin"] as const) {
  test(`global ${kind} stdio resolves package entry and uses the host project working directory`, async () => {
    const root = mkdtempSync(join(verificationTemp(), "pinory-stdio-environment-"));
    const agentDir = join(root, "userdata", ".pi"), project = join(root, "project");
    const pkg = join(agentDir, kind === "app" ? "apps" : "extensions", "stdio-fixture");
    let client: Awaited<ReturnType<typeof createMcpConnection>> | undefined;
    try {
      mkdirSync(pkg, { recursive: true });
      mkdirSync(project);
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ [kind === "app" ? "apps" : "plugins"]: {
        entries: { "stdio-fixture": { enabled: true } }
      } }));
      writeFileSync(join(pkg, `${kind}.json`), JSON.stringify({ id: "stdio-fixture", version: "1.0.0", directoryAccess: "data",
        ...(kind === "app" ? { apps: [{ id: "main", label: "Fixture", entry: "ui.html", server: "main",
          resourceUri: "ui://stdio-fixture/main.html", instanceScope: "project" }] } : {}),
        mcp: { servers: { main: { transport: "stdio", command: "node", args: ["./server.mjs"],
          protocolVersion: "2026-07-28", environment: { language: "node", version: ">=22.21.1" } } } }
      }));
      writeFileSync(join(pkg, "ui.html"), "<!doctype html><title>Fixture</title>");
      writeFileSync(join(pkg, "package-marker.txt"), "package-resource");
      writeFileSync(join(pkg, "server.mjs"), `
        import {createInterface} from 'node:readline';
        import {readFileSync,writeFileSync} from 'node:fs';
        import {join} from 'node:path';
        const data=JSON.parse(process.env.PINORY_DATA_DIRS); const value = {cwd:process.cwd(),data:data.default,project:process.env.PINORY_PROJECT_DIR,
          marker:readFileSync(new URL('./package-marker.txt',import.meta.url),'utf8')};
        writeFileSync(join(process.cwd(),'result.json'),JSON.stringify(value));
        createInterface({input:process.stdin}).on('line',line=>{
          const message=JSON.parse(line); if(message.id===undefined)return;
          const result=message.method==='server/discover'
            ? {supportedVersions:['2026-07-28'],capabilities:{tools:{}}}
            : message.method==='tools/list' ? {tools:[{name:'inspect',inputSchema:{type:'object'}}],ttlMs:0,cacheScope:'private'}
            : {content:[],structuredContent:value};
          process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result:{resultType:'complete',...result}})+'\\n');
        }).on('close',()=>process.exit());
      `);
      writeProjectRuntimeSettings(project, { approvalMode: "trusted", executionMode: "host-unrestricted" });
      const plan = (await collectMcpServerPlans({ cwd: project, agentDir,
        settingsManager: SettingsManager.create(project, agentDir, { projectTrusted: true }), includeCachedTools: false }))
        .find(item => item.pluginId === "stdio-fixture" && item.extensionKind === kind)!;
      assert.ok(plan);
      assert.equal(plan.config.cwd, undefined);
      assert.deepEqual(plan.config.args, [join(pkg, "server.mjs")]);
      client = await createMcpConnection(plan.config, undefined, { projectDir: project, agentDir, extensionId: plan.pluginId, extensionKind: kind });
      await client.connect();
      assert.equal((await client.listTools())[0]?.name, "inspect");
      const result = await client.callTool({ name: "inspect" });
      const data = join(project, ".pi", "data", `${kind}.stdio-fixture`);
      const expected = { cwd: project, data, project, marker: "package-resource" };
      assert.deepEqual(result.structuredContent, expected);
      assert.deepEqual(JSON.parse(readFileSync(join(expected.cwd, "result.json"), "utf8")), expected);
    } finally {
      await client?.close();
      clearSecurityRuntime(project);
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
}

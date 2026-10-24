import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runExtensionConfigPanelProcess } from "./extension-config-panel.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { spawnSync } from "node:child_process";

test("App and plugin configuration RPC share private cwd, JSON context and execution boundaries", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-rpc-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const source = join(root, "config.mjs");
    writeFileSync(source, "let input='';for await(const chunk of process.stdin)input+=chunk;const context=JSON.parse(input);console.log(JSON.stringify({cwd:process.cwd(),dataDir:context.dataDir,data:context.data,method:context.method,id:process.env.PINORY_EXTENSION_ID,kind:process.env.PINORY_EXTENSION_KIND,defaultDir:process.env.PINORY_DATA_DIR,global:process.env.PINORY_GLOBAL_DATA_DIR,system:process.env.PINORY_SYSTEM_DATA_DIR}));");
    for (const kind of ["app", "plugin"] as const) {
      const dataDir = extensionDataPath(root, "fixture", kind);
      const result = JSON.parse(await runExtensionConfigPanelProcess({ projectDir: root, entryPath: source,
        kind, id: "fixture", installationScope: "project", panel: { entry: "index.html", rpcEntry: "config.mjs" },
        input: { method: "settings", dataDir: "untrusted", data: { global: "untrusted" } } }));
      assert.deepEqual(result, { cwd: dataDir, dataDir, data: { project: dataDir, default: dataDir, globalDefaults: extensionDataPath(join(agentDir, ".."), "fixture", kind), systemDefaults: extensionDataPath(resourcesDir, "fixture", kind) }, method: "settings",
        id: "fixture", kind, defaultDir: dataDir, global: "", system: "" });
    }
    const isolated = join(root, "isolated"); mkdirSync(isolated);
    writeProjectRuntimeSettings(isolated, { approvalMode: "off", executionProfile: "isolated-strict" });
    await assert.rejects(runExtensionConfigPanelProcess({ projectDir: isolated, entryPath: source,
      kind: "app", id: "outside", installationScope: "project", dataScopes: ["global"], panel: { entry: "index.html", rpcEntry: "config.mjs" }, input: {} }));
    assert.equal(existsSync(extensionDataPath(isolated, "outside", "app")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("configuration RPC authorizes the managed process and keeps App and plugin identities separate", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-identity-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "manual" });
    const source = join(root, "config.mjs");
    writeFileSync(source, "console.log('{}');");
    const runtime = getSecurityRuntime(root);
    for (const kind of ["app", "plugin"] as const) {
      const pending = runExtensionConfigPanelProcess({ projectDir: root, entryPath: source, kind, id: "fixture",
        panel: { entry: "index.html", rpcEntry: "config.mjs" }, input: {} });
      const approval = runtime.approvals.list()[0];
      assert.ok(approval);
      assert.equal(approval.request.capability, "process.exec");
      assert.equal(approval.request.resource?.kind, "command");
      assert.equal(approval.request.source, kind);
      assert.equal(approval.request.principal.chain.at(-1)?.kind, kind);
      runtime.approvals.approve(approval.id);
      await pending;
    }
  } finally { clearSecurityRuntime(root); rmSync(root, { recursive: true, force: true }); }
});

test("global-only configuration panels retain their private working directory under project restrictions", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-global-"));
  try {
    const source = join(root, "config.mjs");
    writeFileSync(source, "let input='';for await(const chunk of process.stdin)input+=chunk;const context=JSON.parse(input);console.log(JSON.stringify({cwd:process.cwd(),data:context.data,env:process.env.PINORY_GLOBAL_DATA_DIR}));");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import {join} from 'node:path';
      import {resourcesDir} from ${JSON.stringify(new URL('./paths.ts', import.meta.url).href)};
      import {runExtensionConfigPanelProcess} from ${JSON.stringify(new URL("./extension-config-panel.ts", import.meta.url).href)};
      import {writeProjectRuntimeSettings} from ${JSON.stringify(new URL("./project-settings.ts", import.meta.url).href)};
      const root = ${JSON.stringify(root)};
      writeProjectRuntimeSettings(root, {approvalMode:'off',directoryRestriction:'project'});
      for (const kind of ['app','plugin']) {
        const result = JSON.parse(await runExtensionConfigPanelProcess({projectDir:root,entryPath:${JSON.stringify(source)},kind,id:'fixture',
          installationScope:'global',dataScopes:['global'],panel:{entry:'index.html',rpcEntry:'config.mjs'},input:{}}));
        const directory = join(process.env.PINORY_HOME,'.pi','data',kind+'.fixture');
        assert.deepEqual(result,{cwd:directory,data:{global:directory,default:directory,systemDefaults:join(resourcesDir,".pi/data",kind+".fixture")},env:directory});
      }
    `], { encoding: "utf8", timeout: 30_000, env: { ...process.env, PINORY_HOME: join(root, "userdata"),
      PINORY_RUNTIME_HOME: join(root, "runtime-home"), PINORY_CACHE_DIR: join(root, "cache") } });
    assert.equal(child.status, 0, child.stderr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runExtensionConfigPanelProcess } from "./extension-config-panel.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { extensionDataPath } from "../../resources/plugin-runtime/extension-data.ts";

test("App and plugin configuration RPC share private cwd, JSON context and execution boundaries", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-rpc-"));
  try {
    writeProjectRuntimeSettings(root, { approvalMode: "off" });
    const source = join(root, "config.mjs");
    writeFileSync(source, "let input='';for await(const chunk of process.stdin)input+=chunk;const context=JSON.parse(input);console.log(JSON.stringify({cwd:process.cwd(),dataDir:context.dataDir,method:context.method}));");
    for (const kind of ["app", "plugin"] as const) {
      const dataDir = extensionDataPath(root, "fixture", kind);
      const result = JSON.parse(await runExtensionConfigPanelProcess({ projectDir: root, entryPath: source,
        kind, id: "fixture", directoryAccess: "data", installationScope: "project", panel: { entry: "index.html", rpcEntry: "config.mjs" },
        input: { method: "settings", dataDir: "untrusted" } }));
      assert.deepEqual(result, { cwd: dataDir, dataDir, method: "settings" });
    }
    const isolated = join(root, "isolated"); mkdirSync(isolated);
    writeProjectRuntimeSettings(isolated, { approvalMode: "off", executionProfile: "isolated-strict" });
    await assert.rejects(runExtensionConfigPanelProcess({ projectDir: isolated, entryPath: source,
      kind: "app", id: "outside", installationScope: "project", dataScopes: ["global"], panel: { entry: "index.html", rpcEntry: "config.mjs" }, input: {} }));
    assert.equal(existsSync(extensionDataPath(isolated, "outside", "app")), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

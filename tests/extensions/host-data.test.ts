import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createExtensionHostApi } from "../../app/core/extension-host-api.ts";
import { getExtensionDataDirectories } from "../../resources/extension-runtime/extension-context.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { writeProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { clearSecurityRuntime } from "../../app/core/security/runtime.ts";
import { agentDir, resourcesDir } from "../../app/core/paths.ts";

function install(projectDir: string, kind: "app" | "plugin") {
  const dir = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", "fixture"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${kind}.json`), JSON.stringify({ id: "fixture", name: "Fixture", ...(kind === "app" ? {
    mcp: { servers: { main: { transport: "stdio", command: "node", protocolVersion: "2026-07-28" } } },
    apps: [{ id: "main", label: "Fixture", entry: "ui.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project" }]
  } : {}) }));
  writeFileSync(join(dir, "ui.html"), "<html></html>");
}

test("native host assigns data automatically, separates projects and kinds, and rechecks enablement", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-native-data-"));
  try {
    const projects = [join(root, "one"), join(root, "two")];
    for (const projectDir of projects) {
      for (const kind of ["app", "plugin"] as const) {
        install(projectDir, kind);
      }
      writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({
        plugins: { entries: { fixture: { enabled: true } } }, apps: { entries: { fixture: { enabled: true } } }
      }));
      for (const kind of ["app", "plugin"] as const) {
        const data = createExtensionHostApi({ cwd: projectDir, extensionId: "fixture", extensionKind: kind }).data;
        const expected = extensionDataPath(projectDir, "fixture", kind);
        assert.deepEqual(data, { project: expected, default: expected,
          globalDefaults: extensionDataPath(join(agentDir, ".."), "fixture", kind), systemDefaults: extensionDataPath(resourcesDir, "fixture", kind) });
        assert.deepEqual(getExtensionDataDirectories("fixture", projectDir, kind), data);
        writeFileSync(join(data.default!, "native.txt"), `${projectDir}:${kind}`);
      }
    }
    for (const projectDir of projects) for (const kind of ["app", "plugin"] as const) {
      assert.equal(readFileSync(join(extensionDataPath(projectDir, "fixture", kind), "native.txt"), "utf8"), `${projectDir}:${kind}`);
    }
    const api = createExtensionHostApi({ cwd: projects[0], extensionId: "fixture" });
    writeFileSync(join(projects[0]!, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { fixture: { enabled: false } } } }));
    assert.throws(() => api.data, /Extension unavailable/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("owned MCP workers receive authoritative data paths and can write with the shared SDK for either kind", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-data-"));
  try {
    for (const kind of ["app", "plugin"] as const) install(root, kind);
    writeProjectRuntimeSettings(root, { approvalMode: "off", executionMode: "host-unrestricted" });
    writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({
      plugins: { entries: { fixture: { enabled: true } } }, apps: { entries: { fixture: { enabled: true } } }
    }));
    for (const kind of ["app", "plugin"] as const) {
      const api = createExtensionHostApi({ cwd: root, extensionId: "fixture", extensionKind: kind });
      const client = await api.security.connectMcp({ transport: "stdio", command: process.execPath, protocolVersion: "2026-07-28",
        args: [fileURLToPath(new URL("./fixtures/mcp-data.mjs", import.meta.url))],
        env: { PINORY_EXTENSION_ID: "other", PINORY_EXTENSION_KIND: "skill", PINORY_PROJECT_DIR: "other",
          PINORY_DATA_DIRS: JSON.stringify({ default: "other", project: "other", global: "other" }) } });
      try {
        await client.connect();
        const result = await client.callTool({ name: "data" });
        assert.deepEqual(result.structuredContent, { data: api.data, projectDir: root, id: "fixture", kind, global: "", system: "" });
        assert.equal(readFileSync(join(api.data.default!, "mcp.txt"), "utf8"), kind);
      } finally { await client.close(); }
    }
    assert.deepEqual(readdirSync(join(root, ".pi", "data")).sort(), ["app.fixture", "plugin.fixture"]);
  } finally { clearSecurityRuntime(root); rmSync(root, { recursive: true, force: true }); }
});

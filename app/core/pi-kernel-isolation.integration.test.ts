import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { createPinoryResourceOptions } from "./resource-policy.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";
import { projectContainers } from "./security/sandbox/project-containers.ts";
import { clearSecurityRuntime } from "./security/runtime.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";

// This scenario starts actual isolated extension Workers and must run in the serial integration group.
test("strict projects do not load project or global Pi extension factories in the Core process", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-strict-runtime-"));
  const cwd = join(home, "project"), agentDir = join(home, "agent");
  const globalPlugin = join(agentDir, "extensions", "strict-global-fixture");
  const projectPlugin = join(cwd, ".pi", "extensions", "strict-project-fixture");
  const globalApp = join(agentDir, "apps", "strict-global-app-fixture");
  const projectApp = join(cwd, ".pi", "apps", "strict-project-app-fixture");
  mkdirSync(projectPlugin, { recursive: true }); mkdirSync(globalPlugin, { recursive: true });
  mkdirSync(projectApp, { recursive: true }); mkdirSync(globalApp, { recursive: true });
  mkdirSync(join(agentDir, "apps"), { recursive: true }); mkdirSync(agentDir, { recursive: true });
  writeProjectRuntimeSettings(cwd, { executionMode: "project-isolated" });
  const disabled = disabledBuiltinExtensions();
  writeFileSync(join(cwd, ".pi", "settings.json"), JSON.stringify({
    plugins: { entries: { ...disabled.plugins.entries, "strict-project-fixture": { enabled: true } } },
    apps: { entries: { ...disabled.apps.entries, "strict-project-app-fixture": { enabled: true } } }
  }));
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({
    plugins: { entries: { ...disabled.plugins.entries, "strict-global-fixture": { enabled: true } } },
    apps: { entries: { ...disabled.apps.entries, "strict-global-app-fixture": { enabled: true } } }
  }));
  const globalEntry = join(globalPlugin, "index.mjs"), projectEntry = join(projectPlugin, "index.mjs");
  writeFileSync(globalEntry, "throw new Error('strict global fixture must never be imported by Core');");
  writeFileSync(projectEntry, "throw new Error('strict project fixture must never be imported by Core');");
  writeFileSync(join(globalPlugin, "plugin.json"), JSON.stringify({ id: "strict-global-fixture", name: "Strict global fixture", runtimeEntries: ["./index.mjs"] }));
  writeFileSync(join(projectPlugin, "plugin.json"), JSON.stringify({ id: "strict-project-fixture", name: "Strict project fixture", runtimeEntries: ["./index.mjs"] }));
  const globalAppEntry = join(globalApp, "index.mjs"), projectAppEntry = join(projectApp, "index.mjs");
  writeFileSync(globalAppEntry, "throw new Error('strict global App fixture must never be imported by Core');");
  writeFileSync(projectAppEntry, "throw new Error('strict project App fixture must never be imported by Core');");
  for (const [directory, id] of [[globalApp, "strict-global-app-fixture"], [projectApp, "strict-project-app-fixture"]] as const) {
    writeFileSync(join(directory, "ui.html"), "<!doctype html><title>Strict App fixture</title>");
    writeFileSync(join(directory, "app.json"), JSON.stringify({ id, name: id,
      ...(directory === globalApp ? { dataScopes: ["project", "global"] } : {}), runtimeEntries: ["./index.mjs"],
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://127.0.0.1:1/mcp" } } },
      apps: [{ id: "main", label: id, entry: "ui.html", server: "main", resourceUri: `ui://${id}/main.html`, instanceScope: "project" }] }));
  }
  try {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const options = await createPinoryResourceOptions({ cwd, agentDir, settingsManager });
    const loadedPaths = options.additionalExtensionPaths ?? [];
    assert.ok(!loadedPaths.includes(globalEntry));
    assert.ok(!loadedPaths.includes(projectEntry));
    assert.ok(!loadedPaths.includes(globalAppEntry));
    assert.ok(!loadedPaths.includes(projectAppEntry));
  } finally {
    if (projectContainers.status().some(entry => entry.project === cwd)) await projectContainers.removeProject(cwd);
    clearSecurityRuntime(cwd);
    await flushSecurityAuditLogs();
    rmSync(home, { recursive: true, force: true });
  }
});


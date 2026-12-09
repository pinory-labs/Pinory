import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-memory-dispatch-"));
process.env.PINORY_HOME = join(root, "home");
mkdirSync(process.env.PINORY_HOME, { recursive: true });
const { writeProjectRuntimeSettings } = await import("../../../app/core/project-settings.ts");
const { addProject } = await import("../../../app/core/project-store.ts");
const { closeAgentStates } = await import("../../../app/core/agent-state.ts");
const { agentDir } = await import("../../../app/core/paths.ts");
const { callExtensionServerApi } = await import("../../../app/server/extension-server-api.ts");
const { disposeExtensionModules } = await import("../../../app/core/extension-module-host.ts");
const { closeControlPlane } = await import("../../../app/core/control-plane/index.ts");
after(async () => {
  await disposeExtensionModules();
  closeAgentStates();
  closeControlPlane();
  rmSync(root, { recursive: true, force: true });
});

function project(name: string, enabled: boolean) {
  const cwd = join(root, name);
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "pinory-memory": { enabled } } } }));
  writeProjectRuntimeSettings(cwd, { executionMode: "host-unrestricted" });
  addProject(cwd);
  return cwd;
}
const call = (projectDir: string, body: Record<string, unknown>) => callExtensionServerApi({
  projectDir, extensionId: "pinory-memory", apiId: "memory", body
}) as Promise<any>;

test("memory settings panel uses the real host dispatcher and worker, including after worker recycling", async () => {
  const cwd = project("enabled", true);
  const empty = await call(cwd, { action: "status" });
  assert.equal(empty.facts.project.content, "");
  assert.equal(empty.facts.global.content, "");
  await call(cwd, { action: "save", scope: "project", content: "Project fact", revision: empty.facts.project.revision });
  await call(cwd, { action: "save", scope: "global", content: "Shared fact", revision: empty.facts.global.revision });
  await disposeExtensionModules();
  const restored = await call(cwd, { action: "status" });
  assert.equal(restored.facts.project.content, "Project fact\n");
  assert.equal(restored.facts.global.content, "Shared fact\n");
  const second = await call(project("second", true), { action: "status" });
  assert.equal(second.facts.project.content, "");
  assert.equal(second.facts.global.content, "Shared fact\n");
  assert.ok(agentDir.startsWith(root), "must not read or change the user's real configuration");
});

test("memory API does not run a disabled plugin", async () => {
  await assert.rejects(call(project("disabled", false), { action: "status" }), /Extension unavailable: plugin:pinory-memory；当前项目未启用/);
});

test("an invalid overriding memory installation reports its reason and path without falling back", async () => {
  const cwd = project("invalid", true), installation = join(cwd, ".pi/extensions/pinory-memory");
  mkdirSync(installation, { recursive: true });
  writeFileSync(join(installation, "plugin.json"), JSON.stringify({ id: "pinory-memory", dataScopes: ["global", "project"],
    serverApis: { memory: { entry: "service.mjs", handler: "handle" } } }));
  writeFileSync(join(installation, "service.mjs"), "export const handle=()=>({shouldNotRun:true});");
  await assert.rejects(call(cwd, { action: "status" }), error => {
    assert.match(String(error), /安装无效/); assert.ok(String(error).includes(installation)); return true;
  });
});

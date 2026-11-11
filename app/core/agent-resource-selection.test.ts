import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { addProject, deleteProject } from "./project-store.ts";
import { defaultProjectAgentId, inProjectAgent, updateProjectAgent } from "./project-agents.ts";
import { createPinoryResourceOptions } from "./resource-policy.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { closeAgentStates } from "./agent-state.ts";
import { disabledBuiltinExtensions } from "../../tests/fixtures/extension-settings.ts";
import { agentAllowsCapability } from "../shared/agents.ts";

test("whole-package choices filter Pi runtime entries, bundled Skills and independent Skills together", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-agent-resources-")), project = addProject(root), global = join(root, "global");
  mkdirSync(global);
  const skill = (dir: string, name: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Selection fixture\n---\nUse project files.\n`); };
  for (const kind of ["app", "plugin"] as const) {
    const dir = join(root, ".pi", kind === "app" ? "apps" : "extensions", "fixture-" + kind);
    skill(join(dir, "skills", "bundle-" + kind), "bundle-" + kind);
    writeFileSync(join(dir, "entry.mjs"), "throw Error('metadata must not execute a package');");
    writeFileSync(join(dir, "index.html"), "<html></html>");
    writeFileSync(join(dir, kind + ".json"), JSON.stringify({ id: "fixture-" + kind, skills: ["./skills"], runtimeEntries: ["./entry.mjs"],
      ...(kind === "app" ? { apps: [{ id: "main", label: "Fixture", connection: "page", entry: "index.html", instanceScope: "project" }] } : {}) }));
  }
  skill(join(root, ".pi", "skills", "standalone"), "standalone");
  const disabled = disabledBuiltinExtensions();
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { ...disabled.plugins.entries, "fixture-plugin": { enabled: true } } }, apps: { entries: { ...disabled.apps.entries, "fixture-app": { enabled: true } } } }));
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted" });
  const agentId = defaultProjectAgentId(root), settingsManager = SettingsManager.create(root, global, { projectTrusted: true });
  try {
    for (const ids of [["app:fixture-app"], ["plugin:fixture-plugin", "skill:standalone"], [], ["plugin:missing"]]) {
      updateProjectAgent(root, agentId, { extensions: { mode: "select", extensionIds: ids } });
      await inProjectAgent(root, agentId, async () => {
        const options = await createPinoryResourceOptions({ cwd: root, agentDir: global, settingsManager });
        const names = options.extensionFactories?.map(factory => typeof factory === "function" ? "" : factory.name) ?? [];
        for (const kind of ["app", "plugin"]) assert.equal(names.includes(`pinory-package-${kind}-fixture-${kind}`), ids.includes(`${kind}:fixture-${kind}`));
        // The native Pi Skill loader applies the exact production override. No package code executes.
        const loader = new DefaultResourceLoader({ cwd: root, agentDir: global, settingsManager, ...options, extensionFactories: [], additionalExtensionPaths: [] });
        await loader.reload();
        const skills = loader.getSkills().skills.map(skill => skill.name);
        assert.equal(skills.includes("bundle-app"), ids.includes("app:fixture-app"));
        assert.equal(skills.includes("bundle-plugin"), ids.includes("plugin:fixture-plugin"));
        assert.equal(skills.includes("standalone"), ids.includes("skill:standalone"));
        assert.equal(agentAllowsCapability({ mode: "select", extensionIds: ids }, { extensionKind: "app", pluginId: "fixture-app", skillName: "bundle-app" }), ids.includes("app:fixture-app"));
      });
    }
    updateProjectAgent(root, agentId, { extensions: { mode: "inherit" } });
    const options = await inProjectAgent(root, agentId, () => createPinoryResourceOptions({ cwd: root, agentDir: global, settingsManager }));
    assert.equal(options.skillsOverride, undefined, "Inheritance follows project resources without an Agent allowlist");
  } finally { closeAgentStates(); deleteProject(project.id, "keepData"); rmSync(root, { recursive: true, force: true }); }
});

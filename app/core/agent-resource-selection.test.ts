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
import { agentExtensionResources } from "./agent-extension-selection.ts";
import { resolveAgentSkillFiles } from "./agent-skill-resources.ts";
import { agentResources, findAgentResource } from "./agent-resources.ts";
import { projectRoot } from "./paths.ts";
import { projectEnvironmentMounts } from "./security/sandbox/project-environment.ts";

test("the published documentation is the only Pinory documentation in Agent resources and sandbox mounts", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docs-boundary-"));
  try {
    const published = join(projectRoot, "docs", "public");
    const resources = agentResources([], { agentDir: project });
    assert.equal(findAgentResource(resources, join(published, "README.md"), project)?.executable, false);
    for (const section of ["commercial", "planning"]) {
      assert.equal(findAgentResource(resources, join(projectRoot, "docs", section, "README.md"), project), undefined);
    }
    const mounts = projectEnvironmentMounts(project, {}, "/workspace", false);
    assert.deepEqual(mounts.readOnlyMounts.filter(mount => mount.target === "/pinory/docs"),
      [{ source: published, target: "/pinory/docs" }]);
    assert.equal(mounts.writableMounts.some(mount => mount.target === "/pinory/docs"), false);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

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

test("Bot resolves the same flat, configured, disabled, and conflicting Skills as the Agent", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-selection-"));
  const cwd = join(root, "p"), agentDir = join(root, "global"), pi = join(cwd, ".pi");
  const put = (path: string, data: string) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, data);
  };
  const skill = (name: string, description: string, extra = "") => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n`;
  try {
    put(join(agentDir, "skills", "collision.md"), skill("collision", "global"));
    put(join(pi, "skills", "collision.md"), skill("collision", "project"));
    put(join(pi, "skills", "ignored.md"), skill("ignored", "excluded by settings"));
    put(join(pi, "skills", "visible.md"), skill("visible", "Flat Skill"));
    put(join(pi, "custom", "manual.md"), skill("manual", ">\n  A two-line\n  description", "disable-model-invocation: true\n"));
    put(join(pi, "settings.json"), JSON.stringify({ ...disabledBuiltinExtensions(),
      skills: ["-skills/ignored.md", "custom/manual.md"] }));
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const options = await createPinoryResourceOptions({ cwd, agentDir, settingsManager, catalogOnly: true });
    const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, ...options });
    await loader.reload();
    const names = new Set(["collision", "ignored", "visible", "manual"]);
    const fields = ({ name, description, disableModelInvocation, filePath }: (ReturnType<typeof loader.getSkills>)["skills"][number]) =>
      ({ name, description, disableModelInvocation, filePath });
    const resolved = await resolveAgentSkillFiles(cwd, agentDir, agentExtensionResources(cwd, agentDir));
    const actual = resolved.map(({ skill }) => fields(skill)).filter(item => names.has(item.name));
    assert.deepEqual(actual, loader.getSkills().skills.map(fields).filter(item => names.has(item.name)));
    assert.equal(actual.find(item => item.name === "collision")?.description, "project");
    assert.ok(actual.some(item => item.name === "manual" && item.disableModelInvocation && item.description.trim() === "A two-line description"));
    assert.ok(!actual.some(item => item.name === "ignored"));
    assert.ok(actual.some(item => item.name === "visible"));
    assert.equal(resolved.find(item => item.skill.name === "manual")?.hasOwnDirectory, false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

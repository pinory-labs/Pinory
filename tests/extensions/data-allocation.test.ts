import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { planExtensionDataAccess } from "../../app/core/extension-data-context.ts";
import { applyExtensionStorageBoundary } from "../../app/core/execution-policy.ts";
import { readProjectRuntimeSettings } from "../../app/core/project-settings.ts";
import { agentDir as hostAgentDir, resourcesDir as hostResourcesDir } from "../../app/core/paths.ts";
import { extensionDataEnvironment, extensionDataPath, mapExtensionDataDirectories, prepareExtensionDataDirectories,
  extensionDataSearchScopes, findExtensionDataRecord, parseExtensionDataEnvironment, requireExtensionDataDirectory, resolveExtensionDataDirectories } from "../../resources/extension-runtime/extension-data.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pinory-data-allocation-"));
  const projectDir = join(root, "project"), owner = join(root, "userdata"), resourcesDir = join(root, "resources");
  for (const directory of [projectDir, owner, resourcesDir]) mkdirSync(directory);
  return { root, options: { id: "fixture", projectDir, agentDir: join(owner, ".pi"), resourcesDir } };
}

test("all installation layers default to project data; App, plugin and Skill have distinct private directories", () => {
  const { root, options } = fixture();
  try {
    for (const installationScope of ["project", "global", "system"] as const) {
      for (const kind of ["app", "plugin", "skill"] as const) {
        const expected = extensionDataPath(options.projectDir, options.id, kind);
        const data = prepareExtensionDataDirectories({ ...options, kind, installationScope });
        assert.deepEqual(data, { project: expected, default: expected,
          globalDefaults: extensionDataPath(join(root, "userdata"), options.id, kind),
          systemDefaults: extensionDataPath(options.resourcesDir, options.id, kind) });
        assert.ok(Object.isFrozen(data));
        assert.ok(existsSync(expected));
      }
    }
    assert.deepEqual(readdirSync(join(options.projectDir, ".pi", "data")).sort(), ["app.fixture", "plugin.fixture", "skill.fixture"]);
    assert.equal(existsSync(join(root, "userdata", ".pi")), false);
    assert.deepEqual(readdirSync(options.resourcesDir), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("declarations choose project before global and never use system as a writable default", () => {
  const { root, options } = fixture();
  try {
    const global = extensionDataPath(join(root, "userdata"), "fixture");
    assert.deepEqual(prepareExtensionDataDirectories({ ...options, installationScope: "global", dataScopes: ["global"] }),
      { global, default: global, systemDefaults: extensionDataPath(options.resourcesDir, "fixture") });
    assert.deepEqual(resolveExtensionDataDirectories({ ...options, installationScope: "system", dataScopes: ["system", "global", "project"] }), {
      project: extensionDataPath(options.projectDir, "fixture"), global, system: extensionDataPath(options.resourcesDir, "fixture"),
      default: extensionDataPath(options.projectDir, "fixture")
    });
    const system = prepareExtensionDataDirectories({ ...options, installationScope: "system", dataScopes: ["system"] });
    assert.deepEqual(system, { system: extensionDataPath(options.resourcesDir, "fixture") });
    assert.throws(() => requireExtensionDataDirectory(system), /default.*unavailable/);
    assert.deepEqual(readdirSync(options.resourcesDir), []);
    assert.deepEqual(resolveExtensionDataDirectories({ ...options, dataScopes: [] }), {});
    assert.throws(() => resolveExtensionDataDirectories({ ...options, installationScope: "project", dataScopes: ["global"] }), /global.*project/);
    assert.throws(() => resolveExtensionDataDirectories({ ...options, installationScope: "global", dataScopes: ["system"] }), /system.*global/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("declared storage is assigned independently of working-directory limits and mounted in isolation", () => {
  const { root, options } = fixture();
  try {
    const declaration = { ...options, installationScope: "system" as const, dataScopes: ["project", "global", "system"] as const };
    const project = extensionDataPath(options.projectDir, "fixture");
    const data = prepareExtensionDataDirectories(declaration);
    const global = extensionDataPath(join(root, "userdata"), "fixture");
    assert.deepEqual(data, { project, global, system: extensionDataPath(options.resourcesDir, "fixture"), default: project });
    assert.ok(existsSync(global));
    const context = applyExtensionStorageBoundary({ projectDir: options.projectDir, extensionId: options.id, extensionKind: "plugin",
      extensionDataScopes: ["project", "global"], extensionInstallationScope: "global", extensionAgentDir: options.agentDir,
      constraints: { roots: [] } }, { ...readProjectRuntimeSettings(options.projectDir), executionMode: "project-isolated" });
    assert.deepEqual(context.constraints?.roots, []);
    assert.deepEqual(context.constraints?.extensionStorage?.data, { project, global, default: project,
      systemDefaults: extensionDataPath(hostResourcesDir, "fixture") });
    const plan = planExtensionDataAccess(context.constraints!.extensionStorage!.data, "container");
    assert.match(plan.data.global!, new RegExp("^/pinory/data/global/[a-f0-9]{24}$"));
    assert.ok(plan.writableMounts.some(mount => mount.source === global));
    assert.deepEqual(readdirSync(options.resourcesDir), []);
    const env = extensionDataEnvironment("fixture", "plugin", data);
    assert.deepEqual(JSON.parse(env.PINORY_DATA_DIRS!), data);
    assert.deepEqual(parseExtensionDataEnvironment(env.PINORY_DATA_DIRS), data);
    assert.equal("PINORY_DATA_DIR" in env, false);
    assert.equal(env.PINORY_EXTENSION_ID, "fixture");
    assert.throws(() => parseExtensionDataEnvironment(undefined), /missing PINORY_DATA_DIRS/);
    assert.throws(() => parseExtensionDataEnvironment("[]"), /invalid PINORY_DATA_DIRS object/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("preparation rejects linked data parents instead of writing outside the owner", () => {
  const { root, options } = fixture();
  try {
    const outside = join(root, "outside"); mkdirSync(outside);
    mkdirSync(join(options.projectDir, ".pi"));
    symlinkSync(outside, join(options.projectDir, ".pi", "data"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => prepareExtensionDataDirectories(options), /without links/);
    assert.deepEqual(readdirSync(outside), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("worker mapping uses mounted paths and POSIX separators, preferring the most specific mount", () => {
  const { root, options } = fixture();
  try {
    const assigned = resolveExtensionDataDirectories({ ...options, installationScope: "system", dataScopes: ["project", "global", "system"] });
    const mapped = mapExtensionDataDirectories(assigned, [
      { source: root, target: "/all" }, { source: options.projectDir, target: "/project" },
      { source: assigned.project!, target: "/workspace" }, { source: assigned.system!, target: "/system-data" }
    ]);
    assert.deepEqual(mapped, { project: "/workspace", global: "/all/userdata/.pi/data/plugin.fixture", system: "/system-data", default: "/workspace" });
    assert.deepEqual(mapExtensionDataDirectories(assigned, [{ source: options.projectDir, target: "/workspace" }]), {
      project: "/workspace/.pi/data/plugin.fixture", default: "/workspace/.pi/data/plugin.fixture"
    });
    assert.deepEqual(mapExtensionDataDirectories(assigned, [{ source: assigned.global!, target: "/global" }]), { global: "/global" });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("layered data lookup prefers project, falls back to global, and keeps explicit scopes strict", () => {
  const data = { project: "/project/data", global: "/global/data", default: "/project/data" } as const;
  assert.deepEqual(extensionDataSearchScopes(data), ["project", "global"]);
  assert.deepEqual(extensionDataSearchScopes(data, "global"), ["global"]);
  assert.deepEqual(extensionDataSearchScopes(data, "default"), ["project"]);
  assert.deepEqual(findExtensionDataRecord(data, undefined, (directory) => directory === "/project/data" ? null : { directory }), {
    value: { directory: "/global/data" }, scope: "global"
  });
  assert.equal(findExtensionDataRecord(data, "project", () => null), null);
  const isolated = { project: "/project/data", default: "/project/data" } as const;
  assert.deepEqual(extensionDataSearchScopes(isolated), ["project"]);
  assert.equal(findExtensionDataRecord(isolated, undefined, () => null), null);
});

test("worker plans mount only allocated extension data and keep system data read-only", () => {
  const { root, options } = fixture();
  try {
    const data = prepareExtensionDataDirectories({ ...options, installationScope: "system", dataScopes: ["project", "global", "system"] });
    const absent = planExtensionDataAccess(data, "container");
    assert.equal(absent.data.system, undefined);
    mkdirSync(data.system!, { recursive: true });
    const plan = planExtensionDataAccess(data, "container");
    for (const scope of ["project", "global", "system"] as const) assert.match(plan.data[scope]!, new RegExp("^/pinory/data/" + scope + "/[a-f0-9]{24}$"));
    assert.equal(plan.data.default, plan.data.project);
    assert.deepEqual(plan.readOnlyMounts, [{ source: data.system, target: plan.data.system }]);
    assert.deepEqual(plan.writableMounts.map(mount => mount.source), [data.project, data.global]);
    assert.equal(plan.writableMounts.some(mount => mount.source === options.agentDir), false);
    const context = applyExtensionStorageBoundary({ projectDir: options.projectDir, extensionId: "fixture",
      extensionKind: "plugin", extensionDataScopes: ["project", "global"], extensionInstallationScope: "global", extensionAgentDir: options.agentDir }, readProjectRuntimeSettings(options.projectDir));
    assert.deepEqual(context.constraints?.roots, [options.projectDir, hostAgentDir, hostResourcesDir]);
    assert.deepEqual(context.constraints?.extensionStorage?.data, { project: data.project, global: data.global, default: data.project,
      systemDefaults: extensionDataPath(hostResourcesDir, "fixture") });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

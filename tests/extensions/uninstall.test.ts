import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ExtensionUninstallConflictError, ExtensionUninstallRequestError, planExtensionUninstall, uninstallExtension } from "../../app/core/extension-uninstall.ts";
import { setExtensionLifecycleCoordinator } from "../../app/core/extension-lifecycle-coordinator.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { extensionDependencyPath } from "../../app/core/security/sandbox/extension-data-storage.ts";
import { captureDependencyUse, extensionDependencySlot, retainDependencyUses } from "../../app/core/extension-dependency-lifecycle.ts";
import type { UninstallResourceKind } from "../../app/shared/extension-uninstall.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pinory-uninstall-"));
  const global = join(root, "home"), project = join(root, "project"), other = join(root, "other"), unregistered = join(root, "unregistered");
  for (const path of [global, project, other, unregistered]) mkdirSync(path);
  const agentDir = join(global, ".pi");
  const projects = [{ path: project, name: "First" }, { path: other, name: "Second" }];
  const events: string[] = [];
  setExtensionLifecycleCoordinator({ stop: async item => { events.push(`stop:${item.extensionKind}:${item.scope}`); },
    refresh: async item => { events.push(`refresh:${item.extensionKind}:${item.scope}`); },
    restore: async item => { events.push(`restore:${item.extensionKind}:${item.scope}`); },
    refreshResourceCatalog: async item => { events.push(`catalog:${item.scope}`); } });
  const install = (owner: string, kind: UninstallResourceKind, id = "sample") => {
    const path = join(owner, ".pi", { app: "apps", plugin: "extensions", skill: "skills" }[kind], id);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, kind === "skill" ? "SKILL.md" : `${kind}.json`), kind === "skill" ? `---\nname: ${id}\ndescription: fixture\n---\n` : JSON.stringify({ id, name: id }));
    return path;
  };
  const data = (owner: string, kind: UninstallResourceKind, id = "sample") => {
    const path = extensionDataPath(owner, id, kind); mkdirSync(path, { recursive: true }); writeFileSync(join(path, "record"), owner); return path;
  };
  const context = (kind: UninstallResourceKind, targetPath: string) => ({ kind, targetPath, projectDir: project, agentDir, projects });
  const remove = (kind: UninstallResourceKind, targetPath: string, deleteDataPaths?: string[]) => {
    const options = context(kind, targetPath), plan = planExtensionUninstall(options);
    return uninstallExtension({ ...options, resourceId: plan.resourceId, scope: plan.scope, deleteDataPaths });
  };
  return { root, global, project, other, unregistered, agentDir, projects, events, install, data, context, remove, close: () => rmSync(root, { recursive: true, force: true }) };
}

test("apps, plugins and Skills preserve all data by default for both installation scopes", async () => {
  const f = fixture();
  try {
    for (const kind of ["app", "plugin", "skill"] as const) for (const scope of ["global", "project"] as const) {
      const packagePath = f.install(scope === "global" ? f.global : f.project, kind);
      const directories = [f.global, f.project, f.other].map(owner => f.data(owner, kind));
      const result = await f.remove(kind, packagePath);
      assert.equal(existsSync(packagePath), false); assert.equal(result.transaction.removed, true);
      for (const path of directories) assert.ok(existsSync(join(path, "record")));
    }
    assert.ok(f.events.includes("stop:app:global")); assert.ok(f.events.includes("refresh:plugin:project"));
    assert.ok(!f.events.some(event => event.includes("skill")));
    assert.deepEqual(f.events.filter(event => event.startsWith("catalog:")), ["catalog:global", "catalog:project"]);
  } finally { f.close(); }
});

test("uninstalls a Skill whose identity contains Chinese characters", async () => {
  const f = fixture();
  try {
    const id = "淘宝零食店利润统计";
    const path = f.install(f.project, "skill", id);
    const skillData = f.data(f.project, "skill", id);
    const plan = planExtensionUninstall(f.context("skill", path));
    assert.equal(plan.resourceId, id);
    assert.equal(plan.name, id);
    await f.remove("skill", path);
    assert.equal(existsSync(path), false);
    assert.ok(existsSync(join(skillData, "record")));
  } finally { f.close(); }
});

test("uninstall reclaims unused dependency directories while preserving retained data and another installation", async () => {
  const f = fixture();
  try {
    const global = f.install(f.global, "plugin");
    const otherInstall = f.install(f.other, "plugin");
    const active = extensionDependencyPath(f.project, "sample", "plugin");
    const shared = extensionDependencyPath(f.other, "sample", "plugin");
    mkdirSync(active, { recursive: true });
    mkdirSync(shared, { recursive: true });
    const data = [f.data(f.project, "plugin"), f.data(f.other, "plugin")];
    const release = retainDependencyUses([captureDependencyUse(extensionDependencySlot(active))]);
    try {
      await assert.rejects(f.remove("plugin", global), /正在使用/);
      assert.ok(existsSync(global));
      assert.ok(existsSync(active));
    } finally { release(); }
    const result = await f.remove("plugin", global);
    assert.ok(result.transaction.removed);
    assert.ok(!existsSync(active));
    assert.ok(existsSync(otherInstall));
    assert.ok(existsSync(shared));
    assert.ok(data.every(path => existsSync(join(path, "record"))));
  } finally { f.close(); }
});

test("offline uninstall removes native dependencies and the isolated image but keeps business data", async () => {
  const f = fixture();
  try {
    const path = f.install(f.project, "app"), data = f.data(f.project, "app");
    const root = extensionDependencyPath(f.project, "sample", "app");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "linux.squashfs"), "private");
    for (const rel of ["win-x64/python/.install", "win-x64/python.previous", "macos-arm64/node.lock", "runtimes"]) {
      mkdirSync(join(root, rel), { recursive: true });
      writeFileSync(join(root, rel, "file"), "private");
    }
    await f.remove("app", path);
    assert.equal(existsSync(root), false);
    assert.equal(existsSync(path), false);
    assert.ok(existsSync(join(data, "record")));
  } finally { f.close(); }
});

test("global uninstall lists every registered project's data and deletes only selected directories of its kind", async () => {
  const f = fixture();
  try {
    const path = f.install(f.global, "plugin");
    const globalData = f.data(f.global, "plugin"), projectData = f.data(f.project, "plugin"), otherData = f.data(f.other, "plugin");
    const hiddenData = f.data(f.unregistered, "plugin"), appData = f.data(f.project, "app");
    const plan = planExtensionUninstall(f.context("plugin", path));
    assert.deepEqual(plan.dataDirectories.map(item => item.path), [globalData, projectData, otherData]);
    await f.remove("plugin", path, [globalData, otherData]);
    assert.equal(existsSync(globalData), false); assert.equal(existsSync(otherData), false);
    for (const directory of [projectData, hiddenData, appData]) assert.ok(existsSync(join(directory, "record")));
    assert.ok(!readdirSync(join(f.global, ".pi", "data")).some(name => name.includes("backup")));
  } finally { f.close(); }
});

test("project removal can only delete current project data, and warns about the fallback installation sharing it", async () => {
  const f = fixture();
  try {
    f.install(f.global, "app"); const path = f.install(f.project, "app");
    const globalData = f.data(f.global, "app"), projectData = f.data(f.project, "app"), otherData = f.data(f.other, "app");
    const plan = planExtensionUninstall(f.context("app", path));
    assert.deepEqual(plan.dataDirectories.map(item => [item.path, item.shared]), [[projectData, true]]);
    await assert.rejects(f.remove("app", path, [globalData]), /limited/);
    await assert.rejects(f.remove("app", path, [otherData]), /limited/);
    assert.ok(existsSync(path));
    await f.remove("app", path, [projectData]);
    assert.equal(existsSync(projectData), false); assert.ok(existsSync(globalData)); assert.ok(existsSync(otherData));
  } finally { f.close(); }
});

test("a project copy shares project data but does not own the global copy's global data", () => {
  const f = fixture();
  try {
    const path = f.install(f.global, "plugin"); f.install(f.project, "plugin");
    const globalData = f.data(f.global, "plugin"), projectData = f.data(f.project, "plugin");
    const plan = planExtensionUninstall(f.context("plugin", path));
    assert.deepEqual(plan.dataDirectories.map(item => [item.path, item.shared]), [[globalData, false], [projectData, true]]);
  } finally { f.close(); }
});

test("refresh failure restores the package and selected global and project data before restarting", async () => {
  const f = fixture();
  try {
    const path = f.install(f.global, "plugin"), directories = [f.global, f.project, f.other].map(owner => f.data(owner, "plugin"));
    const events: string[] = [];
    setExtensionLifecycleCoordinator({ stop: async () => { events.push("stop"); }, refresh: async () => {
      for (const directory of directories) assert.equal(existsSync(directory), false);
      assert.equal(existsSync(path), false);
      mkdirSync(directories[0]!, { recursive: true }); writeFileSync(join(directories[0]!, "record"), "failed refresh");
      throw new Error("refresh failure");
    }, restore: async () => {
      assert.ok(existsSync(path));
      for (let index = 0; index < directories.length; index++) assert.equal(readFileSync(join(directories[index]!, "record"), "utf8"), [f.global, f.project, f.other][index]);
      events.push("restore");
    } });
    await assert.rejects(f.remove("plugin", path, directories), /refresh failure/);
    assert.deepEqual(events, ["stop", "stop", "restore"]);
  } finally { f.close(); }
});

test("system installs, another namespace, a stale identity and junctions cannot redirect data deletion", async () => {
  const f = fixture();
  try {
    const path = f.install(f.project, "plugin"), data = f.data(f.project, "plugin");
    const context = f.context("plugin", path);
    assert.throws(() => planExtensionUninstall({ ...context, targetPath: join(f.root, "resources", "extensions", "sample") }), /Only installed/);
    assert.throws(() => planExtensionUninstall({ ...context, kind: "app" }), /Only installed/);
    await assert.rejects(uninstallExtension({ ...context, resourceId: "changed", scope: "project", deleteDataPaths: [data] }),
      error => error instanceof ExtensionUninstallConflictError && error.statusCode === 409);
    await assert.rejects(f.remove("plugin", path, [join(data, "record")]), /limited/);
    rmSync(data, { recursive: true }); symlinkSync(f.other, data, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => planExtensionUninstall(context),
      error => error instanceof ExtensionUninstallRequestError && error.statusCode === 403 && !error.message.includes(f.project));
    assert.ok(existsSync(path)); assert.ok(existsSync(f.other)); assert.deepEqual(f.events, []);
  } finally { f.close(); }
});

test("a linked .pi/data parent and linked installation root are rejected", () => {
  const f = fixture();
  try {
    const path = f.install(f.project, "plugin");
    symlinkSync(f.other, join(f.project, ".pi", "data"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => planExtensionUninstall(f.context("plugin", path)),
      error => error instanceof ExtensionUninstallRequestError && error.statusCode === 403);
    rmSync(join(f.project, ".pi", "data"));
    const linked = join(f.project, ".pi", "apps"); symlinkSync(f.other, linked, process.platform === "win32" ? "junction" : "dir");
    mkdirSync(join(f.other, "sample"));
    assert.throws(() => planExtensionUninstall(f.context("app", join(linked, "sample"))),
      error => error instanceof ExtensionUninstallRequestError && error.statusCode === 403);
  } finally { f.close(); }
});

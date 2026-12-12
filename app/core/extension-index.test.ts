import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { discoverIndexedExtensionResources, indexedExtensionResources, findExtensionResource } from "./extension-index.ts";
import { findAppPackage } from "./apps/registry.ts";

test("incompatible plugins keep their settings, do not block siblings and recover on replacement", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-compatible-")), agentDir = join(cwd, "agent");
  const options = { cwd, agentDir, kind: "plugin" as const };
  const folder = join(cwd, ".pi/extensions/example");
  const requirement = (minPinoryVersion: string) => writeFileSync(join(folder, "pinory-package.json"), JSON.stringify({
    schemaVersion: 2, kind: "plugin", id: "test/example", version: "1.0.0", name: "Example", extensionId: "example", entry: "plugin.json",
    requirements: { version: 1, minPinoryVersion, environments: [{ modes: ["host-unrestricted"], platforms: ["linux"] }] },
  }));
  try {
    for (const id of ["example", "sibling"]) {
      const dir = join(cwd, ".pi/extensions", id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "plugin.json"), JSON.stringify({ id }));
      writeFileSync(join(dir, "index.ts"), "throw Error('must not execute')");
    }
    writeFileSync(join(cwd, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { example: { enabled: true }, sibling: { enabled: true } } } }));
    requirement("999.0.0");
    const visible = discoverIndexedExtensionResources(options);
    assert.ok(visible.some(item => item.manifest.id === "sibling"));
    assert.ok(!visible.some(item => item.manifest.id === "example"));
    assert.match(findExtensionResource({ ...options, id: "example", includeDisabled: true })?.compatibilityError ?? "", /999\.0\.0/);
    requirement("1.0.0");
    assert.equal(findExtensionResource({ ...options, id: "example" })?.enabled, true);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test("parsed extension index observes disabling, broken shadows, replacement and asset repair immediately", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-index-")), agent = join(root, "agent"), a = join(root, "a"), b = join(root, "b");
  const global = join(agent, "extensions", "fixture"), local = join(a, ".pi", "extensions", "fixture");
  const get = (cwd = a) => indexedExtensionResources(cwd, agent, "plugin").get("fixture");
  try {
    mkdirSync(global, { recursive: true }); mkdirSync(join(a, ".pi"), { recursive: true }); mkdirSync(b);
    writeFileSync(join(global, "plugin.json"), JSON.stringify({ id: "fixture", name: "Global" }));
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ plugins: { entries: { fixture: { enabled: true } } } }));
    assert.equal(get()?.manifest.name, "Global");
    assert.equal(indexedExtensionResources(a, agent, "plugin"), indexedExtensionResources(a, agent, "plugin"));
    mkdirSync(local, { recursive: true }); writeFileSync(join(local, "plugin.json"), "{broken");
    assert.ok(get()?.error); assert.equal(get()?.scope, "project"); assert.equal(get(b)?.manifest.name, "Global");
    writeFileSync(join(local, "plugin.json"), JSON.stringify({ id: "fixture", name: "Project" }));
    assert.equal(get()?.manifest.name, "Project");
    writeFileSync(join(a, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { fixture: { enabled: false } } } }));
    assert.equal(get()?.enabled, false); assert.equal(get(b)?.enabled, true);
    rmSync(local, { recursive: true }); assert.equal(get()?.scope, "global");
    const app = join(a, ".pi/apps/asset-test"); mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "app.json"), JSON.stringify({ id: "asset-test", apps: [{ id: "main", label: "Asset", connection: "page", entry: "ui/index.html", instanceScope: "project" }] }));
    const getApp = () => indexedExtensionResources(a, agent, "app").get("asset-test");
    assert.ok(getApp()?.error);
    mkdirSync(join(app, "ui")); writeFileSync(join(app, "ui/index.html"), "<html>OK</html>");
    assert.equal(getApp()?.error, undefined);
    rmSync(join(app, "ui/index.html")); assert.ok(getApp()?.error);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("known-ID lookup checks identities without scanning unrelated declared assets", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-index-target-")), agent = join(root, "agent"), project = join(root, "project");
  const apps = join(project, ".pi/apps"), target = join(apps, "a"), other = join(apps, "z");
  for (const [folder, id] of [[target, "target"], [other, "other"]]) {
    mkdirSync(join(folder, "ui"), { recursive: true });
    writeFileSync(join(folder, "ui/index.html"), "<html>OK</html>");
    writeFileSync(join(folder, "app.json"), JSON.stringify({ id, apps: [{ id: "main", label: id, connection: "page", entry: "ui/index.html", instanceScope: "project" }] }));
  }
  const get = () => findExtensionResource({ cwd: project, agentDir: agent, kind: "app", id: "target", includeDisabled: true });
  let unrelatedAssets = 0, manifestReads = 0;
  const originalStat = fs.lstatSync, originalRead = fs.readFileSync;
  try {
    assert.equal(get()?.path, target);
    t.mock.method(fs, "lstatSync", (file: Parameters<typeof fs.lstatSync>[0], ...args: unknown[]) => {
      if (String(file).startsWith(join(other, "ui"))) unrelatedAssets++;
      return (originalStat as Function)(file, ...args);
    });
    t.mock.method(fs, "readFileSync", (file: Parameters<typeof fs.readFileSync>[0], ...args: unknown[]) => {
      if (String(file).endsWith("app.json")) manifestReads++;
      return (originalRead as Function)(file, ...args);
    });
    syncBuiltinESMExports();
    for (let index = 0; index < 10; index++) assert.equal(get()?.path, target);
    assert.equal(unrelatedAssets, 0); assert.equal(manifestReads, 0);
    const manifest = JSON.parse(originalRead(join(other, "app.json"), "utf8")); manifest.id = "target";
    writeFileSync(join(other, "app.json"), JSON.stringify(manifest));
    assert.equal(get()?.path, other, "an external identity edit immediately creates the higher-priority override");
    assert.ok(manifestReads > 0);
  } finally {
    t.mock.restoreAll(); syncBuiltinESMExports();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the live index reuses unchanged manifests and resolves renamed packages with current settings", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-index-reuse-")), agent = join(root, "agent"), project = join(root, "project");
  const apps = join(project, ".pi/apps");
  const write = (folder: string, id: string, name: string) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "app.json"), JSON.stringify({ id, name, apps: [{ id: "main", label: name, connection: "page", entry: "index.html", instanceScope: "project" }] }));
    writeFileSync(join(folder, "index.html"), "<html>OK</html>");
  };
  try {
    write(join(agent, "apps/global-folder"), "stable-id", "Global");
    const folder = join(apps, "renamed-folder");
    write(folder, "stable-id", "Project");
    write(join(apps, "other"), "other", "Other");
    const get = () => findExtensionResource({ cwd: project, agentDir: agent, kind: "app", id: "stable-id", includeDisabled: true })!;
    const first = get();
    assert.equal(findAppPackage(project, "stable-id", agent).path, folder);
    writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ apps: { entries: { "stable-id": { enabled: false } } } }));
    assert.equal(get().enabled, false);
    assert.equal(get().manifest, first.manifest, "settings changes do not parse manifests again");
    write(join(apps, "other"), "other", "Other changed");
    assert.equal(get().manifest, first.manifest, "a sibling change only reparses the sibling");
    writeFileSync(join(folder, "app.json"), JSON.stringify({ id: "stable-id", apps: [{ id: "broken" }] }));
    assert.ok(findAppPackage(project, "stable-id", agent).error, "invalid higher layer must not fall back to global");
    rmSync(folder, { recursive: true });
    assert.equal(findAppPackage(project, "stable-id", agent).scope, "global");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("indexed discovery matches selection rules, reuses parsed manifests, and keeps edits live", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-index-discovery-")), agent = join(root, "agent"), project = join(root, "project");
  const global = join(agent, "extensions", "shared"), local = join(project, ".pi/extensions/shared");
  try {
    mkdirSync(global, { recursive: true }); mkdirSync(local, { recursive: true });
    writeFileSync(join(global, "plugin.json"), JSON.stringify({ id: "shared", name: "Global" }));
    writeFileSync(join(local, "plugin.json"), JSON.stringify({ id: "shared", name: "Project" }));
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ plugins: { entries: { shared: { enabled: true } } } }));
    writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { shared: { enabled: false } } } }));

    const selected = () => discoverIndexedExtensionResources({ cwd: project, agentDir: agent }).find(resource => resource.manifest.id === "shared");
    const all = () => discoverIndexedExtensionResources({ cwd: project, agentDir: agent, includeDisabled: true }).find(resource => resource.manifest.id === "shared");
    assert.equal(selected(), undefined);
    assert.equal(all()?.manifest.name, "Project");

    const originalRead = fs.readFileSync;
    let manifestReads = 0;
    t.mock.method(fs, "readFileSync", (file: Parameters<typeof fs.readFileSync>[0], ...args: unknown[]) => {
      if (String(file) === join(local, "plugin.json")) manifestReads++;
      return (originalRead as Function)(file, ...args);
    });
    syncBuiltinESMExports();
    assert.equal(selected(), undefined);
    assert.equal(all()?.manifest.name, "Project");
    assert.equal(manifestReads, 0, "unchanged package metadata is reused after its file signatures pass");

    writeFileSync(join(project, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { shared: { enabled: true } } } }));
    assert.equal(selected()?.enabled, true);
    writeFileSync(join(local, "plugin.json"), JSON.stringify({ id: "shared", name: "Updated" }));
    assert.equal(selected()?.manifest.name, "Updated");
    assert.ok(manifestReads > 0, "a changed manifest is reparsed before it is returned");

    writeFileSync(join(local, "plugin.json"), "{broken");
    assert.throws(() => discoverIndexedExtensionResources({ cwd: project, agentDir: agent }), /invalid|manifest|json/i);
    assert.ok(discoverIndexedExtensionResources({ cwd: project, agentDir: agent, tolerateInvalid: true, includeDisabled: true })
      .find(resource => resource.manifest.id === "shared")?.error);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

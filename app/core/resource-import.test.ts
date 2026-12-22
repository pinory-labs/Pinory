import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyResourceImport, previewResourceImport, readResourceOrigin, ResourceImportValidationError } from "./resource-import.ts";
import { resolveAgentSkillFiles } from "./agent-skill-resources.ts";
import { installedPackageIdentity } from "./project-storage-packages.ts";
import { indexedExtensionResources } from "./extension-index.ts";
import { planExtensionUninstall } from "./extension-uninstall.ts";
import { PluginTransactionError } from "./plugin-transaction.ts";

for (const kind of ["plugin", "app"] as const) {
  test(`${kind} rejects invalid tool inputs in preview and before replacing an existing installation`, async t => {
    const root = mkdtempSync(join(tmpdir(), "pinory-import-input-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const projectDir = join(root, "project"), sourcePath = join(root, "source");
    mkdirSync(projectDir); mkdirSync(sourcePath);
    const options = { projectDir, sourcePath, kind, scope: "project" as const, overwrite: true };
    const write = (broken: boolean) => writeFileSync(join(sourcePath, `${kind}.json`), JSON.stringify({
      id: "sample", name: "Sample", version: broken ? "2" : "1",
      ...(kind === "app" && { apps: [{ id: "main", label: "Sample", entry: "ui.html", instanceScope: "project", connection: "page" }] }),
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp",
        tools: [{ name: "report_issue", inputSchema: { type: "object", additionalProperties: false,
          properties: broken ? {} : { title: { type: "string" } }, required: ["title"] } }] } } },
    }));
    writeFileSync(join(sourcePath, "ui.html"), "<html></html>");
    write(true);
    const invalid = (err: unknown) => err instanceof ResourceImportValidationError && /report_issue.*title/.test(err.message);
    assert.throws(() => previewResourceImport(options), invalid);
    write(false);
    const installed = await applyResourceImport(options);
    let scans = 0, stopped = false;
    await assert.rejects(applyResourceImport({ ...options, validateSource() { if (++scans === 2) write(true); },
      stopResources() { stopped = true; } }), (err: unknown) =>
      err instanceof PluginTransactionError && !err.transaction.replaced && invalid(err.cause));
    assert.equal(stopped, false);
    assert.equal(JSON.parse(readFileSync(join(installed.preview.targetPath, `${kind}.json`), "utf8")).version, "1");
  });

  test(`${kind} imports retain validation, lifecycle and rollback without an installer extension`, async t => {
    const root = mkdtempSync(join(tmpdir(), "pinory-resource-import-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const projectDir = join(root, "project"), sourcePath = join(root, "source");
    mkdirSync(projectDir); mkdirSync(sourcePath);
    const events: string[] = [];
    let failRefresh = false;
    const install = async (version: number, dataScopes = ["project"]) => {
      writeFileSync(join(sourcePath, `${kind}.json`), JSON.stringify({ id: "sample", name: "Sample", version: String(version), dataScopes,
        ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost/mcp" } } }, apps: [{ id: "main", label: "Sample", entry: "ui.html", instanceScope: "project", server: "main", resourceUri: "ui://fixture/main.html" }] } : {}) }));
      writeFileSync(join(sourcePath, "ui.html"), "<html></html>");
      return applyResourceImport({ projectDir, kind, scope: "project", sourcePath, overwrite: true,
        stopResources: async item => { events.push(`stop:${item.kind}`); },
        refresh: async item => { events.push(`refresh:${item.kind}`); if (failRefresh) throw new Error("refresh failed"); },
        restoreAfterRollback: async item => { events.push(`restore:${item.kind}`); }
      });
    };
    const installed = await install(1);
    assert.ok(existsSync(installed.preview.targetPath));
    assert.equal(installed.preview.targetPath, join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", "sample"));
    if (process.platform !== "win32") {
      assert.equal(statSync(installed.preview.targetPath).mode & 0o777, 0o755);
      assert.equal(statSync(join(installed.preview.targetPath, `${kind}.json`)).mode & 0o777, 0o644);
    }
    const eventsBeforeValidation = events.length;
    await assert.rejects(install(2, ["global"]), /data scope/);
    assert.equal(events.length, eventsBeforeValidation);
    failRefresh = true;
    await assert.rejects(install(2), /refresh failed/);
    assert.equal(JSON.parse(readFileSync(join(installed.preview.targetPath, `${kind}.json`), "utf8")).version, "1");
    assert.deepEqual(events, [`stop:${kind}`, `refresh:${kind}`, `stop:${kind}`, `refresh:${kind}`, `stop:${kind}`, `restore:${kind}`]);
  });
}

test("Skill imports preserve references and scripts and require explicit overwrite", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, "project"), sourcePath = join(root, "source");
  mkdirSync(projectDir); mkdirSync(join(sourcePath, "references"), { recursive: true }); mkdirSync(join(sourcePath, "scripts"));
  writeFileSync(join(sourcePath, "SKILL.md"), "---\nname: sample-skill\ndescription: Example\n---\nRead references/guide.md\n");
  writeFileSync(join(sourcePath, "references", "guide.md"), "full guide");
  writeFileSync(join(sourcePath, "scripts", "run.mjs"), "console.log('sample');");
  const options = { projectDir, kind: "skill" as const, scope: "project" as const, sourcePath, overwrite: false };
  const preview = previewResourceImport(options);
  assert.equal(preview.exists, false);
  const installed = await applyResourceImport(options);
  assert.equal(readFileSync(join(installed.preview.targetPath, "references", "guide.md"), "utf8"), "full guide");
  assert.equal(readFileSync(join(installed.preview.targetPath, "scripts", "run.mjs"), "utf8"), "console.log('sample');");
  await assert.rejects(applyResourceImport(options), /目标已存在/);
});

test("a standalone Skill cannot bypass the version contract on import or discovery", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-skill-version-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, "project"), sourcePath = join(projectDir, ".pi", "skills", "future-skill");
  mkdirSync(sourcePath, { recursive: true });
  writeFileSync(join(sourcePath, "SKILL.md"), "---\nname: future-skill\ndescription: Example\n---\nTest\n");
  const discover = async () => (await resolveAgentSkillFiles(projectDir, join(root, "agent"), {
    installed: [], selected: [], documents: { global: {}, project: {} },
  })).some(entry => entry.skill.name === "future-skill");
  assert.equal(await discover(), true);
  writeFileSync(join(sourcePath, "pinory-package.json"), JSON.stringify({
    schemaVersion: 2, extensionId: "future-skill", id: "example/future-skill", kind: "skill",
    name: "Future", version: "1.0.0", entry: "SKILL.md",
    requirements: { version: 1, minPinoryVersion: "99.0.0", environments: [{ modes: ["host-unrestricted"], platforms: ["linux"] }] },
  }));
  const options = { projectDir, sourcePath, kind: "skill" as const, scope: "project" as const };
  assert.throws(() => previewResourceImport(options), /99\.0\.0/);
  assert.throws(() => previewResourceImport({ ...options, sourcePath: join(sourcePath, "SKILL.md") }), /99\.0\.0/);
  assert.equal(await discover(), false);
});

test("installed packages from a private NAS umask remain readable to isolated Workers", async t => {
  if (process.platform === "win32") return;
  const root = mkdtempSync(join(tmpdir(), "pinory-private-package-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, "project"), sourcePath = join(root, "source");
  mkdirSync(projectDir); mkdirSync(join(sourcePath, "runtime"), { recursive: true });
  writeFileSync(join(sourcePath, "plugin.json"), JSON.stringify({ id: "private", name: "Private", dataScopes: ["project"] }));
  writeFileSync(join(sourcePath, "runtime", "entry.mjs"), "export default 1;", { mode: 0o700 });
  chmodSync(sourcePath, 0o700); chmodSync(join(sourcePath, "runtime"), 0o700);
  const installed = await applyResourceImport({ projectDir, kind: "plugin", scope: "project", sourcePath, overwrite: false });
  assert.equal(statSync(installed.preview.targetPath).mode & 0o777, 0o755);
  assert.equal(statSync(join(installed.preview.targetPath, "runtime")).mode & 0o777, 0o755);
  assert.equal(statSync(join(installed.preview.targetPath, "runtime", "entry.mjs")).mode & 0o777, 0o755);
});

test("upstream static manifest conversion remains part of ordinary import", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-manifest-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, "project"), sourcePath = join(root, "source");
  mkdirSync(projectDir); mkdirSync(sourcePath);
  writeFileSync(join(sourcePath, "openclaw.plugin.json"), JSON.stringify({ id: "sample", name: "Sample", dataScopes: ["project"], runtimeEntries: ["index.ts"] }));
  writeFileSync(join(sourcePath, "index.ts"), "throw new Error('import must not execute package code');");
  const options = { projectDir, kind: "plugin" as const, scope: "project" as const, sourcePath, overwrite: false };
  assert.equal(previewResourceImport(options).openClawMigration, true);
  const installed = await applyResourceImport(options);
  const manifest = JSON.parse(readFileSync(join(installed.preview.targetPath, "plugin.json"), "utf8"));
  assert.equal(manifest.id, "sample");
  assert.deepEqual(manifest.runtimeEntries, ["index.ts"]);
  assert.equal(existsSync(join(installed.preview.targetPath, "openclaw.plugin.json")), false);
});

test("changed package identity cannot redirect an authorized installation or activate under the old directory", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-import-identity-")), projectDir = join(root, "project"), sourcePath = join(projectDir, "source");
  mkdirSync(sourcePath, { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = join(sourcePath, "plugin.json");
  writeFileSync(manifest, JSON.stringify({ id: "original", name: "Original" }));
  const options = { projectDir, sourcePath, kind: "plugin" as const, scope: "project" as const, overwrite: true };
  let scans = 0, stopped = false;
  await assert.rejects(applyResourceImport({ ...options,
    validateSource() { if (++scans === 2) writeFileSync(manifest, JSON.stringify({ id: "changed", name: "Changed" })); },
    stopResources() { stopped = true; }
  }), /身份/);
  assert.equal(stopped, false);
  assert.equal(existsSync(join(projectDir, ".pi/extensions/original")), false);
  await assert.rejects(applyResourceImport({ ...options, expectedTargetPath: join(projectDir, ".pi/extensions/original") }), /身份/);
  assert.equal(existsSync(join(projectDir, ".pi/extensions/changed")), false);
});

test("two market sources and a local plugin share a declared ID without sharing upgrades", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-install-origin-"));
  const projectDir = join(root, "project"), sourcePath = join(root, "package");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(projectDir);
  mkdirSync(sourcePath);
  writeFileSync(join(sourcePath, "plugin.json"), JSON.stringify({ id: "source-example", name: "Source Example" }));
  writeFileSync(join(sourcePath, ".pinory-origin.json"), JSON.stringify({ marketId: "forged" }));
  const options = { projectDir, sourcePath, kind: "plugin" as const, scope: "project" as const, overwrite: true };
  const origin = { marketId: "first", marketUrl: "https://first.example", publisherId: "owner",
    packageId: "original", version: "1.0.0", sha256: "a".repeat(64) };
  const alternate = { ...origin, marketId: "another", marketUrl: "https://another.example" };
  const races = await Promise.allSettled([
    applyResourceImport({ ...options, managedOrigin: origin }),
    applyResourceImport({ ...options, managedOrigin: alternate }),
  ]);
  assert.equal(races.filter(result => result.status === "fulfilled").length, 2);
  const target = previewResourceImport({ ...options, managedOrigin: origin }).targetPath;
  const other = previewResourceImport({ ...options, managedOrigin: alternate }).targetPath;
  const installed = readResourceOrigin(target)!;
  assert.deepEqual(installed, origin);
  const local = await applyResourceImport(options);
  assert.equal(readResourceOrigin(local.preview.targetPath), undefined);
  assert.equal(new Set([target, other, local.preview.targetPath]).size, 3);
  await assert.rejects(applyResourceImport({ ...options, expectedTargetPath: target }), /身份/);
  const updated = { ...installed, version: "2.0.0", sha256: "b".repeat(64) };
  await applyResourceImport({ ...options, managedOrigin: updated });
  assert.deepEqual(readResourceOrigin(target), updated);
  assert.deepEqual(readResourceOrigin(other), alternate);
  const plugins = indexedExtensionResources(projectDir, join(root, "agent"), "plugin");
  for (const path of [target, other, local.preview.targetPath]) {
    const key = installedPackageIdentity(path, "plugin").id;
    assert.equal(plugins.get(key)?.path, path);
  }
});

test("project, global and built-in apps share one local identity alongside a separate store installation", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-app-identity-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, "project"), sourcePath = join(root, "source"), agentDir = join(root, "agent");
  mkdirSync(projectDir); mkdirSync(sourcePath); mkdirSync(agentDir);
  const manifest = { id: "pinory-browser", name: "Browser", apps: [{ id: "main", label: "Browser", entry: "index.html", connection: "page", instanceScope: "project" }] };
  const current = () => indexedExtensionResources(projectDir, agentDir, "app").get(manifest.id);
  assert.equal(current()?.scope, "system");
  const globalDir = join(agentDir, "apps", manifest.id);
  mkdirSync(globalDir, { recursive: true });
  writeFileSync(join(globalDir, "app.json"), JSON.stringify(manifest));
  writeFileSync(join(globalDir, "index.html"), "Global");
  assert.equal(current()?.scope, "global");
  writeFileSync(join(sourcePath, "app.json"), JSON.stringify(manifest));
  writeFileSync(join(sourcePath, "index.html"), "Local");
  const options = { projectDir, sourcePath, kind: "app" as const, scope: "project" as const, overwrite: false };
  const managedOrigin = { marketId: "store", marketUrl: "https://example.org", publisherId: "publisher",
    packageId: "store-browser", version: "1.0.0", sha256: "a".repeat(64) };
  const local = (await applyResourceImport(options)).preview;
  assert.equal(local.id, manifest.id);
  assert.equal(current()?.path, local.targetPath);
  writeFileSync(join(sourcePath, "index.html"), "Store");
  const store = (await applyResourceImport({ ...options, managedOrigin })).preview;
  assert.notEqual(store.id, local.id);
  assert.equal(JSON.parse(readFileSync(join(store.targetPath, "app.json"), "utf8")).id, manifest.id);
  writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ apps: { entries: { [manifest.id]: { enabled: false } } } }));
  const resources = indexedExtensionResources(projectDir, agentDir, "app");
  assert.equal(resources.get(local.id)?.enabled, false);
  assert.equal(resources.get(store.id)?.enabled, true);
  assert.equal(resources.get(store.id)?.path, store.targetPath);
  const plan = planExtensionUninstall({ projectDir, agentDir, kind: "app", targetPath: store.targetPath, projects: [{ path: projectDir }] });
  assert.equal(plan.resourceId, store.id);
  assert.equal(readFileSync(join(local.targetPath, "index.html"), "utf8"), "Local");
  await assert.rejects(applyResourceImport({ ...options, managedOrigin }), /确认覆盖/);
  assert.equal(previewResourceImport({ ...options, managedOrigin: { ...managedOrigin, version: "2.0.0" } }).id, store.id);
  assert.notEqual(previewResourceImport({ ...options, managedOrigin: { ...managedOrigin, publisherId: "other" } }).id, store.id);
  rmSync(join(projectDir, ".pi", "settings.json"));
  rmSync(join(projectDir, ".pi", "apps", manifest.id), { recursive: true });
  assert.equal(current()?.scope, "global");
  rmSync(globalDir, { recursive: true });
  assert.equal(current()?.scope, "system");
  assert.equal(indexedExtensionResources(projectDir, agentDir, "app").get(store.id)?.path, store.targetPath);
});

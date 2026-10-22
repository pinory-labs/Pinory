import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { discoverPluginResources } from "./plugin-discovery.ts";
import { discoverExtensionResources } from "./extension-discovery.ts";

test("discovers plugins in a stable name order within each scope", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-plugin-order-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "project");

  try {
    for (const path of [
      join(agentDir, "extensions", "zeta"),
      join(agentDir, "extensions", "Alpha"),
      join(cwd, ".pi", "extensions", "gamma"),
      join(cwd, ".pi", "extensions", "Beta")
    ]) mkdirSync(path, { recursive: true });

    const resources = discoverPluginResources({ cwd, agentDir, includeDisabled: true });
    assert.deepEqual(resources.filter((item) => item.scope === "global").map((item) => basename(item.path)), ["Alpha", "zeta"]);
    assert.deepEqual(resources.filter((item) => item.scope === "project").map((item) => basename(item.path)), ["Beta", "gamma"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fresh discovery preserves manifest IDs, project shadowing and live enablement without inheriting global-only configuration", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-plugin-snapshot-"));
  const agentDir = join(root, "agent"), cwd = join(root, "project");
  const global = join(agentDir, "extensions", "renamed-global"), project = join(cwd, ".pi/extensions/renamed-project");
  const settings = join(cwd, ".pi/settings.json");
  try {
    mkdirSync(global, { recursive: true }); mkdirSync(project, { recursive: true });
    writeFileSync(join(global, "plugin.json"), JSON.stringify({ id: "shared", version: "global" }));
    writeFileSync(join(project, "plugin.json"), JSON.stringify({ id: "shared", version: "project" }));
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { shared: { enabled: true } } } }));
    const discover = () => discoverExtensionResources({ cwd, agentDir, kind: "plugin", includeDisabled: true }).find(item => item.manifest.id === "shared")!;
    assert.equal(discover().path, project);
    assert.equal(discover().enabled, false, "Project installations require their own enablement");
    writeFileSync(settings, JSON.stringify({ plugins: { entries: { shared: { enabled: true } } } }));
    assert.equal(discover().enabled, true);
    writeFileSync(join(project, "plugin.json"), JSON.stringify({ id: "shared", version: "updated" }));
    assert.equal(discover().manifest.version, "updated");
    writeFileSync(settings, JSON.stringify({ plugins: { entries: { shared: { enabled: false } } } }));
    assert.equal(discover().enabled, false);
    assert.equal(discoverPluginResources({ cwd, agentDir }).some(item => item.path === project || item.path === global), false);
    rmSync(project, { recursive: true });
    assert.equal(discover().path, global);
    assert.equal(discover().enabled, false, "A project disablement also overrides a global installation");
    writeFileSync(settings, "{}");
    assert.equal(discover().enabled, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("tolerated invalid project resources and settings stay disabled and never expose their global fallback", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-plugin-invalid-snapshot-"));
  const agentDir = join(root, "agent"), cwd = join(root, "project");
  const global = join(agentDir, "extensions/shared"), project = join(cwd, ".pi/extensions/shared");
  try {
    mkdirSync(global, { recursive: true }); mkdirSync(project, { recursive: true });
    writeFileSync(join(global, "plugin.json"), JSON.stringify({ id: "shared" }));
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { shared: { enabled: true } } } }));
    const options = { cwd, agentDir, kind: "plugin" as const, includeDisabled: true, tolerateInvalid: true };
    writeFileSync(join(project, "plugin.json"), JSON.stringify({ id: "shared", runtime: {} }));
    let selected = discoverExtensionResources(options).find(item => item.manifest.id === "shared")!;
    assert.equal(selected.path, project); assert.equal(selected.enabled, false); assert.ok(selected.error);
    assert.throws(() => discoverExtensionResources({ ...options, tolerateInvalid: false }));
    assert.ok(discoverExtensionResources({ cwd, agentDir, kind: "app" }).every(item => item.kind === "app"));
    writeFileSync(join(project, "plugin.json"), JSON.stringify({ id: "shared", version: "valid" }));
    writeFileSync(join(cwd, ".pi/settings.json"), "[]");
    selected = discoverExtensionResources(options).find(item => item.manifest.id === "shared")!;
    assert.equal(selected.path, project); assert.equal(selected.manifest.version, "valid");
    assert.equal(selected.enabled, false); assert.match(selected.error!, /Settings must contain/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

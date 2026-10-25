import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { indexedExtensionResources } from "./extension-index.ts";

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

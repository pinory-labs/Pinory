import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findEnabledExtensionUiPanel, extensionUiPanelMediaType, resolveExtensionUiPanelMedia } from "./extension-ui-panels.ts";
import { resolveExtensionPanelEntry, resolveExtensionPanelAsset } from "./extension-assets.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import { discoverApps } from "./apps/registry.ts";

function makePlugin(root: string, id: string, manifest: Record<string, unknown>): string {
  const pluginDir = join(root, id);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ id, ...manifest }), "utf8");
  return pluginDir;
}

test("parses, deduplicates, and orders right-side plugin panels", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-panel-manifest-"));
  try {
    writeFileSync(join(root, "plugin.json"), JSON.stringify({
      id: "demo",
      uiPanels: [
        { placement: "right", id: "z", label: "Z", entry: "z.html", order: 20 },
        { placement: "left", id: "ignored", label: "Ignored", entry: "x.html" },
        { placement: "right", id: "a", label: "A", entry: "a.html", order: 10 },
        { placement: "right", id: "a", label: "Duplicate", entry: "duplicate.html", order: 1 },
        { placement: "right", id: "invalid", label: "", entry: "x.html" }
      ]
    }), "utf8");
    assert.deepEqual(readPluginManifest(root).uiPanels.map((panel) => panel.id), ["a", "z"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reads Pinory runtime entries from the manifest without loading them", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-panel-runtime-"));
  try {
    writeFileSync(join(root, "plugin.json"), JSON.stringify({
      id: "pinory-demo", runtimeEntries: ["first.mjs", "second.mjs"]
    }), "utf8");
    writeFileSync(join(root, "first.mjs"), "throw new Error('must stay lazy')", "utf8");
    writeFileSync(join(root, "second.mjs"), "throw new Error('must stay lazy')", "utf8");
    assert.deepEqual(readPluginManifest(root).runtimeEntries, ["first.mjs", "second.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects panel entry, asset, and media path escapes", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-panel-boundary-"));
  try {
    mkdirSync(join(root, "ui"), { recursive: true });
    writeFileSync(join(root, "ui", "index.html"), "<html></html>", "utf8");
    writeFileSync(join(root, "ui", "panel.js"), "console.log('ok')", "utf8");
    assert.equal(resolveExtensionPanelEntry(root, "ui/index.html").entryPath.endsWith("index.html"), true);
    assert.equal(resolveExtensionPanelAsset(root, "ui/index.html", "panel.js").contentType, "text/javascript; charset=utf-8");
    assert.throws(() => resolveExtensionPanelEntry(root, "../outside.html"), /Invalid extension UI panel path/);
    assert.throws(() => resolveExtensionPanelAsset(root, "ui/index.html", "../../outside.js"), /Invalid extension UI panel path/);

    const projectDir = join(root, "project");
    const mediaDir = join(projectDir, ".pi", "data", "plugin.demo", "ui-panels", "browser", "session-1");
    mkdirSync(mediaDir, { recursive: true });
    writeFileSync(join(mediaDir, "shot.png"), "png", "utf8");
    assert.equal(resolveExtensionUiPanelMedia({ projectDir, extensionId: "demo", extensionKind: "plugin", panelId: "browser", sessionId: "session-1", mediaPath: "shot.png" }).contentType, "image/png");
    assert.throws(() => resolveExtensionUiPanelMedia({ projectDir, extensionId: "demo", extensionKind: "plugin", panelId: "browser", sessionId: "session-1", mediaPath: "../shot.png" }), /Invalid extension UI panel path/);
    assert.equal(extensionUiPanelMediaType("shot.txt"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a media directory junction that escapes the project", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-panel-junction-"));
  const outside = mkdtempSync(join(tmpdir(), "pinory-ui-panel-outside-"));
  try {
    const projectDir = join(root, "project");
    const mediaRoot = join(projectDir, ".pi", "data", "plugin.demo", "ui-panels", "browser");
    mkdirSync(mediaRoot, { recursive: true });
    writeFileSync(join(outside, "shot.png"), "png", "utf8");
    symlinkSync(outside, join(mediaRoot, "session-1"), "junction");
    assert.throws(() => resolveExtensionUiPanelMedia({ projectDir, extensionId: "demo", extensionKind: "plugin", panelId: "browser", sessionId: "session-1", mediaPath: "shot.png" }), /Invalid extension UI panel media root/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("only enabled plugins expose panel entries", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-panel-enabled-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const extensionsDir = join(agentDir, "extensions");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    mkdirSync(extensionsDir, { recursive: true });
    const pluginDir = makePlugin(extensionsDir, "demo", { uiPanels: [{ placement: "right", id: "browser", label: "Browser", entry: "panel.html" }] });
    writeFileSync(join(pluginDir, "panel.html"), "<html></html>", "utf8");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { demo: { enabled: true } } } }), "utf8");
    assert.equal(findEnabledExtensionUiPanel({ projectDir, agentDir, extensionId: "demo", extensionKind: "plugin", panelId: "browser" })?.panel.id, "browser");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { demo: { enabled: false } } } }), "utf8");
    assert.equal(findEnabledExtensionUiPanel({ projectDir, agentDir, extensionId: "demo", extensionKind: "plugin", panelId: "browser" }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Apps reuse auxiliary panels without sharing identity or enabled state with plugins", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-extension-panels-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const uiPanels = [{ placement: "right", id: "summary", label: "Summary", entry: "panel.html", order: 1 }];
    mkdirSync(projectDir, { recursive: true });
    const appDir = join(projectDir, ".pi", "apps", "demo");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "app.json"), JSON.stringify({ id: "demo", name: "Demo", uiPanels,
      mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Demo", entry: "main.html", server: "main", resourceUri: "ui://fixture/main.html", instanceScope: "project",   }] }));
    writeFileSync(join(appDir, "main.html"), "<html>App</html>");
    writeFileSync(join(appDir, "panel.html"), "<html>App panel</html>");
    const pluginDir = makePlugin(join(projectDir, ".pi", "extensions"), "demo", { uiPanels });
    writeFileSync(join(pluginDir, "panel.html"), "<html>Plugin panel</html>");
    const settings = { plugins: { entries: { demo: { enabled: true } } }, apps: { entries: { demo: { enabled: true } } } };
    writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify(settings));
    const context = { projectDir, agentDir, extensionId: "demo", panelId: "summary" };
    assert.equal(findEnabledExtensionUiPanel({ ...context, extensionKind: "app" })?.resource.path, appDir);
    assert.equal(findEnabledExtensionUiPanel({ ...context, extensionKind: "plugin" })?.resource.path, pluginDir);
    assert.equal(discoverApps(projectDir, agentDir).find(app => app.packageId === "demo")?.uiPanels[0]?.id, "summary");
    settings.apps.entries.demo.enabled = false;
    writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify(settings));
    assert.equal(findEnabledExtensionUiPanel({ ...context, extensionKind: "app" }), undefined);
    assert.ok(findEnabledExtensionUiPanel({ ...context, extensionKind: "plugin" }));

    for (const kind of ["plugin", "app"] as const) {
      const mediaDir = join(projectDir, ".pi", "data", `${kind}.demo`, "ui-panels", "summary", "session-1");
      mkdirSync(mediaDir, { recursive: true });
      writeFileSync(join(mediaDir, "shot.png"), kind);
      assert.equal(resolveExtensionUiPanelMedia({ ...context, extensionKind: kind, sessionId: "session-1", mediaPath: "shot.png" }).filePath, join(mediaDir, "shot.png"));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

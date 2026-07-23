import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findEnabledPluginUiPanel, pluginUiPanelMediaType, resolvePluginUiPanelAsset, resolvePluginUiPanelEntry, resolvePluginUiPanelHostedMedia, resolvePluginUiPanelMedia } from "./plugin-ui-panels.ts";
import { readPluginManifest } from "./plugin-manifest.ts";

function makePlugin(root: string, id: string, manifest: Record<string, unknown>): string {
  const pluginDir = join(root, id);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, "plugin.json"), JSON.stringify({ id, ...manifest }), "utf8");
  return pluginDir;
}

test("parses, deduplicates, and orders right-side plugin panels", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-panel-manifest-"));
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

test("reads OpenClaw runtime entries from package metadata without loading them", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-panel-openclaw-"));
  try {
    writeFileSync(join(root, "openclaw.plugin.json"), JSON.stringify({ id: "openclaw-demo" }), "utf8");
    writeFileSync(join(root, "package.json"), JSON.stringify({
      openclaw: { extensions: ["first.mjs", "second.mjs"] }
    }), "utf8");
    writeFileSync(join(root, "first.mjs"), "throw new Error('must stay lazy')", "utf8");
    writeFileSync(join(root, "second.mjs"), "throw new Error('must stay lazy')", "utf8");
    assert.deepEqual(readPluginManifest(root).runtimeEntries, ["first.mjs", "second.mjs"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects panel entry, asset, and media path escapes", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-panel-boundary-"));
  try {
    mkdirSync(join(root, "ui"), { recursive: true });
    writeFileSync(join(root, "ui", "index.html"), "<html></html>", "utf8");
    writeFileSync(join(root, "ui", "panel.js"), "console.log('ok')", "utf8");
    assert.equal(resolvePluginUiPanelEntry(root, "ui/index.html").entryPath.endsWith("index.html"), true);
    assert.equal(resolvePluginUiPanelAsset(root, "ui/index.html", "panel.js").contentType, "text/javascript; charset=utf-8");
    assert.throws(() => resolvePluginUiPanelEntry(root, "../outside.html"), /Invalid plugin UI panel path/);
    assert.throws(() => resolvePluginUiPanelAsset(root, "ui/index.html", "../../outside.js"), /Invalid plugin UI panel path/);

    const projectDir = join(root, "project");
    const mediaDir = join(projectDir, ".pi", "data", "demo", "ui-panels", "browser", "session-1");
    mkdirSync(mediaDir, { recursive: true });
    writeFileSync(join(mediaDir, "shot.png"), "png", "utf8");
    assert.equal(resolvePluginUiPanelMedia({ projectDir, pluginId: "demo", panelId: "browser", sessionId: "session-1", mediaPath: "shot.png" }).contentType, "image/png");
    assert.equal(resolvePluginUiPanelHostedMedia({ projectDir, pluginId: "demo", panelId: "browser", sessionId: "session-1", filePath: join(mediaDir, "shot.png") }).contentType, "image/png");
    assert.throws(() => resolvePluginUiPanelMedia({ projectDir, pluginId: "demo", panelId: "browser", sessionId: "session-1", mediaPath: "../shot.png" }), /Invalid plugin UI panel path/);
    assert.throws(() => resolvePluginUiPanelHostedMedia({ projectDir, pluginId: "demo", panelId: "browser", sessionId: "session-1", filePath: join(root, "ui", "index.html") }), /Invalid plugin UI panel media path/);
    assert.equal(pluginUiPanelMediaType("shot.txt"), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a media directory junction that escapes the project", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-panel-junction-"));
  const outside = mkdtempSync(join(tmpdir(), "piagentui-ui-panel-outside-"));
  try {
    const projectDir = join(root, "project");
    const mediaRoot = join(projectDir, ".pi", "data", "demo", "ui-panels", "browser");
    mkdirSync(mediaRoot, { recursive: true });
    writeFileSync(join(outside, "shot.png"), "png", "utf8");
    symlinkSync(outside, join(mediaRoot, "session-1"), "junction");
    assert.throws(() => resolvePluginUiPanelMedia({ projectDir, pluginId: "demo", panelId: "browser", sessionId: "session-1", mediaPath: "shot.png" }), /Invalid plugin UI panel media root/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("only enabled plugins expose panel entries", () => {
  const root = mkdtempSync(join(tmpdir(), "piagentui-ui-panel-enabled-"));
  try {
    const projectDir = join(root, "project");
    const agentDir = join(root, "agent");
    const extensionsDir = join(agentDir, "extensions");
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    mkdirSync(extensionsDir, { recursive: true });
    const pluginDir = makePlugin(extensionsDir, "demo", { uiPanels: [{ placement: "right", id: "browser", label: "Browser", entry: "panel.html" }] });
    writeFileSync(join(pluginDir, "panel.html"), "<html></html>", "utf8");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { demo: { enabled: true } } } }), "utf8");
    assert.equal(findEnabledPluginUiPanel({ projectDir, agentDir, pluginId: "demo", panelId: "browser" })?.panel.id, "browser");
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ plugins: { entries: { demo: { enabled: false } } } }), "utf8");
    assert.equal(findEnabledPluginUiPanel({ projectDir, agentDir, pluginId: "demo", panelId: "browser" }), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

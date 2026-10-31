import assert from "node:assert/strict";
import test from "node:test";
import { activeRightPanelTab, buildExtensionPanelUrl, collectRightExtensionPanels, rightPanelMode } from "./right-panel.ts";
import type { ResourceItem } from "./types.ts";

function extension(id: string, enabled: boolean, panels: Array<{ id: string; label: string; order: number }>): ResourceItem {
  return {
    name: id,
    scope: "project",
    type: "extension",
    path: `C:/plugins/${id}`,
    enabled,
    pluginId: id,
    manifest: {
      id,
      name: id,
      lifecycle: "lazy",
      format: "plugin",
      skills: [],
      runtimeEntries: [],
      projectServices: {},
      uiPanels: panels.map((panel) => ({ placement: "right", entry: "panel.html", icon: "panel", ...panel })),
      channels: {},
      toolMetadata: {},
      capabilitySets: [],
      uiHints: {}
    }
  };
}

test("right panel tabs include only enabled plugin panels in stable order", () => {
  const panels = collectRightExtensionPanels([
    extension("zeta", true, [{ id: "z", label: "Z", order: 20 }]),
    extension("alpha", false, [{ id: "hidden", label: "Hidden", order: 1 }]),
    extension("alpha", true, [{ id: "a", label: "A", order: 10 }])
  ]);
  assert.deepEqual(panels.map((panel) => panel.key), ["plugin:alpha:a", "plugin:zeta:z"]);
  assert.equal(activeRightPanelTab("review", panels), "review");
  assert.equal(activeRightPanelTab("browser", panels), "review", "legacy browser tab falls back after migration to an App");
  assert.equal(activeRightPanelTab("plugin:missing:panel", panels), "review");
  assert.equal(rightPanelMode(true), "drawer");
  assert.equal(rightPanelMode(false), "column");
});

test("plugin panel URL carries only routing context, not media bytes", () => {
  const [panel] = collectRightExtensionPanels([extension("demo", true, [{ id: "browser", label: "Browser", order: 1 }])]);
  const url = buildExtensionPanelUrl({ projectId: "project-1", sessionId: "session-1", panel: panel!, darkMode: true });
  assert.match(url, /\/api\/extensions\/ui-panel\/plugin\/project-1\/session-1\/demo\/browser\/?\?theme=dark/);
  assert.equal(url.includes("base64"), false);
});

test("App panels are deduplicated across views and remain distinct from same-ID plugins", () => {
  const plugin = extension("demo", true, [{ id: "summary", label: "Summary", order: 1 }]);
  const app = { packageId: "demo", packageName: "Demo App", enabled: true, available: true, uiPanels: plugin.manifest!.uiPanels };
  const panels = collectRightExtensionPanels([plugin], [app, app, { ...app, packageId: "disabled", enabled: false }, { ...app, packageId: "invalid", available: false }]);
  assert.deepEqual(new Set(panels.map(panel => panel.key)), new Set(["app:demo:summary", "plugin:demo:summary"]));
  assert.equal(panels.length, 2);
  assert.equal(activeRightPanelTab("app:demo:summary", panels), "app:demo:summary");
  assert.match(buildExtensionPanelUrl({ projectId: "p", sessionId: "s", panel: panels.find(panel => panel.extensionKind === "app")!, darkMode: false }), /ui-panel\/app\/p\/s\/demo\/summary\//);
});

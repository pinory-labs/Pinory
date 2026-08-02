import assert from "node:assert/strict";
import test from "node:test";
import { activeRightPanelTab, buildPluginPanelUrl, collectRightPluginPanels, rightPanelMode } from "./right-panel.ts";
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
  const panels = collectRightPluginPanels([
    extension("zeta", true, [{ id: "z", label: "Z", order: 20 }]),
    extension("alpha", false, [{ id: "hidden", label: "Hidden", order: 1 }]),
    extension("alpha", true, [{ id: "a", label: "A", order: 10 }])
  ]);
  assert.deepEqual(panels.map((panel) => panel.key), ["plugin:alpha:a", "plugin:zeta:z"]);
  assert.equal(activeRightPanelTab("review", panels), "review");
  assert.equal(activeRightPanelTab("plugin:missing:panel", panels), "resources");
  assert.equal(rightPanelMode(true), "drawer");
  assert.equal(rightPanelMode(false), "column");
});

test("plugin panel URL carries only routing context, not media bytes", () => {
  const [panel] = collectRightPluginPanels([extension("demo", true, [{ id: "browser", label: "Browser", order: 1 }])]);
  const url = buildPluginPanelUrl({ projectId: "project-1", sessionId: "session-1", panel: panel!, darkMode: true });
  assert.match(url, /\/api\/extensions\/ui-panel\/project-1\/session-1\/demo\/browser\/?\?theme=dark/);
  assert.equal(url.includes("base64"), false);
});

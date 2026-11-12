import assert from "node:assert/strict";
import test from "node:test";
import { ExtensionSettingsController } from "./extension-settings-controller.ts";
import type { ResourceItem } from "./types.ts";

test("edits made during a settings save survive the response", async () => {
  let release!: (value: Response) => void;
  const controller = new ExtensionSettingsController(async () => new Promise(resolve => { release = resolve; }));
  controller.setProject("p");
  const resource: ResourceItem = { name: "Plugin", scope: "project", path: "plugin", type: "extension", enabled: true,
    config: { system: {}, global: {}, project: {}, globalEffective: {}, effective: { label: "old" }, globalSettingsPath: "global", projectSettingsPath: "project" } };
  controller.state.resources = [resource];
  controller.state.extensionDrafts = { plugin: { enabled: true, backgroundEnabled: false, config: { label: "submitted" } } };
  const saved = controller.save(async () => {});
  controller.state.extensionDrafts.plugin.config = { label: "edited while saving" };
  release(Response.json({ resources: [{ ...resource, config: { effective: { label: "submitted" } } }] }));
  await saved;
  assert.equal(controller.state.extensionDrafts.plugin.config.label, "edited while saving");
  controller.dispose();
});

test("saving settings never publishes into a different project or starts its runtime refresh", async () => {
  let release!: (value: Response) => void, refreshes = 0, calls = 0;
  const controller = new ExtensionSettingsController(async (_url, init) => {
    calls++; assert.equal(JSON.parse(String(init?.body)).projectId, "old");
    return new Promise<Response>(resolve => { release = resolve; });
  });
  controller.setProject("old");
  const save = controller.save(async () => { refreshes++; });
  await controller.save(async () => { refreshes++; }); assert.equal(calls, 1);
  controller.setProject("new");
  release(Response.json({ resources: [{ path: "old-only", type: "extension" }] }));
  assert.equal(await save, undefined); assert.equal(refreshes, 0);
  assert.deepEqual(controller.state.resources, []); assert.equal(controller.state.isSavingExtensions, false);
  controller.dispose();
});

test("settings refresh failures retain an actionable result and release busy state", async () => {
  const controller = new ExtensionSettingsController(async () => Response.json({ resources: [], mcpToolCache: [{ pluginId: "test", serverName: "main", success: false, error: "unavailable" }] }));
  controller.setProject("p");
  const result = await controller.save(async current => { assert.ok(current()); });
  assert.match(result!, /test\/main: unavailable/); assert.equal(controller.state.isSavingExtensions, false);
  controller.dispose();
});

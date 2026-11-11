import assert from "node:assert/strict";
import test from "node:test";
import { createModelSettingsController } from "./model-settings-controller.ts";
import { WorkspaceLifecycle } from "./workspace-lifecycle.ts";

function fixture(t: import("node:test").TestContext) {
  const lifetime = new WorkspaceLifecycle();
  const listeners: string[] = [], removed: string[] = [];
  const restore: Array<() => void> = [];
  for (const [key, value] of Object.entries({ window: { clearTimeout() {}, setTimeout() { return 1; } },
    document: { addEventListener(name: string) { listeners.push(name); }, removeEventListener(name: string) { removed.push(name); } } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restore.push(() => { if (old) Object.defineProperty(globalThis, key, old); else Reflect.deleteProperty(globalThis, key); });
  }
  const workspace = { activeProjectId: "one", activeSettingsPage: null, notice: "", selectedFetchedModelIds: {} };
  const controller = createModelSettingsController({ lifecycle: lifetime, workspace, canEditGlobalModels: () => true,
    canLeaveSettingsPage: async () => true, loadModels: async () => {}, loadRuntimeState: async () => {},
    loadConfigSummary: async () => {}, wait: async () => {} });
  t.after(() => { lifetime.dispose(); for (const reset of restore) reset(); });
  return { controller, lifetime, workspace, listeners, removed };
}

test("model domain starts no effects until connect and releases its listeners", t => {
  const f = fixture(t);
  assert.deepEqual(f.listeners, []);
  f.lifetime.connect();
  assert.deepEqual(f.listeners, ["pointerdown"]);
  f.lifetime.dispose();
  assert.deepEqual(f.removed, ["pointerdown"]);
});

test("model config responses cannot overwrite another project or a newer scope", async t => {
  const f = fixture(t);
  let finish!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => { finish = resolve; }));
  const pending = f.controller.loadModelsConfig();
  f.workspace.activeProjectId = "two";
  finish(Response.json({ providers: [], scope: "project" })); await pending;
  assert.equal(f.controller.modelSettings.modelsConfig, null);
  const scopePending = f.controller.loadModelsConfig();
  f.controller.modelSettings.modelConfigScope = "global";
  finish(Response.json({ providers: [], scope: "project" })); await scopePending;
  assert.equal(f.controller.modelSettings.modelsConfig, null);
});

test("duplicate capability saves issue one write and stale project results are discarded", async t => {
  const f = fixture(t);
  let writes = 0, finish!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => { writes++; return new Promise<Response>(resolve => { finish = resolve; }); });
  f.controller.modelSettings.capabilityDraftBaseline = "different";
  const pending = f.controller.saveCapabilityModels();
  await f.controller.saveCapabilityModels();
  assert.equal(writes, 1);
  f.workspace.activeProjectId = "two";
  finish(Response.json({ config: { providers: [], scope: "project" } })); await pending;
  assert.equal(f.controller.modelSettings.modelsConfig, null);
  assert.equal(f.controller.modelSettings.isSavingCapabilityModels, false);
});

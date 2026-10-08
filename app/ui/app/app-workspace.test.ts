import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useAppWorkspace } from "./app-workspace.ts";
import type { AppConnection, AppDefinition } from "./types.ts";

test("App ordering survives reload, pinning, temporary disablement and project switches", async (t) => {
  const storage = new Map<string, string>();
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value)
  } } });
  t.after(() => { if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window"); });
  const catalog = ["files", "tasks", "notes"].map(key => ({ key, enabled: true, available: true }) as AppDefinition);
  t.mock.method(globalThis, "fetch", async () => Response.json({ apps: catalog }));
  const projectId = ref("one"), scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} }))!;
  const order = () => workspace.availableApps.value.map(app => app.key);
  try {
    await workspace.loadApps();
    workspace.reorderApps("notes", "files");
    assert.deepEqual(order(), ["notes", "files", "tasks"]);
    workspace.togglePinnedApp(catalog[0]!); workspace.togglePinnedApp(catalog[2]!);
    assert.deepEqual(workspace.pinnedApps.value.map(app => app.key), ["notes", "files"]);
    catalog[0]!.enabled = false; await workspace.loadApps();
    workspace.reorderApps("tasks", "notes");
    assert.deepEqual(order(), ["tasks", "notes"]);
    catalog[0]!.enabled = true; await workspace.loadApps();
    assert.deepEqual(order(), ["tasks", "files", "notes"]);
    projectId.value = "two"; await workspace.loadApps();
    assert.deepEqual(order(), ["files", "tasks", "notes"]);
    assert.equal(workspace.pinnedApps.value.length, 0);
    projectId.value = "one"; await workspace.loadApps();
    assert.deepEqual(order(), ["tasks", "files", "notes"]);
    const restoredScope = effectScope();
    const restored = restoredScope.run(() => useAppWorkspace({ projectId: ref("one"), onActivate() {}, onEmpty() {} }))!;
    try {
      await restored.loadApps();
      assert.deepEqual(restored.availableApps.value.map(app => app.key), order());
      assert.deepEqual(restored.pinnedApps.value.map(app => app.key), ["files", "notes"]);
    } finally { restoredScope.stop(); }
  } finally { scope.stop(); }
});

test("late App opens release their connection after project switches and scope disposal", async (t) => {
  const app = { key: "fixture:editor", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  const pending: Array<(value: Response) => void> = [], closed: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/open")) return new Promise<Response>(resolve => pending.push(resolve));
    if (String(url).endsWith("/close")) closed.push((init?.headers as Record<string, string>)["x-pinory-app-connection"]!);
    return Response.json({ apps: [app] });
  });
  const projectId = ref("one"), scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} }))!;
  const opening = workspace.openApp(app), duplicate = workspace.openApp(app);
  assert.equal(pending.length, 1);
  projectId.value = "two";
  pending.shift()!(Response.json({ token: "old", definition: app } as AppConnection));
  await Promise.all([opening, duplicate]);
  assert.deepEqual(closed, ["old"]);
  assert.equal(workspace.appTabs.value.length, 0);
  const afterSwitch = workspace.openApp(app);
  scope.stop();
  pending.shift()!(Response.json({ token: "disposed", definition: app } as AppConnection));
  await afterSwitch;
  assert.deepEqual(closed, ["old", "disposed"]);
  assert.equal(workspace.appTabs.value.length, 0);
});

test("App navigation preserves opaque business data and advances its delivery revision", async (t) => {
  const app = { key: "fixture:board", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  t.mock.method(globalThis, "fetch", async () => Response.json({ token: "board", definition: app }));
  const scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId: ref("project"), onActivate() {}, onEmpty() {} }))!;
  try {
    await workspace.navigateApp(app, { cardId: "card-3", filters: { labels: ["urgent"] } });
    assert.deepEqual(workspace.appTabs.value[0]!.navigation, { cardId: "card-3", filters: { labels: ["urgent"] }, revision: 1 });
    await workspace.navigateApp(app, { panel: "calendar", selectedDate: "2026-10-08" });
    assert.deepEqual(workspace.appTabs.value[0]!.navigation, { panel: "calendar", selectedDate: "2026-10-08", revision: 2 });
  } finally { scope.stop(); }
});

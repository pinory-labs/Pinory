import assert from "node:assert/strict";
import { test } from "node:test";
import { effectScope, ref } from "vue";
import { useAppWorkspace } from "./app-workspace.ts";
import type { AppConnection, AppDefinition } from "./types.ts";

test("catalog outages retain Apps, retry automatically, and keep view errors separate", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  let unavailable = false, requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    if (unavailable) throw new Error("temporary outage");
    return Response.json({ apps: [app] });
  });
  const scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId: ref("one"), onActivate() {}, onEmpty() {} }))!;
  try {
    await workspace.loadApps();
    const connection = { token: "view", definition: app } as AppConnection;
    workspace.appTabs.value.push({ id: "view", definition: app, connection });
    workspace.handleAppInvalidated(connection, "one view disconnected");
    assert.equal(workspace.appError.value, "");
    assert.equal(workspace.appCatalogError.value, "");
    assert.equal(workspace.appTabs.value[0]!.unavailable, true);
    unavailable = true;
    await workspace.loadApps();
    assert.equal(workspace.availableApps.value[0]!.key, app.key);
    assert.equal(workspace.appCatalogError.value, "temporary outage");
    unavailable = false;
    t.mock.timers.tick(1000);
    await workspace.loadApps();
    assert.equal(requests, 3);
    assert.equal(workspace.appCatalogError.value, "");
    assert.equal(workspace.appTabs.value[0]!.unavailable, true, "catalog refresh cannot revive an invalidated view");
  } finally { scope.stop(); }
});

test("catalog retries stop after three attempts and are cancelled on project switches", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    requests.push(String(url));
    if (String(url).includes("projectId=one")) throw new Error("offline");
    return Response.json({ apps: [] });
  });
  const projectId = ref("one"), scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} }))!;
  try {
    await workspace.loadApps();
    for (const delay of [1000, 2000, 4000]) { t.mock.timers.tick(delay); await workspace.loadApps(); }
    assert.equal(requests.length, 4);
    t.mock.timers.tick(30_000);
    assert.equal(requests.length, 4);
    await workspace.loadApps();
    projectId.value = "two";
    await workspace.loadApps();
    t.mock.timers.tick(30_000);
    assert.equal(requests.filter(url => url.includes("projectId=one")).length, 5);
    assert.equal(workspace.appCatalogError.value, "");
  } finally { scope.stop(); }
});

test("concurrent catalog loads share one request, while later loads refresh the catalog", async t => {
  let respond!: (response: Response) => void, requests = 0;
  t.mock.method(globalThis, "fetch", () => {
    requests++;
    return new Promise<Response>(resolve => { respond = resolve; });
  });
  const scope = effectScope();
  const workspace = scope.run(() => useAppWorkspace({ projectId: ref("one"), onActivate() {}, onEmpty() {} }))!;
  try {
    const first = workspace.loadApps(), duplicate = workspace.loadApps();
    assert.equal(requests, 1);
    respond(Response.json({ apps: [{ key: "first" }] }));
    await Promise.all([first, duplicate]);
    assert.equal(workspace.apps.value[0]!.key, "first");
    const refresh = workspace.loadApps();
    assert.equal(requests, 2);
    respond(Response.json({ apps: [{ key: "updated" }] }));
    await refresh;
    assert.equal(workspace.apps.value[0]!.key, "updated");
  } finally { scope.stop(); }
});

for (const returnToFirst of [false, true]) {
  test(`catalog responses stay with their project after switching${returnToFirst ? " back" : ""}`, async t => {
    const pending = new Map<string, Array<(response: Response) => void>>();
    let requests = 0;
    t.mock.method(globalThis, "fetch", (url: string | URL | Request) => {
      requests++;
      const project = new URL(String(url), "http://localhost").searchParams.get("projectId")!;
      return new Promise<Response>(resolve => pending.set(project, [...(pending.get(project) ?? []), resolve]));
    });
    const projectId = ref("one"), scope = effectScope();
    const workspace = scope.run(() => useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} }))!;
    try {
      const first = workspace.loadApps();
      projectId.value = "two";
      const second = workspace.loadApps();
      if (returnToFirst) projectId.value = "one";
      assert.equal(requests, returnToFirst ? 3 : 2);
      pending.get("two")![0]!(Response.json({ apps: [{ key: "two" }] }));
      await second;
      assert.deepEqual(workspace.apps.value.map(app => app.key), returnToFirst ? [] : ["two"]);
      pending.get("one")![0]!(Response.json({ apps: [{ key: "stale-one" }] }));
      await first;
      if (returnToFirst) {
        assert.deepEqual(workspace.apps.value.map(app => app.key), []);
        pending.get("one")![1]!(Response.json({ apps: [{ key: "one" }] }));
        await workspace.loadApps();
      }
      assert.deepEqual(workspace.apps.value.map(app => app.key), [returnToFirst ? "one" : "two"]);
    } finally { scope.stop(); }
  });
}

test("recovery replaces only the connection, preserves drafts and rejects stale replacements", async t => {
  const app = { key: "fixture:editor", enabled: true, available: true } as AppDefinition;
  const closed: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/open")) return Response.json({ token: "old", definition: app });
    if (String(url).endsWith("/close")) closed.push((init?.headers as Record<string, string>)["x-pinory-app-connection"]!);
    return Response.json({});
  });
  const scope = effectScope(), workspace = scope.run(() => useAppWorkspace({ projectId: ref("project"), onActivate() {}, onEmpty() {} }))!;
  try {
    await workspace.openApp(app);
    const tab = workspace.appTabs.value[0]!, previous = tab.connection!;
    workspace.appDirty.value[tab.id] = true;
    tab.navigation = { draft: "keep me" };
    const replacement = { ...previous, token: "replacement" };
    assert.equal(workspace.replaceAppConnection(previous, replacement), true);
    assert.equal(tab.id, "old"); assert.equal(tab.viewRevision, 0);
    assert.equal(tab.connection!.token, "replacement");
    assert.equal(workspace.appDirty.value[tab.id], true);
    assert.equal(tab.navigation.draft, "keep me");
    assert.equal(workspace.replaceAppConnection(previous, { ...replacement, token: "stale" }), false);
    await workspace.closeApp(app.key, true);
    assert.equal(workspace.replaceAppConnection(replacement, { ...replacement, token: "late" }), false);
    assert.deepEqual(closed, ["old", "stale", "replacement", "late"]);
  } finally { scope.stop(); }
});

test("refresh confirms drafts, preserves the tab and replaces only its connection", async (t) => {
  const app = { key: "fixture:editor", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  const routes: string[] = []; let opened = 0, fail = false;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    routes.push(String(url));
    if (String(url).endsWith("/open")) return fail ? Response.json({ error: "Unavailable" }, { status: 503 }) : Response.json({ token: `view-${++opened}`, definition: app });
    return Response.json({});
  });
  const scope = effectScope(), workspace = scope.run(() => useAppWorkspace({ projectId: ref("project"), onActivate() {}, onEmpty() {} }))!;
  try {
    await workspace.openApp(app);
    const tab = workspace.appTabs.value[0]!, id = tab.id;
    workspace.appDirty.value[id] = true;
    await workspace.changeAppView("refresh");
    assert.equal(opened, 1); assert.equal(workspace.closeConfirmAppKey.value, app.key);
    await workspace.confirmAppAction();
    assert.equal(workspace.appTabs.value[0]!.id, id); assert.equal(tab.connection!.token, "view-2");
    assert.equal(tab.viewRevision, 1, "manual refresh deliberately replaces the iframe");
    assert.equal(workspace.appDirty.value[id], undefined);
    assert.ok(!routes.some(route => route.endsWith("/reload")));
    workspace.appDirty.value[id] = true; fail = true;
    await workspace.changeAppView("refresh", true);
    assert.equal(tab.connection!.token, "view-2"); assert.equal(workspace.appDirty.value[id], true);
    assert.equal(tab.operationError, "Unavailable"); assert.equal(workspace.appBusy.value, false);
  } finally { scope.stop(); }
});

for (const failReplacement of [false, true]) {
  test(`reload treats old connection invalidation as a transition and ${failReplacement ? "reports replacement failure" : "clears it on success"}`, async (t) => {
    const app = { key: "fixture:editor", enabled: true, available: true } as AppDefinition;
    let opened = 0, replace!: (response: Response) => void;
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      if (String(url).endsWith("/open")) {
        if (++opened === 1) return Response.json({ token: "old", definition: app });
        return new Promise<Response>(resolve => { replace = resolve; });
      }
      if (String(url).endsWith("/reload")) workspace.handleAppInvalidated(workspace.activeAppTab.value!.connection!, "应用已停用或更新");
      return Response.json({});
    });
    const scope = effectScope(), workspace = scope.run(() => useAppWorkspace({ projectId: ref("project"), onActivate() {}, onEmpty() {} }))!;
    try {
      await workspace.openApp(app);
      const reloading = workspace.changeAppView("reload");
      // Reach the replacement request after the server has invalidated the old view.
      while (!replace) await Promise.resolve();
      const tab = workspace.activeAppTab.value!;
      assert.equal(tab.transition, "reload"); assert.equal(tab.unavailable, true);
      assert.equal(workspace.appError.value, ""); assert.equal(tab.operationError, undefined);
      replace(failReplacement ? Response.json({ error: "Failed to reconnect" }, { status: 503 }) : Response.json({ token: "new", definition: app }));
      await reloading;
      assert.equal(tab.transition, undefined); assert.equal(workspace.appBusy.value, false);
      if (failReplacement) {
        assert.equal(tab.connection!.token, "old"); assert.equal(tab.unavailable, true);
        assert.equal(tab.operationError, "Failed to reconnect");
      } else {
        assert.equal(tab.connection!.token, "new"); assert.equal(tab.unavailable, false);
        assert.equal(workspace.appError.value, "");
      }
    } finally { scope.stop(); }
  });
}

for (const disposal of ["switch", "dispose", "close"] as const) {
  test(`late refresh cannot resurrect a tab after ${disposal}`, async (t) => {
    const app = { key: "fixture:editor", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
    let resolveRefresh!: (value: Response) => void, opens = 0; const closed: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/open")) {
        if (++opens === 1) return Response.json({ token: "original", definition: app });
        return new Promise<Response>(resolve => { resolveRefresh = resolve; });
      }
      if (String(url).endsWith("/close")) closed.push((init?.headers as Record<string, string>)["x-pinory-app-connection"]!);
      return Response.json({ apps: [app] });
    });
    const projectId = ref("one"), scope = effectScope(), workspace = scope.run(() => useAppWorkspace({ projectId, onActivate() {}, onEmpty() {} }))!;
    try {
      await workspace.openApp(app); const refreshing = workspace.changeAppView("refresh");
      if (disposal === "switch") projectId.value = "two";
      else if (disposal === "dispose") scope.stop();
      else await workspace.closeApp(app.key, true);
      resolveRefresh(Response.json({ token: "replacement", definition: app })); await refreshing;
      assert.deepEqual(closed.sort(), ["original", "replacement"]);
      assert.equal(workspace.appTabs.value.length, 0); assert.equal(workspace.appBusy.value, false);
    } finally { scope.stop(); }
  });
}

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

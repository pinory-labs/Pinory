import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { AppWorkspaceController, type AppDraftView } from "./app-workspace-controller.ts";
import type { AppConnection, AppDefinition } from "./types.ts";
import { applyAppLauncherChanges, defaultAppLauncherPreferences, type AppLauncherChange, type AppLauncherPreferences } from "../../shared/app-launcher.ts";
import { defaultAppCallTimeoutMs } from "../../../resources/extension-runtime/app-operation.ts";
import { WorkspaceLifecycle } from "./workspace-lifecycle.ts";
import type { AppUiCloseEvent } from "../../shared/app-ui-navigation.ts";

test("manual and Agent close report actual state, preserve dirty drafts and keep background lifetime independent", async t => {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  let opened = 0, empty = 0;
  const releases: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/open")) { opened++; return Response.json({ token: "view", definition: app }); }
    if (String(url).endsWith("/close")) releases.push(init!);
    return Response.json({});
  });
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() { empty++; } });
  try {
    assert.equal(await workspace.closeApp(app.key), "already_closed"); assert.equal(opened, 0);
    await workspace.openApp(app);
    const id = workspace.getSnapshot().activeAppTab!.id;
    workspace.setAppDirty(id, true);
    assert.equal(await workspace.closeApp(app.key), "confirmation_required");
    assert.equal(releases.length, 0); assert.equal(empty, 0);
    assert.equal(workspace.getSnapshot().closeConfirmAppKey, app.key);
    workspace.dismissCloseConfirmation();
    assert.equal(workspace.getSnapshot().appDirty[id], true); assert.equal(workspace.getSnapshot().appTabs.length, 1);
    assert.equal(await workspace.closeApp(app.key), "confirmation_required");
    await workspace.confirmAppAction();
    assert.equal(workspace.getSnapshot().appTabs.length, 0); assert.equal(empty, 1); assert.equal(releases.length, 1);
    assert.deepEqual(JSON.parse(String(releases[0]!.body)), { keepWarm: true });
    assert.equal(await workspace.closeApp(app.key), "already_closed"); assert.equal(releases.length, 1);
    await workspace.openApp(app);
    assert.equal(await workspace.closeApp(app.key), "closed"); assert.equal(empty, 2);
  } finally { workspace.dispose(); }
});

async function versionedDraftFixture(t: TestContext) {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  const requests: string[] = [], releases: string[] = [];
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} }, async (url, init) => {
    if (String(url).endsWith("/open")) return Response.json({ token: "view", instanceId: "instance", definition: app });
    if (String(url).endsWith("/close")) releases.push((init!.headers as Record<string, string>)["x-pinory-app-connection"]!);
    return Response.json({});
  });
  t.after(() => workspace.dispose());
  assert.equal(await workspace.openApp(app), true);
  workspace.markAppReady("view");
  const tab = workspace.getSnapshot().activeAppTab!, signal = new AbortController().signal;
  const request: AppUiCloseEvent = { type: "app_ui_close", requestId: "one", mode: "save", agentId: "agent", sessionId: "chat",
    target: { projectId: "one", packageId: "fixture", viewId: "main" }, expiresAt: Date.now() + 10_000 };
  const bridge = (prepare: AppDraftView["prepare"]): AppDraftView => ({ signal, prepare, release: id => { requests.push(id); } });
  return { workspace, tab, app, signal, request, bridge, releases, requests };
}

test("Agent saves only through the current App and closes only after that revision becomes clean", async t => {
  const { workspace, app, request, signal, bridge, requests, releases } = await versionedDraftFixture(t);
  let finishSave!: (status: "ready") => void;
  const view = bridge(async request => {
    assert.equal(request.mode, "save");
    assert.equal(request.revision, 1);
    return new Promise(resolve => { finishSave = resolve; });
  });
  assert.equal(await workspace.closeFromAgent(app.key, request, signal), "save_unsupported");
  workspace.setAppDraft("view", 0, { revision: 1, dirty: true }, view);
  const saving = workspace.closeFromAgent(app.key, request, signal);
  assert.equal(await workspace.closeFromAgent(app.key, { ...request, requestId: "two" }, signal), "busy");
  assert.deepEqual(releases, []);
  workspace.setAppDraft("view", 0, { revision: 1, dirty: false }, view);
  finishSave("ready");
  assert.equal(await saving, "closed");
  assert.deepEqual(releases, ["view"]);
  assert.deepEqual(requests, [], "the App stays frozen through teardown on success");
});

test("failed saves release the reservation and keep dirty content in its view", async t => {
  const { workspace, tab, app, request, signal, bridge, releases } = await versionedDraftFixture(t);
  for (const status of ["save_failed", "conflict", "needs_save_as", "cancelled", "save_unsupported"] as const) {
    workspace.setAppDraft("view", 0, { revision: 1, dirty: true }, bridge(async () => status));
    assert.equal(await workspace.closeFromAgent(app.key, request, signal), status);
    assert.equal(workspace.getSnapshot().appDirty[tab.id], true);
  }
  assert.deepEqual(releases, []);
});

test("new edits, replacement and cancellation cannot turn a stale save into a close", async t => {
  const { workspace, tab, app, request, signal, bridge, requests, releases } = await versionedDraftFixture(t);
  let finishSave!: (status: "ready") => void;
  const view = bridge(async () => new Promise(resolve => { finishSave = resolve; }));
  workspace.setAppDraft("view", 0, { revision: 1, dirty: true }, view);
  const first = workspace.closeFromAgent(app.key, request, signal);
  workspace.setAppDraft("view", 0, { revision: 2, dirty: true }, view);
  finishSave("ready");
  assert.equal(await first, "draft_changed");
  const abort = new AbortController();
  const second = workspace.closeFromAgent(app.key, { ...request, requestId: "two" }, abort.signal);
  abort.abort(); finishSave("ready");
  await assert.rejects(second, { name: "AbortError" });
  const third = workspace.closeFromAgent(app.key, { ...request, requestId: "three" }, signal);
  const replacement = { ...tab.connection!, token: "replacement" };
  assert.equal(workspace.replaceAppConnection(tab.connection!, replacement), true);
  workspace.markAppReady("replacement");
  finishSave("ready");
  assert.equal(await third, "view_changed");
  assert.equal(workspace.getSnapshot().activeAppTab?.connection?.token, "replacement");
  assert.deepEqual(releases, ["view"]);
  assert.deepEqual(requests, ["one", "two", "three"]);
});

test("discard requires the recorded draft; unapproved discard opens the ordinary dialog", async t => {
  const { workspace, tab, app, request, signal, bridge } = await versionedDraftFixture(t);
  let prepared = 0;
  const view = bridge(async request => { prepared++; assert.equal(request.mode, "discard"); return "ready"; });
  const discard = { ...request, mode: "discard" as const };
  workspace.setAppDraft("view", 0, { revision: 1, dirty: true }, view);
  const authorized = workspace.captureDiscardDraft(app.key);
  assert.ok(authorized);
  assert.equal(await workspace.closeFromAgent(app.key, discard, signal), "confirmation_required");
  workspace.dismissCloseConfirmation();
  workspace.setAppDraft("view", 0, { revision: 2, dirty: true }, view);
  assert.equal(await workspace.closeFromAgent(app.key, discard, signal, authorized), "draft_changed");
  const beforeRecovery = workspace.captureDiscardDraft(app.key);
  assert.equal(workspace.replaceAppConnection(tab.connection!, { ...tab.connection!, token: "resumed" }), true);
  assert.equal(await workspace.closeFromAgent(app.key, discard, signal, beforeRecovery), "draft_changed");
  assert.equal(prepared, 0);
  assert.equal(await workspace.closeFromAgent(app.key, discard, signal, workspace.captureDiscardDraft(app.key)), "closed");
  assert.equal(prepared, 1);
  assert.equal(workspace.getSnapshot().closeConfirmAppKey, "");
});

test("Agent opening reuses manual activation and waits for the matching AppHost document", async t => {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  let requests = 0, activated = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (String(url).endsWith("/open")) { requests++; return Response.json({ token: "view", instanceId: "instance", definition: app }); }
    return Response.json({});
  });
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() { activated++; }, onEmpty() {} });
  try {
    await workspace.openApp(app); await workspace.openApp(app);
    assert.equal(requests, 1); assert.equal(activated, 2); assert.equal(workspace.getSnapshot().appTabs.length, 1);
    let ready = false;
    const controller = new AbortController();
    const pending = workspace.waitForAppReady(app.key, controller.signal).then(id => { ready = true; return id; });
    workspace.markAppReady("wrong-token"); workspace.markAppReady("view", 99);
    await Promise.resolve(); assert.equal(ready, false);
    workspace.markAppReady("view"); assert.equal(await pending, "instance");
    await workspace.changeAppView("refresh");
    const failed = assert.rejects(workspace.waitForAppReady(app.key, controller.signal), /加载失败/);
    workspace.markAppReady("view", 1, "加载失败"); await failed;
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(workspace.waitForAppReady(app.key, cancelled.signal), /cancelled/);
  } finally { workspace.dispose(); }
});

test("disposing the workspace cancels reads but still sends each App close once", async t => {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  const closed: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/close")) closed.push(init!);
    return Response.json({ token: "view", definition: app });
  });
  const lifecycle = new WorkspaceLifecycle();
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} },
    lifecycle.fetch, globalThis.fetch);
  await workspace.openApp(app);
  lifecycle.cleanup(workspace.dispose);
  lifecycle.dispose(); workspace.dispose();
  await Promise.resolve();
  assert.equal(closed.length, 1);
  assert.equal(closed[0]!.keepalive, true);
  assert.equal(closed[0]!.signal!.aborted, false);
  assert.equal(workspace.getSnapshot().appTabs.length, 0);
});

test("App details preserve a frontend startup failure until the view is refreshed", async t => {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  let opened = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) =>
    Response.json(String(url).endsWith("/open") ? { token: "view-" + ++opened, definition: app } : {}));
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  try {
    await workspace.openApp(app);
    await workspace.showAppDetails("应用界面初始化超时");
    assert.equal(workspace.getSnapshot().appDetails?.statusKey, "operationIncomplete");
    assert.equal(workspace.getSnapshot().appDetails?.error, "应用界面初始化超时");
    await workspace.changeAppView("refresh");
    await workspace.showAppDetails();
    assert.equal(workspace.getSnapshot().appDetails?.statusKey, "runningLabel");
    assert.equal(workspace.getSnapshot().appDetails?.error, undefined);
  } finally { workspace.dispose(); }
});

function launcherServer(t: TestContext, catalog: AppDefinition[]) {
  const saved = new Map<string, AppLauncherPreferences>();
  const writes: Array<{ projectId: string; changes: AppLauncherChange[] }> = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === "/api/apps/launcher") {
      const body = JSON.parse(String(init?.body)) as { projectId: string; changes: AppLauncherChange[] };
      writes.push(body);
      const launcher = applyAppLauncherChanges(saved.get(body.projectId) ?? defaultAppLauncherPreferences(), body.changes);
      saved.set(body.projectId, launcher);
      return Response.json({ launcher });
    }
    const projectId = new URL(String(url), "http://localhost").searchParams.get("projectId")!;
    return Response.json({ apps: catalog, launcher: saved.get(projectId) ?? defaultAppLauncherPreferences() });
  });
  return { saved, writes };
}

test("catalog outages retain Apps, retry automatically, and keep view errors separate", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  let unavailable = false, requests = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (String(url).endsWith("/open")) return Response.json({ token: "view", definition: app });
    if (String(url).endsWith("/close")) return Response.json({});
    requests++;
    if (unavailable) throw new Error("temporary outage");
    return Response.json({ apps: [app] });
  });

  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  try {
    await workspace.loadApps();
    const connection = { token: "view", definition: app } as AppConnection;
    await workspace.openApp(app);
    workspace.handleAppInvalidated(connection, "one view disconnected");
    assert.equal(workspace.getSnapshot().appError, "");
    assert.equal(workspace.getSnapshot().appCatalogError, "");
    assert.equal(workspace.getSnapshot().appTabs[0]!.unavailable, true);
    unavailable = true;
    await workspace.loadApps();
    assert.equal(workspace.getSnapshot().availableApps[0]!.key, app.key);
    assert.equal(workspace.getSnapshot().appCatalogError, "temporary outage");
    unavailable = false;
    t.mock.timers.tick(1000);
    await workspace.loadApps();
    assert.equal(requests, 3);
    assert.equal(workspace.getSnapshot().appCatalogError, "");
    assert.equal(workspace.getSnapshot().appTabs[0]!.unavailable, true, "catalog refresh cannot revive an invalidated view");
  } finally { workspace.dispose(); }
});

test("catalog retries stop after three attempts and are cancelled on project switches", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    requests.push(String(url));
    if (String(url).includes("projectId=one")) throw new Error("offline");
    return Response.json({ apps: [] });
  });

  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  try {
    await workspace.loadApps();
    for (const delay of [1000, 2000, 4000]) { t.mock.timers.tick(delay); await workspace.loadApps(); }
    assert.equal(requests.length, 4);
    t.mock.timers.tick(30_000);
    assert.equal(requests.length, 4);
    await workspace.loadApps();
    workspace.setProject("two");
    await workspace.loadApps();
    t.mock.timers.tick(30_000);
    assert.equal(requests.filter(url => url.includes("projectId=one")).length, 5);
    assert.equal(workspace.getSnapshot().appCatalogError, "");
  } finally { workspace.dispose(); }
});

test("concurrent catalog loads share one request, while later loads refresh the catalog", async t => {
  let respond!: (response: Response) => void, requests = 0;
  t.mock.method(globalThis, "fetch", () => {
    requests++;
    return new Promise<Response>(resolve => { respond = resolve; });
  });

  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  try {
    const first = workspace.loadApps(), duplicate = workspace.loadApps();
    assert.equal(requests, 1);
    respond(Response.json({ apps: [{ key: "first" }] }));
    await Promise.all([first, duplicate]);
    assert.equal(workspace.getSnapshot().apps[0]!.key, "first");
    const refresh = workspace.loadApps();
    assert.equal(requests, 2);
    respond(Response.json({ apps: [{ key: "updated" }] }));
    await refresh;
    assert.equal(workspace.getSnapshot().apps[0]!.key, "updated");
  } finally { workspace.dispose(); }
});

test("App catalog notifications reuse fresh reads but refresh after an older in-flight read", async t => {
  const requests: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, "fetch", () => new Promise<Response>(resolve => requests.push(resolve)));
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  const catalog = (revision: string, keys: string[] = []) => Response.json({ revision, apps: keys.map(key => ({ key })) });
  try {
    const initial = workspace.loadApps();
    workspace.observeCatalogRevision("one", "initial");
    requests[0]!(catalog("initial"));
    await initial;
    assert.equal(requests.length, 1);

    const stale = workspace.loadApps();
    workspace.observeCatalogRevision("one", "installed");
    const localInstall = workspace.refreshApps("one", "installed");
    requests[1]!(catalog("initial"));
    await stale;
    assert.equal(requests.length, 3);
    requests[2]!(catalog("installed", ["new-app"]));
    await localInstall;
    assert.deepEqual(workspace.getSnapshot().apps.map(app => app.key), ["new-app"]);

    workspace.observeCatalogRevision("one", "installed");
    workspace.observeCatalogRevision("two", "another-project");
    await workspace.refreshApps("one", "installed");
    assert.equal(requests.length, 3);
    workspace.observeCatalogRevision("one", "removed");
    requests[3]!(catalog("removed"));
    await workspace.loadApps();
    assert.deepEqual(workspace.getSnapshot().apps, []);
  } finally { workspace.dispose(); }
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

    const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
    try {
      const first = workspace.loadApps();
      workspace.setProject("two");
      const second = workspace.loadApps();
      // The workspace lifecycle switches state, then requests the new catalog.
      let returned: Promise<void> | undefined;
      if (returnToFirst) { workspace.setProject("one"); returned = workspace.loadApps(); }
      assert.equal(requests, returnToFirst ? 3 : 2);
      pending.get("two")![0]!(Response.json({ apps: [{ key: "two" }] }));
      await second;
      assert.deepEqual(workspace.getSnapshot().apps.map(app => app.key), returnToFirst ? [] : ["two"]);
      pending.get("one")![0]!(Response.json({ apps: [{ key: "stale-one" }] }));
      await first;
      if (returnToFirst) {
        assert.deepEqual(workspace.getSnapshot().apps.map(app => app.key), []);
        pending.get("one")![1]!(Response.json({ apps: [{ key: "one" }] }));
        await returned;
      }
      assert.deepEqual(workspace.getSnapshot().apps.map(app => app.key), [returnToFirst ? "one" : "two"]);
    } finally { workspace.dispose(); }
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
  const workspace = new AppWorkspaceController({ projectId: "project", onActivate() {}, onEmpty() {} });
  try {
    await workspace.openApp(app);
    const tab = workspace.getSnapshot().appTabs[0]!, previous = tab.connection!;
    workspace.setAppDirty(tab.id, true);
    await workspace.navigateApp(app, { draft: "keep me" });
    const replacement = { ...previous, token: "replacement" };
    assert.equal(workspace.replaceAppConnection(previous, replacement), true);
    assert.notEqual(tab.id, previous.token);
    assert.equal(workspace.getSnapshot().appTabs[0]!.id, tab.id); assert.equal(workspace.getSnapshot().appTabs[0]!.viewRevision, 0);
    assert.equal(workspace.getSnapshot().appTabs[0]!.connection!.token, "replacement");
    assert.equal(workspace.getSnapshot().appDirty[tab.id], true);
    assert.equal(workspace.getSnapshot().appTabs[0]!.navigation!.draft, "keep me");
    assert.equal(workspace.replaceAppConnection(previous, { ...replacement, token: "stale" }), false);
    await workspace.closeApp(app.key, true);
    assert.equal(workspace.replaceAppConnection(replacement, { ...replacement, token: "late" }), false);
    assert.deepEqual(closed, ["old", "stale", "replacement", "late"]);
  } finally { workspace.dispose(); }
});

test("cold App startup uses the shared App operation deadline", async t => {
  const app = { key: "fixture:cold-start", enabled: true, available: true } as AppDefinition;
  const nativeTimeout = AbortSignal.timeout;
  let observedTimeout = 0;
  t.mock.method(AbortSignal, "timeout", (milliseconds: number) => {
    observedTimeout = milliseconds;
    return nativeTimeout(milliseconds);
  });
  t.mock.method(globalThis, "fetch", async () => Response.json({ token: "cold-start", definition: app }));
  const workspace = new AppWorkspaceController({ projectId: "project", onActivate() {}, onEmpty() {} });
  try {
    await workspace.openApp(app);
    assert.equal(observedTimeout, defaultAppCallTimeoutMs);
    assert.equal(observedTimeout, 120_000);
  } finally { workspace.dispose(); }
});

test("refresh confirms drafts, preserves the tab and replaces only its connection", async (t) => {
  const app = { key: "fixture:editor", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  const routes: string[] = []; let opened = 0, fail = false;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    routes.push(String(url));
    if (String(url).endsWith("/open")) return fail ? Response.json({ error: "Unavailable" }, { status: 503 }) : Response.json({ token: `view-${++opened}`, definition: app });
    return Response.json({});
  });
  const workspace = new AppWorkspaceController({ projectId: "project", onActivate() {}, onEmpty() {} });
  try {
    await workspace.openApp(app);
    const tab = workspace.getSnapshot().appTabs[0]!, id = tab.id;
    workspace.setAppDirty(id, true);
    await workspace.changeAppView("refresh");
    assert.equal(opened, 1); assert.equal(workspace.getSnapshot().closeConfirmAppKey, app.key);
    await workspace.confirmAppAction();
    assert.equal(workspace.getSnapshot().appTabs[0]!.id, id); assert.equal(workspace.getSnapshot().appTabs[0]!.connection!.token, "view-2");
    assert.equal(workspace.getSnapshot().appTabs[0]!.viewRevision, 1, "manual refresh deliberately replaces the iframe");
    assert.equal(workspace.getSnapshot().appDirty[id], undefined);
    assert.ok(!routes.some(route => route.endsWith("/reload")));
    workspace.setAppDirty(id, true); fail = true;
    await workspace.changeAppView("refresh", true);
    assert.equal(workspace.getSnapshot().appTabs[0]!.connection!.token, "view-2"); assert.equal(workspace.getSnapshot().appDirty[id], true);
    assert.equal(workspace.getSnapshot().appTabs[0]!.operationError, "Unavailable"); assert.equal(workspace.getSnapshot().appBusy, false);
  } finally { workspace.dispose(); }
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
      if (String(url).endsWith("/reload")) workspace.handleAppInvalidated(workspace.getSnapshot().activeAppTab!.connection!, "应用已停用或更新");
      return Response.json({});
    });
    const workspace = new AppWorkspaceController({ projectId: "project", onActivate() {}, onEmpty() {} });
    try {
      await workspace.openApp(app);
      const reloading = workspace.changeAppView("reload");
      // Reach the replacement request after the server has invalidated the old view.
      while (!replace) await Promise.resolve();
      assert.equal(workspace.getSnapshot().appTabs[0]!.transition, "reload"); assert.equal(workspace.getSnapshot().appTabs[0]!.unavailable, true);
      assert.equal(workspace.getSnapshot().appError, ""); assert.equal(workspace.getSnapshot().appTabs[0]!.operationError, undefined);
      replace(failReplacement ? Response.json({ error: "Failed to reconnect" }, { status: 503 }) : Response.json({ token: "new", definition: app }));
      await reloading;
      assert.equal(workspace.getSnapshot().appTabs[0]!.transition, undefined); assert.equal(workspace.getSnapshot().appBusy, false);
      if (failReplacement) {
        assert.equal(workspace.getSnapshot().appTabs[0]!.connection!.token, "old"); assert.equal(workspace.getSnapshot().appTabs[0]!.unavailable, true);
        assert.equal(workspace.getSnapshot().appTabs[0]!.operationError, "Failed to reconnect");
      } else {
        assert.equal(workspace.getSnapshot().appTabs[0]!.connection!.token, "new"); assert.equal(workspace.getSnapshot().appTabs[0]!.unavailable, false);
        assert.equal(workspace.getSnapshot().appError, "");
      }
    } finally { workspace.dispose(); }
  });
}

test("Agent reload handles a revoked lease before its event and waits for the replacement page", async t => {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  const tokens = ["old", "temporary", "replacement"];
  const reloaded: string[] = [], released: string[] = [];
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} }, async (url, init) => {
    const token = new Headers(init?.headers).get("x-pinory-app-connection")!;
    if (String(url).endsWith("/open")) {
      const token = tokens.shift();
      return Response.json({ token, instanceId: token, definition: app });
    }
    if (String(url).endsWith("/reload")) {
      reloaded.push(token);
      if (token === "old") return Response.json({ code: "APP_CONNECTION_UNAVAILABLE", error: "Old lease" }, { status: 410 });
    }
    if (String(url).endsWith("/close")) released.push(token);
    return Response.json({});
  });
  t.after(() => workspace.dispose());
  await workspace.openApp(app);
  workspace.markAppReady("old");
  const tabId = workspace.getSnapshot().activeAppTab!.id;
  const replaced = new Promise<void>(resolve => {
    const stop = workspace.subscribe(() => {
      const snapshot = workspace.getSnapshot();
      if (snapshot.appBusy || snapshot.activeAppTab?.connection?.token !== "replacement") return;
      stop(); resolve();
    });
  });
  let received = false;
  const reloading = workspace.reloadFromAgent(app.key, new AbortController().signal).then(value => { received = true; return value; });
  await replaced;
  assert.equal(workspace.viewState(app.key).status, "starting");
  assert.equal(received, false);
  assert.equal(workspace.getSnapshot().activeAppTab!.id, tabId);
  assert.deepEqual(reloaded, ["old", "temporary"], "only retry a reload that was not admitted");
  assert.deepEqual(released.sort(), ["old", "temporary"]);
  workspace.markAppReady("replacement", 1);
  assert.deepEqual(await reloading, { instanceId: "replacement" });
  assert.deepEqual(workspace.viewState(app.key), { status: "ready", dirty: false, busy: false });
});

test("Agent reload discards the target draft in place even if it is reported while reloading", async t => {
  const app = { key: "fixture:main", enabled: true, available: true } as AppDefinition;
  let opens = 0, complete!: (response: Response) => void;
  const released: string[] = [], reloadRequests: unknown[] = [];
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} }, async (url, init) => {
    if (String(url).endsWith("/open")) {
      if (++opens === 1) return Response.json({ token: "old", instanceId: "old", definition: app });
      return new Promise(resolve => { complete = resolve; });
    }
    if (String(url).endsWith("/reload")) reloadRequests.push(JSON.parse(String(init?.body)));
    if (String(url).endsWith("/close")) released.push(new Headers(init?.headers).get("x-pinory-app-connection")!);
    return Response.json({});
  });
  t.after(() => workspace.dispose());
  await workspace.openApp(app);
  workspace.markAppReady("old");
  const tabId = workspace.getSnapshot().activeAppTab!.id;
  const signal = new AbortController().signal;
  const reloading = workspace.reloadFromAgent(app.key, signal);
  while (!complete) await Promise.resolve();
  assert.equal(workspace.viewState(app.key).status, "reloading");
  assert.deepEqual(reloadRequests, [{ discardDirty: true }]);
  assert.deepEqual(await workspace.reloadFromAgent(app.key, signal), { status: "busy" });
  workspace.setAppDirty(tabId, true);
  assert.equal(workspace.getSnapshot().activeAppTab?.discardOnReload, true);
  const replaced = new Promise<void>(resolve => {
    const stop = workspace.subscribe(() => {
      if (workspace.getSnapshot().appBusy || workspace.getSnapshot().activeAppTab?.connection?.token !== "replacement") return;
      stop(); resolve();
    });
  });
  complete(Response.json({ token: "replacement", instanceId: "replacement", definition: app }));
  await replaced;
  const snapshot = workspace.getSnapshot();
  assert.equal(snapshot.activeAppTab?.id, tabId);
  assert.equal(snapshot.activeAppTab?.discardOnReload, undefined);
  assert.equal(snapshot.closeConfirmAppKey, "");
  assert.equal(workspace.viewState(app.key).dirty, false);
  assert.deepEqual(released, ["old"]);
  workspace.markAppReady("replacement", 1);
  assert.deepEqual(await reloading, { instanceId: "replacement" });
});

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
    const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
    try {
      await workspace.openApp(app); const refreshing = workspace.changeAppView("refresh");
      if (disposal === "switch") workspace.setProject("two");
      else if (disposal === "dispose") workspace.dispose();
      else await workspace.closeApp(app.key, true);
      resolveRefresh(Response.json({ token: "replacement", definition: app })); await refreshing;
      assert.deepEqual(closed.sort(), ["original", "replacement"]);
      assert.equal(workspace.getSnapshot().appTabs.length, 0); assert.equal(workspace.getSnapshot().appBusy, false);
    } finally { workspace.dispose(); }
  });
}

test("App ordering survives reload, pinning, temporary disablement and project switches", async (t) => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: {
    getItem() { throw new Error("Browser storage is unavailable"); },
    setItem() { throw new Error("Browser storage is unavailable"); }
  } } });
  t.after(() => { if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window"); });
  const catalog = ["files", "tasks", "notes"].map(key => ({ key, enabled: true, available: true }) as AppDefinition);
  const server = launcherServer(t, catalog);

  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  const order = () => workspace.getSnapshot().availableApps.map(app => app.key);
  try {
    await workspace.loadApps();
    await workspace.reorderApps("notes", "files");
    assert.deepEqual(order(), ["notes", "files", "tasks"]);
    await Promise.all([workspace.togglePinnedApp(catalog[0]!), workspace.togglePinnedApp(catalog[2]!)]);
    await workspace.toggleAppListView();
    assert.deepEqual(workspace.getSnapshot().pinnedApps.map(app => app.key), ["notes", "files"]);
    catalog[0]!.enabled = false; await workspace.loadApps();
    await workspace.reorderApps("tasks", "notes");
    assert.deepEqual(order(), ["tasks", "notes"]);
    catalog[0]!.enabled = true; await workspace.loadApps();
    assert.deepEqual(order(), ["tasks", "files", "notes"]);
    workspace.setProject("two"); await workspace.loadApps();
    assert.deepEqual(order(), ["files", "tasks", "notes"]);
    assert.equal(workspace.getSnapshot().pinnedApps.length, 0);
    assert.equal(workspace.getSnapshot().appListView, "list");
    workspace.setProject("one"); await workspace.loadApps();
    assert.deepEqual(order(), ["tasks", "files", "notes"]);

    const restored = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
    try {
      await restored.loadApps();
      assert.deepEqual(restored.getSnapshot().availableApps.map(app => app.key), order());
      assert.deepEqual(restored.getSnapshot().pinnedApps.map(app => app.key), ["files", "notes"]);
      assert.equal(restored.getSnapshot().appListView, "icons");
      assert.equal(restored.getSnapshot().appPreferencesError, "");
      assert.ok(server.writes.every(write => write.projectId === "one"));
    } finally { restored.dispose(); }
  } finally { workspace.dispose(); }
});

test("queued launcher edits stay with their source project through delayed saves", async t => {
  const catalog = ["files", "notes"].map(key => ({ key, enabled: true, available: true }) as AppDefinition);
  const saved = new Map<string, AppLauncherPreferences>();
  let release!: () => void, started!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; }), saving = new Promise<void>(resolve => { started = resolve; });
  const projects: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === "/api/apps/launcher") {
      const body = JSON.parse(String(init?.body)) as {projectId: string; changes: AppLauncherChange[]}; projects.push(body.projectId);
      if (projects.length === 1) { started(); await waiting; }
      const launcher = applyAppLauncherChanges(saved.get(body.projectId) ?? defaultAppLauncherPreferences(), body.changes);saved.set(body.projectId, launcher);
      return Response.json({launcher});
    }
    const project = new URL(String(url), "http://localhost").searchParams.get("projectId")!;
    return Response.json({apps: catalog, launcher: saved.get(project) ?? defaultAppLauncherPreferences()});
  });
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate(){}, onEmpty(){}});
  try {
    await workspace.loadApps();
    const first = workspace.togglePinnedApp(catalog[0]!); await saving;
    const second = workspace.togglePinnedApp(catalog[1]!);
    workspace.setProject("two"); await workspace.loadApps();
    release(); await Promise.all([first, second]);
    assert.deepEqual(projects, ["one", "one"]);assert.equal(workspace.getSnapshot().pinnedApps.length, 0);
    workspace.setProject("one"); await workspace.loadApps();assert.deepEqual([...workspace.getSnapshot().pinnedAppKeys], ["files", "notes"]);
  } finally { release(); workspace.dispose(); }
});

test("launcher save failures remain visible and retry without losing optimistic edits", async t => {
  t.mock.timers.enable({apis:["setTimeout"]});
  const app = {key:"files", enabled:true, available:true} as AppDefinition;
  let offline = true, saved = defaultAppLauncherPreferences(), writes = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === "/api/apps/launcher") {
      writes++;
      if (offline) return Response.json({error:"offline"}, {status:503});
      saved = applyAppLauncherChanges(saved, JSON.parse(String(init?.body)).changes);return Response.json({launcher:saved});
    }
    return Response.json({apps:[app], launcher:saved});
  });
  const workspace=new AppWorkspaceController({projectId: "one",onActivate(){},onEmpty(){}});
  try {
    await workspace.loadApps();await workspace.togglePinnedApp(app);
    assert.match(workspace.getSnapshot().appPreferencesError,/not saved.*offline/);assert.equal(workspace.appIsPinned(app),true);
    await workspace.loadApps();assert.equal(workspace.appIsPinned(app),true);
    offline=false;t.mock.timers.tick(1000);await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(workspace.getSnapshot().appPreferencesError,"");assert.deepEqual(saved.pinnedKeys,["files"]);assert.ok(writes>=2);
  } finally {workspace.dispose();}
});

test("a stale catalog response cannot undo a launcher edit already saved to the project", async t => {
  const app={key:"files",enabled:true,available:true} as AppDefinition;
  let reads=0, release!:(response:Response)=>void, saved=defaultAppLauncherPreferences();
  t.mock.method(globalThis,"fetch",async(url:string|URL|Request,init?:RequestInit)=>{
    if(String(url)==="/api/apps/launcher"){saved=applyAppLauncherChanges(saved,JSON.parse(String(init?.body)).changes);return Response.json({launcher:saved});}
    if(++reads===2)return new Promise<Response>(resolve=>{release=resolve;});
    return Response.json({apps:[app],launcher:saved});
  });
  const workspace=new AppWorkspaceController({projectId: "one",onActivate(){},onEmpty(){}});
  try{
    await workspace.loadApps();const loading=workspace.loadApps();await workspace.togglePinnedApp(app);
    release(Response.json({apps:[app],launcher:defaultAppLauncherPreferences()}));await loading;
    assert.equal(workspace.appIsPinned(app),true);assert.deepEqual(saved.pinnedKeys,["files"]);
  }finally{workspace.dispose();}
});

test("late App opens release their connection after project switches and scope disposal", async (t) => {
  const app = { key: "fixture:editor", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  const pending: Array<(value: Response) => void> = [], closed: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/open")) return new Promise<Response>(resolve => pending.push(resolve));
    if (String(url).endsWith("/close")) closed.push((init?.headers as Record<string, string>)["x-pinory-app-connection"]!);
    return Response.json({ apps: [app] });
  });

  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  const opening = workspace.openApp(app), duplicate = workspace.openApp(app);
  assert.equal(pending.length, 1);
  workspace.setProject("two");
  pending.shift()!(Response.json({ token: "old", definition: app } as AppConnection));
  await Promise.all([opening, duplicate]);
  assert.deepEqual(closed, ["old"]);
  assert.equal(workspace.getSnapshot().appTabs.length, 0);
  const afterSwitch = workspace.openApp(app);
  workspace.dispose();
  pending.shift()!(Response.json({ token: "disposed", definition: app } as AppConnection));
  await afterSwitch;
  assert.deepEqual(closed, ["old", "disposed"]);
  assert.equal(workspace.getSnapshot().appTabs.length, 0);
});

test("App navigation preserves opaque business data and advances its delivery revision", async (t) => {
  const app = { key: "fixture:board", enabled: true, available: true, renderer: "iframe" } as unknown as AppDefinition;
  t.mock.method(globalThis, "fetch", async () => Response.json({ token: "board", definition: app }));

  const workspace = new AppWorkspaceController({ projectId: "project", onActivate() {}, onEmpty() {} });
  try {
    await workspace.navigateApp(app, { cardId: "card-3", filters: { labels: ["urgent"] } });
    assert.deepEqual(workspace.getSnapshot().appTabs[0]!.navigation, { cardId: "card-3", filters: { labels: ["urgent"] }, revision: 1 });
    await workspace.navigateApp(app, { panel: "calendar", selectedDate: "2026-10-08" });
    assert.deepEqual(workspace.getSnapshot().appTabs[0]!.navigation, { panel: "calendar", selectedDate: "2026-10-08", revision: 2 });
  } finally { workspace.dispose(); }
});

test("view actions publish immutable snapshots without reloading the catalog or replacing the connection", async t => {
  const app = { key: "editor", enabled: true, available: true } as AppDefinition;
  let reads = 0, opens = 0, notifications = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (String(url).includes("/catalog")) { reads++; return Response.json({ apps: [app] }); }
    if (String(url).endsWith("/open")) { opens++; return Response.json({ token: "view", definition: app }); }
    return Response.json({});
  });
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  const unsubscribe = workspace.subscribe(() => { notifications++; });
  try {
    await workspace.loadApps(); await workspace.openApp(app);
    const before = workspace.getSnapshot();
    const id = before.activeAppTab!.id;
    workspace.setAppDirty(id, true);
    workspace.setAllAppsOpen(true); workspace.setAppsExpanded(false);
    await workspace.navigateApp(app, { draft: "unsaved" });
    const after = workspace.getSnapshot();
    assert.equal(before.appDirty[id], undefined);
    assert.equal(before.appTabs[0]!.navigation, undefined);
    assert.equal(after.appDirty[id], true);
    assert.equal(after.appTabs[0]!.connection, before.appTabs[0]!.connection);
    assert.equal(after.availableApps, before.availableApps, "visual state does not sort or scan the catalog again");
    assert.deepEqual([reads, opens], [1, 1]);
    unsubscribe(); const count = notifications;
    workspace.setAppsExpanded(true); assert.equal(notifications, count);
  } finally { unsubscribe(); workspace.dispose(); }
});

test("a late refresh from the previous project cannot clear a current project's busy operation", async t => {
  const app = { key: "editor", enabled: true, available: true } as AppDefinition;
  const waiting: Array<(response: Response) => void> = [];
  let opens = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (String(url).endsWith("/open")) {
      if (++opens % 2 === 0) return new Promise<Response>(resolve => waiting.push(resolve));
      return Response.json({ token: `view-${opens}`, definition: app });
    }
    return Response.json({ apps: [app] });
  });
  const workspace = new AppWorkspaceController({ projectId: "one", onActivate() {}, onEmpty() {} });
  try {
    await workspace.openApp(app); const old = workspace.changeAppView("refresh");
    workspace.setProject("two");
    await workspace.openApp(app); const current = workspace.changeAppView("refresh");
    waiting[0]!(Response.json({ token: "stale", definition: app })); await old;
    assert.equal(workspace.getSnapshot().appBusy, true);
    assert.equal(workspace.getSnapshot().activeAppTab!.transition, "refresh");
    waiting[1]!(Response.json({ token: "current", definition: app })); await current;
    assert.equal(workspace.getSnapshot().appBusy, false);
    assert.equal(workspace.getSnapshot().activeAppTab!.connection!.token, "current");
  } finally { workspace.dispose(); }
});

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openWorkspacePresentation, resolveWorkspaceThemeAccess } from "./workspace-presentation.ts";
import { WorkspaceThemeTransaction, WorkspaceThemeDataStore } from "./workspace-theme-data.ts";
import { workspaceThemeResources } from "../workspace-theme-resources.ts";
import type { WorkspaceBoot } from "../../shared/workspace-presentation.ts";
import { readWorkspaceThemeArchive } from "../../../resources/extension-runtime/workspace-theme-archive.ts";
import { pageZip as themeZip, testFrontend } from "../../../tests/fixtures/workspace-theme.ts";

const theme = (id: string, name = id) => ({
  format: "pinory-workspace-theme" as const, schemaVersion: 4 as const, id, name,
  frontend: {...testFrontend,state:["layout"]},
  wide: { layoutOptions: [{ id: "spacing", name: "Spacing", choices: [
    { id: "normal", name: "Normal" }, { id: "dense", name: "Dense" },
  ] }] },
});

function saved(value: WorkspaceBoot | undefined) {
  assert.ok(value?.kind === "saved");
  return value;
}

const owner = { provider: "local-owner" } as const;
const ownerNative = resolveWorkspaceThemeAccess(false, owner, "host-unrestricted");
const ownerIsolated = resolveWorkspaceThemeAccess(false, owner, "project-isolated");

test("project theme resources are filesystem-owned and stay isolated by layer", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-presentation-"));
  const project = join(root, "project");
  mkdirSync(project);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  try {
    const store = database.scope({ userId: "owner", deviceId: "project:one" }, project, ownerNative);
    assert.ok(store.activeThemeData("standard")?.keys.has("panel-widths"));
    assert.equal(store.activeThemeData("desktop"), undefined);
    assert.equal(store.boot().revision, null, "reading default layout must not create a selection");
    const packageValue = await readWorkspaceThemeArchive(await themeZip(theme("fixture-presentation")));
    const installed = store.installTheme(packageValue, "1.0.0", undefined, undefined, "project");
    assert.equal(installed.key, "project/fixture-presentation");
    assert.equal(store.listThemes().some(item => item.key === installed.key), true);
    const active = saved(store.activate(null, "standard", installed.key, undefined, "project"));
    assert.equal(store.finish(active.revision, active.token, true), undefined);
    assert.ok(store.activeThemeData(installed.key)?.keys.has("layout"));
    assert.equal(store.activeThemeData("standard"), undefined);
    assert.equal(saved(store.preview("project")).installed?.key, installed.key);
    const inspect = new DatabaseSync(join(root, "presentation.sqlite"), { readOnly: true });
    try {
      const snapshot = inspect.prepare("SELECT current_snapshot FROM workspace_presentation WHERE device_id=?").get("project:one");
      assert.ok(snapshot && typeof snapshot.current_snapshot === "string");
      assert.equal(JSON.parse(snapshot.current_snapshot).startup, undefined, "reading and previewing must not restart a theme");
    } finally { inspect.close(); }
    assert.equal(saved(store.boot()).installed?.key, installed.key);
    const updated = store.installTheme(packageValue, "1.0.0", undefined, installed.key, "project");
    assert.notEqual(updated.installation, installed.installation);
    assert.equal(saved(store.boot()).installed?.installation, updated.installation);
    assert.equal(store.removeTheme(installed.key), false);
    store.reset();
    assert.equal(store.boot().kind, "default");
    assert.equal(store.removeTheme(installed.key), true);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("interrupted uninstall restores the package, settings and layout together or finishes their removal", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-uninstall-"));
  const file = join(root, "presentation.sqlite");
  const project = join(root, "project");
  mkdirSync(project);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  openWorkspacePresentation(file).close();
  const resources = workspaceThemeResources(project);
  const id = "fixture-uninstall";
  const item = resources.install(await readWorkspaceThemeArchive(await themeZip(theme(id))), "project");
  const sql = new DatabaseSync(file);
  try {
    const data = new WorkspaceThemeDataStore(sql);
    const layout = data.save(project, id, null, { layout: "original" });
    const prefs = data.savePreferences(id, "project", project, null, {});
    for (const commit of [false, true]) {
      const transaction = new WorkspaceThemeTransaction(sql, file);
      const edit = new WorkspaceThemeDataStore(sql, undefined, undefined, transaction);
      sql.exec("BEGIN IMMEDIATE");
      assert.ok(resources.remove(item.key, transaction));
      assert.ok(edit.removePreferences(id, "project", project));
      edit.removeProjectLayout(id, project);
      sql.exec(commit ? "COMMIT" : "ROLLBACK");
      openWorkspacePresentation(file).close();
      assert.deepEqual(readdirSync(join(project, ".pi", "themes")), commit ? [] : [id]);
      assert.equal(!!resources.get(item.key), !commit);
      assert.deepEqual(data.load(project, id), commit ? { revision: null, data: {} } : layout);
      assert.deepEqual(data.loadPreferences(id, "project", project), commit ? { revision: null, data: {} } : prefs);
      assert.equal(existsSync(join(project, ".pi", "data", `theme.${id}`)), !commit);
    }
  } finally { sql.close(); }
});

test("uninstall leaves an editable theme intact if its layout cannot be safely removed", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-invalid-layout-"));
  const project = join(root, "project");
  mkdirSync(project);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  t.after(() => { database.close(); rmSync(root, { recursive: true, force: true }); });
  const store = database.scope({ userId: "owner", deviceId: "project:one" }, project, ownerNative);
  const id = "fixture-broken";
  const item = store.installTheme(await readWorkspaceThemeArchive(await themeZip(theme(id))));
  const initial = saved(store.activate(null, "standard", item.key, {}, "project"));
  store.finish(initial.revision, initial.token, true);
  saved(store.activate(initial.revision, "standard", undefined, {}, "project"));
  const directory = join(project, ".pi", "data", `theme.${id}`);
  writeFileSync(join(directory, "state.json"), "invalid");
  assert.throws(() => store.removeTheme(item.key), /布局损坏/);
  assert.ok(store.readTheme(item.key));
  assert.ok(existsSync(join(directory, "preferences.json")));
  assert.deepEqual(readdirSync(join(project, ".pi", "themes")), [id]);
});

test("global theme selection is inherited without copying project preferences", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-global-"));
  const first = join(root, "first"), second = join(root, "second");
  mkdirSync(first); mkdirSync(second);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  try {
    const one = database.scope({ userId: "owner", deviceId: "project:first" }, first, ownerNative);
    const two = database.scope({ userId: "owner", deviceId: "project:second" }, second, ownerIsolated);
    const pkg = await readWorkspaceThemeArchive(await themeZip(theme("fixture-global")));
    const installed = one.installTheme(pkg, "1.0.0", undefined, undefined, "global");
    const global = saved(one.activate(null, "standard", installed.key, { palette: undefined }, "global"));
    assert.equal(global.scope, "global");
    assert.equal(saved(two.boot()).installed?.key, installed.key);
    const fromIsolated = saved(two.activate(global.revision, "standard", installed.key, { language: "en" }, "global"));
    assert.equal(fromIsolated.scope, "global");
    assert.deepEqual(saved(one.boot()).preferences, { language: "en" });
    const independent = saved(two.changeScope("project", two.boot().revision));
    assert.equal(independent.scope, "project");
    assert.equal(two.finish(independent.revision, independent.token, true), undefined);
    const data = two.activeThemeData(installed.key)!;
    const layout = data.store.save(second, data.id, null, { layout: "keep" });
    const copy = two.installTheme(pkg, "1.0.0", undefined, undefined, "project");
    assert.equal(two.activate(independent.revision, "standard", copy.key, {}, "global", fromIsolated.revision), undefined);
    assert.equal(two.removeTheme(copy.key), true);
    assert.deepEqual(data.store.load(second, data.id), layout);
    assert.ok(data.store.loadPreferences(data.id, "project", second).revision);
    assert.equal(saved(two.boot()).scope, "project");
    const next = saved(one.activate(fromIsolated.revision, "standard", installed.key, undefined, "global"));
    assert.equal(next.scope, "global");
    assert.equal(saved(two.boot()).scope, "project");
    const follow = saved(two.preview("global"));
    assert.equal(follow.revision, next.revision);
    assert.equal(saved(two.boot()).scope, "project", "preview does not change the project");
    assert.equal(two.changeScope("global", independent.revision, fromIsolated.revision), undefined, "stale global preview");
    assert.equal(saved(two.changeScope("global", independent.revision, next.revision)).scope, "global");
    assert.equal(saved(two.boot()).revision, next.revision, "following does not rewrite global settings");
    const isolated = database.scope({ userId: "owner", deviceId: "project:second" }, second, ownerIsolated);
    assert.equal(isolated.removeTheme(installed.key), false);
    saved(one.activate(next.revision, "standard", undefined, undefined, "global"));
    assert.equal(isolated.removeTheme(installed.key), false);
    assert.equal(one.removeTheme(installed.key), true);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("forgetting a project releases its theme selection without erasing retained files", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-forget-"));
  const project = join(root, "project");
  mkdirSync(project);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  t.after(() => { database.close(); rmSync(root, { recursive: true, force: true }); });
  const store = database.scope({ userId: "owner", deviceId: "project:one" }, project, ownerNative);
  const pkg = await readWorkspaceThemeArchive(await themeZip(theme("fixture-forget")));
  const installed = store.installTheme(pkg);
  const initial = saved(store.activate(null, "standard", installed.key, {}, "project"));
  store.finish(initial.revision, initial.token, true);
  const data = store.activeThemeData(installed.key)!;
  const savedState = data.store.save(project, data.id, null, { layout: "kept" });
  database.forgetProject("one", project);
  assert.equal(store.boot().kind, "default");
  assert.ok(store.readTheme(installed.key));
  assert.deepEqual(data.store.load(project, data.id), savedState);
});

test("recovery stays on standard after a refresh without changing another project's global theme", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-global-recovery-"));
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  try {
    const store = database.scope({ userId: "owner", deviceId: "project:one" }, root, ownerNative);
    const global = saved(store.activate(null, "desktop", undefined, undefined, "global"));
    const failed = saved(store.changeScope("project", global.revision));
    const fallback = store.reject(failed.revision);
    assert.ok(fallback?.kind === "default" && fallback.recovered);
    assert.equal(fallback.scope, "project");
    const reopened = saved(store.boot());
    assert.equal(reopened.preset, "standard");
    assert.equal(reopened.revision, fallback.revision);
    assert.equal(saved(store.preview("global")).preset, "desktop");
    assert.equal(saved(store.changeScope("global", reopened.revision, global.revision)).preset, "desktop");
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("project theme recovery returns the revision used by the next project selection", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-recovery-revision-"));
  const project = join(root, "project");
  mkdirSync(project);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  try {
    const store = database.scope({ userId: "owner", deviceId: "project:recovery" }, project, ownerNative);
    const first = store.installTheme(await readWorkspaceThemeArchive(await themeZip(theme("fixture-first"))));
    const failed = saved(store.activate(null, "standard", first.key, undefined, "project"));
    const fallback = store.finish(failed.revision, failed.token, false);
    assert.ok(fallback?.kind === "default" && fallback.recovered);
    assert.equal(fallback.revision, null);

    const next = store.installTheme(await readWorkspaceThemeArchive(await themeZip(theme("fixture-next"))));
    const selected = store.activate(fallback.revision, "standard", next.key, undefined, "project");
    assert.equal(saved(selected).installed?.key, next.key);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a corrupted project theme selection is cleared and falls back to the global selection", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-corrupt-selection-"));
  const project = join(root, "project");
  const databasePath = join(root, "presentation.sqlite");
  mkdirSync(project);
  const database = openWorkspacePresentation(databasePath);
  const sql = new DatabaseSync(databasePath);
  try {
    const store = database.scope({ userId: "owner", deviceId: "project:recovery" }, project, ownerNative);
    assert.equal(saved(store.activate(null, "desktop", undefined, undefined, "global")).preset, "desktop");
    sql.prepare("INSERT INTO workspace_presentation(user_id,device_id,revision,current_snapshot) VALUES (?,?,?,?)")
      .run("owner", "project:recovery", "damaged-revision", "{");

    const fallback = saved(store.boot());
    assert.equal(fallback.preset, "desktop");
    assert.equal(fallback.scope, "global");
    assert.equal(fallback.inherited, true);
    assert.equal(sql.prepare("SELECT current_snapshot FROM workspace_presentation WHERE user_id=? AND device_id=?")
      .get("owner", "project:recovery")?.current_snapshot, null);
  } finally {
    sql.close();
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("only managed projects with full host access can choose and save the global selection", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-managed-"));
  const project = join(root, "project");
  mkdirSync(project);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  try {
    const identity = { provider: "oidc", access: {} } as const;
    const scope = { userId: "managed", deviceId: "project:managed" };
    const native = database.scope(scope, project, resolveWorkspaceThemeAccess(true, identity, "host-unrestricted"));
    const isolated = database.scope(scope, project, resolveWorkspaceThemeAccess(true, identity, "project-isolated"));
    assert.equal(native.boot().canChooseScope, true);
    assert.equal(saved(native.activate(null, "desktop", undefined, { wallpaper: null }, "global")).scope, "global");
    assert.deepEqual(saved(native.boot()).preferences, { wallpaper: null });
    assert.equal(isolated.boot().canChooseScope, false);
    assert.equal(isolated.boot().kind, "default", "switching to isolation does not inherit the global selection");
    assert.equal(isolated.preview("global"), undefined);
    assert.equal(isolated.changeScope("global", isolated.boot().revision), undefined);
    assert.equal(isolated.activate(isolated.boot().revision, "standard", undefined, {}, "global"), undefined);
    const pkg = await readWorkspaceThemeArchive(await themeZip(theme("fixture-managed")));
    const item = native.installTheme(pkg);
    assert.equal(native.activate(native.boot().revision, "standard", item.key, {}, "global"), undefined);
    const active = saved(isolated.activate(null, "standard", item.key, {}, "project"));
    assert.equal(active.scope, "project");
    assert.equal(active.canChooseScope, false);
    assert.throws(() => isolated.installTheme(pkg, undefined, undefined, undefined, "global"), /无权安装全局主题/);
    const shared = native.installTheme(pkg, undefined, undefined, undefined, "global");
    assert.equal(shared.key, "global/fixture-managed");
    assert.equal(isolated.removeTheme(shared.key), false);
    assert.equal(native.removeTheme(shared.key), true);
    assert.deepEqual(resolveWorkspaceThemeAccess(true, {
      provider: "oidc", access: { delivery: { revision: "restricted", apps: [] } },
    }, "host-unrestricted"), { managed: true, canChooseScope: false, canManageGlobalThemes: false });
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("pending project preferences take precedence over older saved values and finish is repeatable", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-pending-preferences-"));
  const project = join(root, "project");
  mkdirSync(project);
  const database = openWorkspacePresentation(join(root, "presentation.sqlite"));
  try {
    const store = database.scope({ userId: "owner", deviceId: "project:pending" }, project, ownerNative);
    const pkg = await readWorkspaceThemeArchive(await themeZip(theme("fixture-pending")));
    const installed = store.installTheme(pkg, "1.0.0", undefined, undefined, "project");
    const first = { layout: { wide: { spacing: "normal" } } };
    const initial = saved(store.activate(null, "standard", installed.key, first, "project"));
    store.finish(initial.revision, initial.token, true);

    const latest = { layout: { wide: { spacing: "dense" } } };
    const update = saved(store.activate(initial.revision, "standard", installed.key, latest, "project"));
    assert.ok(update.token);
    assert.equal(saved(store.boot()).token, update.token);
    assert.deepEqual(saved(store.boot()).preferences, latest);
    assert.equal(store.finish(update.revision, update.token, true), undefined);
    assert.deepEqual(saved(store.boot()).preferences, latest);
    const retry = saved(store.boot());
    assert.equal(retry.token, undefined, "reading a confirmed theme must not start another activation");
    assert.equal(store.finish(retry.revision, retry.token, true), undefined);
    assert.deepEqual(saved(store.boot()).preferences, latest);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

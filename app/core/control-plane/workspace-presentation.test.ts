import assert from "node:assert/strict";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openWorkspacePresentation } from "./workspace-presentation.ts";
import type { WorkspaceBoot } from "../../shared/workspace-presentation.ts";
import { readWorkspaceThemeArchive } from "../../../resources/extension-runtime/workspace-theme-archive.ts";
import { themeZip, wallpaperPng } from "../../../tests/fixtures/workspace-theme.ts";

const scope = { userId: "owner", deviceId: "desktop" };

const packageTheme = {
  format: "pinory-workspace-theme", schemaVersion: 3, id: "example", name: "示例",
  wide: { layout: {}, density: "compact" }, narrow: { layout: {} },
};

test("new installs stay separate from selection; confirmed replacement refreshes the selected package", async () => {
  const database = openWorkspacePresentation(":memory:");
  try {
    const store = database.scope(scope);
    const phone = database.scope({ ...scope, deviceId: "phone" });
    const other = database.scope({ ...scope, userId: "other" });
    const path = "assets/wall.png", firstImage = wallpaperPng([5, 23, 71]), secondImage = wallpaperPng([31, 55, 82]);
    const definition = { ...packageTheme, wide: { ...packageTheme.wide, wallpaper: path } };
    const install = async (image: Buffer, replace?: string) => store.installTheme(await readWorkspaceThemeArchive(await themeZip(definition, [[path, image]])), undefined, undefined, replace);
    const first = await install(firstImage);
    assert.equal(first.key, phone.listThemes()[0]?.key);
    assert.deepEqual(other.listThemes(), []);
    assert.equal(other.readThemeAsset(first.key, path), undefined);
    assert.equal(other.exportTheme(first.key), undefined);
    assert.deepEqual(Buffer.from(phone.readThemeAsset(first.key, path)!), firstImage);
    assert.equal(other.activate(null, "standard", first.key), undefined);
    assert.deepEqual(store.boot(), { kind: "default", revision: null });
    const active = saved(store.activate(null, "standard", first.key));
    await assert.rejects(install(secondImage), /确认覆盖/);
    assert.equal(saved(store.boot()).installed?.key, first.key);
    const second = await install(secondImage, first.key);
    assert.deepEqual(first.theme, second.theme);
    assert.notEqual(first.key, second.key);
    assert.equal(store.finish(active.revision, active.token, false), undefined);
    const next = saved(store.boot());
    assert.equal(next.installed?.key, second.key);
    assert.equal(store.exportTheme(first.key), undefined);
    assert.deepEqual(store.listThemes().map(entry => entry.key), [second.key]);
    assert.equal(phone.removeTheme(second.key), false);
    assert.equal(store.finish(next.revision, next.token, false)?.kind, "default");
    assert.equal(store.boot().kind, "default");
    assert.deepEqual(Buffer.from(store.exportTheme(second.key)!.assets.get(path)!), secondImage);
    assert.equal(phone.removeTheme(second.key), true);
  } finally { database.close(); }
});

function saved(next: WorkspaceBoot | undefined) {
  assert.ok(next?.kind === "saved");
  return next;
}

test("an interrupted startup preserves the selection and stale failures cannot reset a newer selection", () => {
  const database = openWorkspacePresentation(":memory:");
  try {
    const store = database.scope(scope);
    assert.deepEqual(store.reject(null), {kind: "default", revision: null}, "retrying an unconfigured browser creates no preferences");
    const first = saved(store.activate(null, "desktop"));
    assert.equal(store.reject(null), undefined, "a stale startup cannot clear a theme chosen in another tab");
    const refresh = saved(store.boot());
    assert.equal(refresh.token, first.token);
    assert.equal(refresh.revision, first.revision);
    const next = saved(store.activate(refresh.revision, "desktop", undefined, { palette: "graphite" }));
    assert.equal(store.finish(first.revision, first.token, false), undefined);
    assert.equal(store.reject(first.revision), undefined);
    assert.equal(saved(store.boot()).preferences?.palette, "graphite");
    store.finish(next.revision, next.token, true);
    assert.notEqual(saved(store.boot()).token, next.token);
    assert.equal(store.activate(next.revision, "desktop", undefined, { palette: "not-declared" }), undefined);
    assert.equal(store.activate(next.revision, "desktop", undefined, { wallpaper: "not-declared" }), undefined);
  } finally { database.close(); }
});

test("personal preferences remain separate per theme, package, browser and account", async () => {
  const database = openWorkspacePresentation(":memory:");
  try {
    const store = database.scope(scope);
    const phone = database.scope({ ...scope, deviceId: "phone" });
    const other = database.scope({ ...scope, userId: "other" });
    const pkg = async (name: string, id = packageTheme.id) => readWorkspaceThemeArchive(await themeZip({
      ...packageTheme, name, id, palettes: [{ id: "light", name: "浅色", mode: "light" }, { id: "night", name: "深色", mode: "dark" }],
    }));
    const original = await pkg("原版"), alternate = await pkg("另一主题", "alternate");
    const first = store.installTheme(original).key;
    const second = store.installTheme(alternate).key;
    assert.equal(other.installTheme(original).key, first);
    const use = (preset: "standard" | "desktop", key?: string, preferences?: { palette?: string }) => {
      const next = store.activate(store.boot().revision, preset, key, preferences);
      assert.ok(next);
      if (next.kind === "saved") assert.equal(store.finish(next.revision, next.token, true), undefined);
      return next;
    };
    assert.equal(saved(use("standard", first, { palette: "night" })).preferences?.palette, "night");
    assert.equal(saved(use("desktop", undefined, { palette: "morning" })).preferences?.palette, "morning");
    assert.equal(saved(use("standard", second)).preferences, undefined);
    assert.equal(saved(use("standard", first)).preferences?.palette, "night");
    assert.equal(saved(phone.activate(null, "standard", first)).preferences, undefined);
    assert.equal(saved(other.activate(null, "standard", first)).preferences, undefined);

    const active = saved(store.boot());
    const failed = saved(store.activate(active.revision, "standard", first, { palette: "light" }));
    assert.equal(store.finish(failed.revision, failed.token, false)?.kind, "default");
    assert.equal(saved(use("standard", first)).preferences?.palette, "night", "a failed change does not replace known good preferences");
    assert.equal(saved(use("standard", first, {})).preferences?.palette, undefined);
    assert.equal(saved(use("desktop")).preferences?.palette, "morning");
    assert.equal(saved(use("standard", first)).preferences, undefined);
    use("standard", first, { palette: "night" });
    const phoneActive = saved(phone.boot());
    assert.equal(phone.finish(phoneActive.revision, phoneActive.token, false)?.kind, "default");
    use("standard");
    const revision = store.boot().revision;
    assert.deepEqual(store.reject(revision), {kind:"default", revision});
    assert.equal(saved(use("desktop")).preferences?.palette, "morning", "automatic recovery keeps unrelated customizations");
    use("standard");
    assert.equal(store.removeTheme(first), true);
    assert.equal(store.installTheme(original).key, first);
    assert.equal(saved(use("standard", first)).preferences, undefined);
    store.reset();
    assert.equal(store.boot().kind, "default");
    assert.equal(saved(use("desktop")).preferences, undefined);
  } finally { database.close(); }
});

test("damaged selection resets only this account and device", () => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-workspace-state-"));
  const file = join(directory, "workspace.sqlite");
  const database = openWorkspacePresentation(file);
  const writer = new DatabaseSync(file);
  try {
    const store = database.scope(scope);
    const otherUser = database.scope({ ...scope, userId: "other" });
    const otherDevice = database.scope({ ...scope, deviceId: "phone" });
    const revision = saved(store.activate(null, "desktop")).revision;
    const otherRevision = saved(otherUser.activate(null, "desktop")).revision;
    const phoneRevision = saved(otherDevice.activate(null, "standard", undefined, { palette: "graphite" })).revision;
    // Existing installations can still have an elapsed startup deadline in their database.
    writer.prepare("UPDATE workspace_presentation SET current_snapshot=json_set(current_snapshot,'$.startup.deadline',1) WHERE revision=?").run(revision);
    const late = saved(store.boot());
    assert.equal(late.revision, revision);
    assert.equal(store.finish(revision, late.token, true), undefined);
    assert.equal(saved(store.boot()).revision, revision);
    writer.prepare("UPDATE workspace_presentation SET current_snapshot=? WHERE revision=?").run("{", revision);
    const result = store.boot();
    assert.equal(result.kind, "default");
    assert.equal(result.recovered, true);
    assert.deepEqual(store.boot(), { kind: "default", revision: result.revision });
    assert.equal(otherUser.boot().revision, otherRevision);
    assert.equal(otherDevice.boot().revision, phoneRevision);
  } finally {
    writer.close();
    database.close();
    rmSync(file, { force: true });
    rmdirSync(directory);
  }
});

test("unusable packages can be removed or reinstalled without an old theme interpreter", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-workspace-library-"));
  const file = join(directory, "workspace.sqlite");
  const database = openWorkspacePresentation(file);
  const writer = new DatabaseSync(file);
  try {
    const store = database.scope(scope);
    const other = database.scope({ ...scope, userId: "other" });
    const pkg = await readWorkspaceThemeArchive(await themeZip(packageTheme));
    const first = store.installTheme(pkg, "1.0.0");
    const active = saved(store.activate(null, "standard", first.key));
    const damage = () => writer.prepare("UPDATE workspace_theme_library SET definition='{}' WHERE key=?").run(first.key);
    damage();
    assert.deepEqual(store.listThemes(), [{ key: first.key, version: "1.0.0" }]);
    assert.deepEqual(other.listThemes(), []);
    assert.equal(store.exportTheme(first.key), undefined);
    assert.deepEqual(store.installTheme(pkg), first);
    assert.equal(store.boot().revision, active.revision);
    damage();
    assert.equal(store.removeTheme(first.key), true);
    assert.deepEqual(store.listThemes(), []);
    const reset = store.boot();
    assert.equal(reset.kind, "default");
    assert.equal(reset.recovered, true);
  } finally {
    writer.close();
    database.close();
    rmSync(file, { force: true });
    rmdirSync(directory);
  }
});

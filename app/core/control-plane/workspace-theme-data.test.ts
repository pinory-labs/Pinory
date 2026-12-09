import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { openWorkspacePresentation } from "./workspace-presentation.ts";
import { validateWorkspaceTheme } from "../../../resources/extension-runtime/workspace-theme.ts";

const scope = { userId: "owner", deviceId: "browser" };
const theme = (name: string, id = "fixture") => ({
  theme: validateWorkspaceTheme({
    format: "pinory-workspace-theme", schemaVersion: 3, id, name,
    wide: { layout: {}, ui: { looks: {}, panels: {}, state: ["layout"] } },
  }),
  assets: new Map<string, Uint8Array>(),
});
const directFile = (project: string) => join(project, ".pi", "data", "theme.fixture", "state.json");
const market = { marketId: "market", marketUrl: "https://market.example", packageId: "listing", publisherId: "publisher" };

test("accounts share one project layout; replacing a package and restarting preserve it", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-data-"));
  const a = join(root, "a"), b = join(root, "b"), database = join(root, "theme.sqlite");
  mkdirSync(a); mkdirSync(b);
  let db = openWorkspacePresentation(database);
  try {
    const owner = db.scope(scope);
    const other = db.scope({ ...scope, userId: "other" });
    const first = owner.installTheme(theme("原版"));
    assert.equal(other.installTheme(theme("原版")).key, first.key);
    owner.activate(null, "standard", first.key);
    other.activate(null, "standard", first.key);
    const one = owner.activeThemeData(first.key)!;
    const two = other.activeThemeData(first.key)!;
    const save = one.store.save(a, one.id, null, { layout: { "app:tasks": [80, 120] } }, 1000);
    const bValue = one.store.save(b, one.id, null, { layout: "另一个项目" }, 1001);
    assert.deepEqual(two.store.load(a, two.id), save);
    assert.deepEqual(two.store.load(b, two.id), bValue);
    assert.throws(() => two.store.save(a, two.id, null, {}, 1002), /另一处更新/);
    assert.throws(() => one.store.save(a, one.id, save.revision, {}, 1002), /太快/);
    assert.throws(() => one.store.save(a, one.id, save.revision, { large: Array(40).fill("字".repeat(700)) }, 1400), /64 KiB/);
    assert.throws(() => one.store.save(a, one.id, save.revision, JSON.parse('{"layout":{"__proto__":true}}'), 1400), /格式无效/);
    const updated = two.store.save(a, two.id, save.revision, { layout: { "app:tasks": [100, 120] } }, 1400);
    const file = directFile(a);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).data, updated.data);
    assert.equal(owner.removeTheme(first.key), false);

    assert.throws(() => owner.installTheme(theme("更新版")), /确认覆盖/);
    assert.throws(() => owner.installTheme(theme("更新版"), undefined, undefined, "stale"), /确认覆盖/);
    const next = owner.installTheme(theme("更新版"), undefined, undefined, first.key);
    assert.notEqual(next.key, first.key);
    assert.equal(owner.activeThemeData(first.key), undefined);
    db.close(); db = openWorkspacePresentation(database);
    const restarted = db.scope(scope), remaining = db.scope({ ...scope, userId: "other" });
    assert.deepEqual(restarted.activeThemeData(next.key)!.store.load(a, one.id), updated);
    restarted.activate(restarted.boot().revision, "standard");
    assert.equal(restarted.removeTheme(next.key), true);
    assert.equal(existsSync(file), true, "another account still uses this shared project data");
    remaining.activate(remaining.boot().revision, "standard");
    assert.equal(remaining.removeTheme(first.key, path => path === a), true);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(directFile(b)), true, "uninstall cannot delete data in an inaccessible project");
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("theme origin blocks unrelated replacement and project data reuse; cleanup does not follow links", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-origin-"));
  const a = join(root, "a"), b = join(root, "b"), moved = join(root, "moved");
  mkdirSync(a); mkdirSync(b);
  const db = openWorkspacePresentation(":memory:");
  try {
    const store = db.scope(scope), other = db.scope({ ...scope, userId: "other" });
    const first = store.installTheme(theme("原版"), "1.0.0", market);
    assert.throws(() => store.installTheme(theme("未知商城"), "1.1.0", { ...market, packageId: "other" }, true), /其他来源/);
    assert.throws(() => store.installTheme(theme("本地包"), undefined, undefined, true), /其他来源/);
    assert.throws(() => store.installTheme(theme("冲突内置主题", "desktop")), /内置主题/);
    const local = other.installTheme(theme("本地包"));
    const v1 = store.activate(null, "standard", first.key)!;
    assert.equal(v1.kind, "saved");
    other.activate(null, "standard", local.key);
    const data = store.activeThemeData(first.key)!;
    const saved = data.store.save(a, data.id, null, { layout: ["keep"] });
    data.store.save(b, data.id, null, { layout: "second project" });
    const localData = other.activeThemeData(local.key)!;
    assert.deepEqual(localData.store.load(a, localData.id), { revision: null, data: {} });
    assert.throws(() => localData.store.save(a, localData.id, null, { layout: "overwrite" }), /其他来源/);
    assert.throws(() => store.installTheme(theme("新版"), "1.1.0", market), /确认覆盖/);
    const second = store.installTheme(theme("新版"), "1.1.0", market, true);
    assert.deepEqual(store.themeOrigin(second.key), market);
    assert.deepEqual(store.activeThemeData(second.key)!.store.load(a, data.id), saved);
    assert.equal(store.finish(v1.revision, v1.token, false), undefined);
    store.activate(store.boot().revision, "standard");

    const fileA = directFile(a), fileB = directFile(b);
    const directory = dirname(fileB);
    renameSync(directory, moved);
    symlinkSync(moved, directory, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => data.store.load(b, data.id), /普通目录/);
    assert.throws(() => store.removeTheme(second.key), /普通目录/);
    assert.equal(existsSync(fileA), true, "cleanup preflights every registered project before deletion");
    assert.equal(existsSync(join(moved, "state.json")), true);
    rmSync(directory);
    renameSync(moved, directory);
    assert.equal(store.removeTheme(second.key), true);
    assert.equal(existsSync(fileB), false);
    assert.equal(localData.store.save(a, localData.id, null, { layout: "fresh start" }).data.layout, "fresh start");
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

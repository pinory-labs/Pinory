import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { WorkspaceThemeTransaction, WorkspaceThemeDataStore, workspaceThemeDataSchema } from "./workspace-theme-data.ts";
import { writeJsonAtomic } from "../json-file.ts";

test("interrupted cross-layer writes restore both files unless the selection committed", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-recover-"));
  const project = join(root, "project"), global = join(root, "global"), system = join(root, "system");
  mkdirSync(project);
  const file = join(root, "selection.sqlite");
  const sql = new DatabaseSync(file);
  sql.exec(workspaceThemeDataSchema);
  const data = new WorkspaceThemeDataStore(sql, undefined, { system, global });
  try {
    const original = data.savePreferences("fixture", "global", undefined, null, { palette: "night" });
    const independent = data.savePreferences("fixture", "project", project, null, { palette: "day" });
    for (const commit of [false, true]) {
      sql.exec("BEGIN IMMEDIATE");
      const edit = new WorkspaceThemeDataStore(sql, undefined, { system, global }, new WorkspaceThemeTransaction(sql, file));
      const next = edit.savePreferences("fixture", "global", undefined, original.revision, { palette: "mint" });
      assert.equal(edit.removePreferences("fixture", "project", project), true);
      sql.exec(commit ? "COMMIT" : "ROLLBACK");
      new WorkspaceThemeTransaction(sql, file).recover();
      assert.equal(sql.prepare("SELECT operation FROM workspace_preference_commit").get(), undefined);
      assert.deepEqual(data.loadPreferences("fixture", "global"), commit ? next : original);
      assert.deepEqual(data.loadPreferences("fixture", "project", project), commit ? { revision: null, data: {} } : independent);
    }
  } finally {
    sql.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("theme preferences and layout inherit by layer, then become project-owned", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-data-layers-"));
  const project = join(root, "project"), global = join(root, "global"), system = join(root, "system");
  mkdirSync(project); mkdirSync(global); mkdirSync(system);
  const sql = new DatabaseSync(":memory:");
  sql.exec(workspaceThemeDataSchema);
  const data = new WorkspaceThemeDataStore(sql, undefined, { system, global });
  try {
    const globalPreferences = data.savePreferences("fixture", "global", undefined, null, { palette: "night" }, 1000);
    const globalState = { revision: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", updatedAt: 1000, data: { layout: { task: [40, 80] } } };
    writeJsonAtomic(join(global, "theme.fixture", "state.json"), globalState, { compact: true });
    assert.deepEqual(data.loadPreferencesEffective("fixture", project), globalPreferences);
    assert.deepEqual(data.loadEffective(project, "fixture").data, globalState.data);
    assert.equal(data.loadEffective(project, "fixture").inherited, true);
    const projectPreferences = data.savePreferences("fixture", "project", project, globalPreferences.revision,
      { palette: "day" }, 1300);
    const projectState = data.save(project, "fixture", globalState.revision, { layout: { task: [120, 160] } }, 1300);
    assert.deepEqual(data.loadPreferencesEffective("fixture", project), projectPreferences);
    assert.deepEqual(data.loadEffective(project, "fixture"), projectState);
    const rapidPreferences = data.savePreferences("fixture", "project", project, projectPreferences.revision,
      { palette: "night" }, 1301);
    const rapidState = data.save(project, "fixture", projectState.revision, { layout: { task: [140, 180] } }, 1301);
    assert.deepEqual(data.loadPreferencesEffective("fixture", project), rapidPreferences);
    assert.deepEqual(data.loadEffective(project, "fixture"), rapidState);
    data.savePreferences("fixture", "global", undefined, globalPreferences.revision, { palette: "sunrise" }, 1600);
    assert.equal(data.loadPreferencesEffective("fixture", project).data.palette, "night");
    assert.deepEqual(data.loadEffective(project, "fixture").data, rapidState.data);
  } finally {
    sql.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("theme data rejects symlinked directories and preserves the outside file", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-data-links-"));
  const project = join(root, "project"), system = join(root, "system"), outside = join(root, "outside"), global = join(root, "global");
  mkdirSync(project); mkdirSync(system); mkdirSync(outside);
  mkdirSync(join(outside, "theme.fixture"));
  writeFileSync(join(outside, "theme.fixture", "preferences.json"),
    JSON.stringify({ revision: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", updatedAt: 1, data: { palette: "private" } }));
  symlinkSync(outside, global, process.platform === "win32" ? "junction" : "dir");
  const sql = new DatabaseSync(":memory:");
  try {
    const data = new WorkspaceThemeDataStore(sql, undefined, { system, global });
    assert.deepEqual(data.loadPreferencesEffective("fixture", project), { revision: null, data: {} });
    assert.throws(() => data.savePreferences("fixture", "global", undefined, null, { palette: "overwrite" }), /普通目录/);
    assert.equal(JSON.parse(readFileSync(join(outside, "theme.fixture", "preferences.json"), "utf8")).data.palette, "private");
  } finally {
    sql.close();
    rmSync(root, { recursive: true, force: true });
  }
});

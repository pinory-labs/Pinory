import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateLegacyWorkspaceThemes } from "./workspace-theme-migration.ts";
import { WorkspaceThemeResources } from "../workspace-theme-resources.ts";

const userId = "legacy-owner";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pinory-theme-migration-"));
  const database = new DatabaseSync(join(root, "control.sqlite"));
  const project = join(root, "project");
  const resources = new WorkspaceThemeResources({ system: join(root, "system"), global: join(root, "global"), project });
  database.exec(`
    CREATE TABLE workspace_presentation (
      user_id TEXT NOT NULL, device_id TEXT NOT NULL, revision TEXT NOT NULL, current_snapshot TEXT,
      PRIMARY KEY (user_id,device_id)
    ) STRICT;
    CREATE TABLE workspace_theme_library (
      user_id TEXT NOT NULL, key TEXT NOT NULL, definition TEXT NOT NULL, release_version TEXT,
      PRIMARY KEY (user_id,key)
    ) STRICT;
    CREATE TABLE workspace_theme_asset (
      user_id TEXT NOT NULL, theme_key TEXT NOT NULL, path TEXT NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY (user_id,theme_key,path)
    ) STRICT;
  `);
  const theme = {
    format: "pinory-workspace-theme" as const,
    schemaVersion: 3 as const,
    localization: { defaultLanguage: "en", catalogs: { en: { title: "Migration Example" } } },
    id: "migration-example",
    name: "Migration Example",
    wide: { layout: {} },
  };
  const definition = JSON.stringify(theme);
  const themeKey = createHash("sha256").update(definition).digest("hex");
  database.prepare("INSERT INTO workspace_theme_library VALUES (?,?,?,?)")
    .run(userId, themeKey, definition, "1.0.0");
  return {
    root, database, project, resources, themeKey,
    select(deviceId: string, snapshot: Record<string, unknown>) {
      database.prepare("INSERT INTO workspace_presentation VALUES (?,?,?,?)")
        .run(userId, deviceId, randomUUID(), JSON.stringify({ version: 1, ...snapshot }));
    },
    close() {
      database.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("custom programs remain intact when a plain page cannot represent them",()=>{
  const state=fixture();
  try {
    const {database,project,resources}=state;
    const definition=JSON.stringify({format:"pinory-workspace-theme",schemaVersion:3,id:"custom",name:"Custom",wide:{layout:{windows:true}}});
    const key=createHash("sha256").update(definition).digest("hex");
    database.prepare("UPDATE workspace_theme_library SET key=?,definition=?").run(key,definition);
    state.select("browser",{preset:"standard",themeKey:key});
    assert.equal(migrateLegacyWorkspaceThemes(database,userId,"project:one",project,false,resources),"conflict");
    assert.equal(database.prepare("SELECT definition FROM workspace_theme_library").get()?.definition,definition);
    assert.deepEqual(resources.list(),[]);
  } finally { state.close(); }
});

test("built-in preferences migrate with no installed ZIP and never overwrite project choices on restart", () => {
  const state = fixture();
  try {
    const { database, project, resources, root } = state;
    database.exec(`DELETE FROM workspace_theme_library;
      CREATE TABLE workspace_theme_preferences(user_id TEXT, device_id TEXT, theme TEXT, preferences TEXT)`);
    database.prepare("INSERT INTO workspace_theme_preferences VALUES(?,?,?,?)")
      .run(userId, "browser", "desktop", JSON.stringify({ palette: "graphite" }));
    state.select("browser", { preset: "desktop" });
    state.select("project:one", { preset: "standard", scope: "project" });
    const roots = { system: join(root, "defaults"), global: join(root, "data") };
    for (let run = 0; run < 2; run++)
      assert.equal(migrateLegacyWorkspaceThemes(database, userId, "project:one", project, false, resources, roots), undefined);
    assert.equal(JSON.parse(readFileSync(join(roots.global, "theme.desktop", "preferences.json"), "utf8")).data.palette, "graphite");
    const selected = database.prepare("SELECT json_extract(current_snapshot,'$.preset') AS preset FROM workspace_presentation WHERE device_id=?");
    assert.equal(selected.get("theme")?.preset, "desktop");
    assert.equal(selected.get("project:one")?.preset, "standard");
    assert.equal(selected.get("browser"), undefined);
  } finally { state.close(); }
});

test("managed browser choices are not assigned to the first project that opens", () => {
  const state = fixture();
  try {
    const { database, project, resources } = state;
    state.select("browser", { preset: "standard", themeKey: state.themeKey });
    assert.equal(migrateLegacyWorkspaceThemes(database, userId, "project:other", project, true, resources), "ownership");
    assert.equal(database.prepare("SELECT 1 FROM workspace_presentation WHERE device_id='project:other'").get(), undefined);
    mkdirSync(project);
    const stat = statSync(project, { bigint: true });
    database.exec("CREATE TABLE workspace_theme_project_data(theme_id TEXT, project_path TEXT, root_identity TEXT)");
    database.prepare("INSERT INTO workspace_theme_project_data VALUES(?,?,?)")
      .run("migration-example", project, `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`);
    assert.equal(migrateLegacyWorkspaceThemes(database, userId, "project:one", project, true, resources), undefined);
    const row = database.prepare("SELECT current_snapshot FROM workspace_presentation WHERE device_id='project:one'").get();
    assert.equal(JSON.parse(String(row?.current_snapshot)).themeKey, "project/migration-example");
  } finally { state.close(); }
});

test("consistent personal theme data migrates to the global resource layer", () => {
  const state = fixture();
  try {
    const snapshot = { preset: "standard", themeKey: state.themeKey };
    state.select("browser-one", snapshot);
    state.select("browser-two", snapshot);

    assert.equal(migrateLegacyWorkspaceThemes(state.database, userId, "project:one", state.project, false, state.resources), undefined);
    const converted = state.resources.get("global/migration-example")?.theme;
    assert.equal(converted?.id, "migration-example");
    assert.equal(converted.schemaVersion, 4);
    assert.equal(converted.localization?.catalogs.en?.title, "Migration Example");
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_theme_library").get()?.count, 0);
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_presentation WHERE user_id=?").get(userId)?.count, 0);
    const selected = state.database.prepare("SELECT current_snapshot FROM workspace_presentation WHERE user_id=? AND device_id=?")
      .get("workspace-global", "theme");
    assert.ok(selected && typeof selected.current_snapshot === "string");
    assert.deepEqual(JSON.parse(selected.current_snapshot), {
      version: 1, preset: "standard", scope: "global", themeKey: "global/migration-example",
    });
  } finally {
    state.close();
  }
});

test("selection and legacy record cleanup commit together and can retry after a cleanup failure", () => {
  const state = fixture();
  try {
    state.select("browser-one", { preset: "standard", themeKey: state.themeKey });
    state.select("browser-two", { preset: "standard", themeKey: state.themeKey });
    state.database.exec(`CREATE TRIGGER reject_legacy_cleanup BEFORE DELETE ON workspace_theme_library
      BEGIN SELECT RAISE(ABORT, 'cleanup blocked'); END;`);
    assert.throws(() => migrateLegacyWorkspaceThemes(state.database, userId, "project:one", state.project, false,
      state.resources), /cleanup blocked/);
    assert.equal(state.database.prepare("SELECT 1 FROM workspace_presentation WHERE user_id='workspace-global'").get(), undefined);
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_presentation WHERE user_id=?").get(userId)?.count, 2);
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_theme_library").get()?.count, 1);
    state.database.exec("DROP TRIGGER reject_legacy_cleanup");
    assert.equal(migrateLegacyWorkspaceThemes(state.database, userId, "project:one", state.project, false, state.resources), undefined);
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_presentation WHERE user_id=?").get(userId)?.count, 0);
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_theme_library").get()?.count, 0);
    assert.ok(state.database.prepare("SELECT 1 FROM workspace_presentation WHERE user_id='workspace-global' AND device_id='theme'").get());
  } finally { state.close(); }
});

test("conflicting device selections preserve legacy packages and records for review", () => {
  const state = fixture();
  try {
    const roots = { system: join(state.root, "defaults"), global: join(state.root, "data") };
    state.database.exec("CREATE TABLE workspace_theme_preferences(user_id TEXT, device_id TEXT, theme TEXT, preferences TEXT)");
    state.database.prepare("INSERT INTO workspace_theme_preferences VALUES(?,?,?,?)")
      .run(userId, "browser-two", "desktop", JSON.stringify({ palette: "graphite" }));
    state.select("browser-one", { preset: "standard", themeKey: state.themeKey });
    state.select("browser-two", { preset: "desktop" });

    assert.equal(migrateLegacyWorkspaceThemes(state.database, userId, "project:one", state.project, false, state.resources, roots), "conflict");
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_theme_preferences").get()?.count, 1);
    assert.ok(state.resources.get("global/migration-example"));
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_theme_library").get()?.count, 1);
    assert.equal(state.database.prepare("SELECT count(*) AS count FROM workspace_presentation WHERE user_id=?").get(userId)?.count, 2);
  } finally {
    state.close();
  }
});

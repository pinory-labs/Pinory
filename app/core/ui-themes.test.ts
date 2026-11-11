import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultUiTheme, type UiTheme } from "../shared/ui-theme.ts";
import { listUiThemes, readUiThemeSelection, writeUiThemeSelection, type UiThemeDirectories } from "./ui-themes.ts";
import { resourceThemesDir } from "./paths.ts";

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "pinory-ui-themes-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directories: UiThemeDirectories = {
    builtin: join(root, "resources", "themes"), global: join(root, "userdata", ".pi", "themes"),
    project: join(root, "project", ".pi", "themes"), agentDir: join(root, "userdata", ".pi")
  };
  for (const directory of [directories.builtin, directories.global, directories.project!, join(root, "project", ".pi")]) mkdirSync(directory, { recursive: true });
  return { root, directories, projectDir: join(root, "project") };
}

function theme(id: string, name: string, accent: string): UiTheme {
  const value = structuredClone(defaultUiTheme);
  value.id = id; value.name = name;
  value.colors.light.accent = accent; value.colors.dark.accent = accent;
  return value;
}

function saveTheme(directory: string, value: UiTheme) {
  const themeDirectory = join(directory, value.id);
  mkdirSync(themeDirectory, { recursive: true });
  writeFileSync(join(themeDirectory, "theme.json"), JSON.stringify(value));
}

test("shipped themes use the per-theme manifest directory contract", t => {
  const { root } = fixture(t);
  const catalog = listUiThemes({
    builtin: resourceThemesDir,
    global: join(root, "empty-global"),
    agentDir: join(root, "empty-agent")
  });
  assert.deepEqual(catalog.issues, []);
  assert.deepEqual(catalog.global.map(item => item.id).sort(), ["default", "ember", "rose"]);
  assert.equal(catalog.global.find(item => item.id === "rose")?.colors.dark.sidebarSurface, "#292126");
});

test("theme catalogs merge built-in, global, and project layers by ID", t => {
  const { directories } = fixture(t);
  saveTheme(directories.builtin, theme("shared", "Built in", "#111111"));
  saveTheme(directories.builtin, theme("built", "Built only", "#222222"));
  saveTheme(directories.global, theme("shared", "Global", "#333333"));
  saveTheme(directories.global, theme("global", "Global only", "#444444"));
  saveTheme(directories.project!, theme("shared", "Project", "#555555"));
  saveTheme(directories.project!, theme("project", "Project only", "#666666"));

  const catalog = listUiThemes(directories);
  assert.equal(catalog.global.find(item => item.id === "shared")?.name, "Global");
  assert.equal(catalog.global.find(item => item.id === "shared")?.source, "global");
  assert.equal(catalog.project.find(item => item.id === "shared")?.name, "Project");
  assert.equal(catalog.project.find(item => item.id === "shared")?.source, "project");
  assert.deepEqual(catalog.global.map(item => item.id).sort(), ["built", "default", "global", "shared"]);
  assert.deepEqual(catalog.project.map(item => item.id).sort(), ["built", "default", "global", "project", "shared"]);
});

test("project selection overrides global selection and inherits after it is cleared", t => {
  const { directories, projectDir } = fixture(t);
  saveTheme(directories.builtin, theme("default", "Pinory", "#2563eb"));
  saveTheme(directories.global, theme("global", "Global", "#b84c3a"));
  saveTheme(directories.project!, theme("project", "Project", "#356f91"));
  let selected = writeUiThemeSelection({ directories, projectDir, scope: "global", themeId: "global" });
  assert.equal(selected.effectiveThemeId, "global");
  assert.equal(selected.theme.colors.light.accent, "#b84c3a");
  selected = writeUiThemeSelection({ directories, projectDir, scope: "project", themeId: "project" });
  assert.equal(selected.globalThemeId, "global");
  assert.equal(selected.projectThemeId, "project");
  assert.equal(selected.effectiveThemeId, "project");
  assert.equal(selected.theme.source, "project");
  selected = writeUiThemeSelection({ directories, projectDir, scope: "project", themeId: null });
  assert.equal(selected.projectThemeId, null);
  assert.equal(selected.effectiveThemeId, "global");
  const reloaded = readUiThemeSelection(directories, projectDir);
  assert.equal(reloaded.globalThemeId, "global");
  assert.equal(reloaded.projectThemeId, null);
  assert.equal(reloaded.effectiveThemeId, "global");
});

test("same-ID project skin replaces global and built-in palettes for its selected project", t => {
  const { directories, projectDir } = fixture(t);
  saveTheme(directories.builtin, theme("shared", "Built in", "#111111"));
  saveTheme(directories.global, theme("shared", "Global", "#222222"));
  saveTheme(directories.project!, theme("shared", "Project", "#333333"));
  writeUiThemeSelection({ directories, projectDir, scope: "global", themeId: "shared" });
  const selected = writeUiThemeSelection({ directories, projectDir, scope: "project", themeId: "shared" });
  assert.equal(selected.theme.name, "Project");
  assert.equal(selected.theme.colors.light.accent, "#333333");
});

test("inheriting the global theme ID still resolves the project's same-ID theme first", t => {
  const { directories, projectDir } = fixture(t);
  saveTheme(directories.global, theme("shared", "Global", "#222222"));
  saveTheme(directories.project!, theme("shared", "Project", "#333333"));
  writeUiThemeSelection({ directories, projectDir, scope: "global", themeId: "shared" });
  const selected = readUiThemeSelection(directories, projectDir);
  assert.equal(selected.projectThemeId, null);
  assert.equal(selected.effectiveThemeId, "shared");
  assert.equal(selected.theme.source, "project");
  assert.equal(selected.theme.colors.light.accent, "#333333");
  const global = readUiThemeSelection(directories);
  assert.equal(global.theme.source, "global");
  assert.equal(global.theme.colors.light.accent, "#222222");
});

test("selection changes preserve unrelated Pi settings and cannot select out-of-scope themes", t => {
  const { directories, projectDir } = fixture(t);
  saveTheme(directories.builtin, theme("default", "Pinory", "#2563eb"));
  saveTheme(directories.project!, theme("local", "Project only", "#444444"));
  writeFileSync(join(directories.agentDir, "settings.json"), JSON.stringify({ pinory: { web: { port: 1234 } }, extensions: { enabled: true } }));
  assert.throws(() => writeUiThemeSelection({ directories, projectDir, scope: "global", themeId: "local" }), /不存在/);
  assert.throws(() => writeUiThemeSelection({ directories, projectDir, scope: "global", themeId: "default", allowGlobal: false }), /隔离项目只能修改当前项目主题/);
  writeUiThemeSelection({ directories, projectDir, scope: "global", themeId: "default" });
  const saved = JSON.parse(readFileSync(join(directories.agentDir, "settings.json"), "utf8"));
  assert.deepEqual(saved, { pinory: { web: { port: 1234 }, appearance: { themeId: "default" } }, extensions: { enabled: true } });
});

test("invalid theme colors and unsafe CSS values are excluded", t => {
  const { directories } = fixture(t);
  const invalid = theme("unsafe", "Unsafe", "#123456");
  (invalid.colors.light as Record<string, string>).accent = "red; background-image:url(javascript:alert(1))";
  mkdirSync(join(directories.builtin, "unsafe"));
  writeFileSync(join(directories.builtin, "unsafe", "theme.json"), JSON.stringify(invalid));
  mkdirSync(join(directories.global, "bad-name"));
  writeFileSync(join(directories.global, "bad-name", "theme.json"), JSON.stringify(theme("different", "Wrong folder", "#123456")));
  const catalog = listUiThemes(directories);
  assert.equal(catalog.project.some(item => item.id === "unsafe"), false);
  assert.equal(catalog.issues.length, 2);
});

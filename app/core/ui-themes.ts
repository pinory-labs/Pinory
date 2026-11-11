import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defaultUiTheme, isUiTheme, type UiTheme, type UiThemeSource } from "../shared/ui-theme.ts";
import { isSettingsRecord, readSettingsRecord } from "./extension-settings.ts";
import { writeJsonAtomic } from "./json-file.ts";

const themeManifestName = "theme.json";
const maxThemeFileBytes = 32 * 1024;
const maxThemeFilesPerLayer = 256;
const themeIdPattern = /^[a-z][a-z0-9-]{0,47}$/;

export type UiThemeDirectories = { builtin: string; global: string; project?: string; agentDir: string };
export type UiThemeCatalogEntry = UiTheme & { source: UiThemeSource };
export type UiThemeCatalog = { global: UiThemeCatalogEntry[]; project: UiThemeCatalogEntry[]; issues: string[] };
export type UiThemeSelection = { globalThemeId: string; projectThemeId: string | null; effectiveThemeId: string; theme: UiThemeCatalogEntry };

function readLayer(directory: string, source: UiThemeSource, issues: string[]): Map<string, UiThemeCatalogEntry> {
  const themes = new Map<string, UiThemeCatalogEntry>();
  let entries: string[];
  try { entries = readdirSync(directory).filter(name => themeIdPattern.test(name)).sort(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return themes;
    issues.push(`${source}: ${error instanceof Error ? error.message : String(error)}`);
    return themes;
  }
  if (entries.length > maxThemeFilesPerLayer) {
    issues.push(`${source}: 最多读取 ${maxThemeFilesPerLayer} 个主题文件`);
    entries = entries.slice(0, maxThemeFilesPerLayer);
  }
  for (const id of entries) {
    const themeDirectory = join(directory, id);
    const path = join(themeDirectory, themeManifestName);
    try {
      const directoryStat = lstatSync(themeDirectory);
      const stat = lstatSync(path);
      if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || !stat.isFile() || stat.isSymbolicLink() || stat.size > maxThemeFileBytes)
        throw new Error("主题目录或 theme.json 文件类型、大小不符合要求");
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!isUiTheme(value) || id !== value.id) throw new Error("主题格式无效或目录名与主题 ID 不一致");
      themes.set(value.id, { ...value, source });
    } catch (error) {
      issues.push(`${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return themes;
}

function readNamedTheme(directory: string, id: string, source: UiThemeSource): UiThemeCatalogEntry | undefined {
  if (!themeIdPattern.test(id)) return undefined;
  const themeDirectory = join(directory, id);
  const file = join(themeDirectory, themeManifestName);
  try {
    const directoryStat = lstatSync(themeDirectory);
    const stat = lstatSync(file);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || !stat.isFile() || stat.isSymbolicLink() || stat.size > maxThemeFileBytes) return undefined;
    const value: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isUiTheme(value) || value.id !== id) return undefined;
    return { ...value, source };
  } catch { return undefined; }
}

function mergeLayers(...layers: Map<string, UiThemeCatalogEntry>[]): UiThemeCatalogEntry[] {
  const merged = new Map<string, UiThemeCatalogEntry>();
  for (const layer of layers) for (const [id, theme] of layer) merged.set(id, theme);
  merged.set("default", merged.get("default") ?? { ...defaultUiTheme, source: "builtin" });
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
}

export function listUiThemes(directories: UiThemeDirectories): UiThemeCatalog {
  const issues: string[] = [];
  const builtin = readLayer(directories.builtin, "builtin", issues);
  const global = readLayer(directories.global, "global", issues);
  const project = directories.project ? readLayer(directories.project, "project", issues) : new Map<string, UiThemeCatalogEntry>();
  return {
    global: mergeLayers(builtin, global),
    project: mergeLayers(builtin, global, project),
    issues
  };
}

function selection(settingsPath: string): string | undefined {
  const settings = readSettingsRecord(settingsPath);
  const pinory = isSettingsRecord(settings.pinory) ? settings.pinory : {};
  const appearance = isSettingsRecord(pinory.appearance) ? pinory.appearance : {};
  const themeId = appearance.themeId;
  return typeof themeId === "string" && themeIdPattern.test(themeId) ? themeId : undefined;
}

function findTheme(themeId: string, directories: UiThemeDirectories): UiThemeCatalogEntry | undefined {
  for (const [directory, source] of [
    ...(directories.project ? [[directories.project, "project"] as const] : []),
    [directories.global, "global"] as const,
    [directories.builtin, "builtin"] as const
  ]) {
    const theme = readNamedTheme(directory, themeId, source);
    if (theme) return theme;
  }
  return themeId === "default" ? { ...defaultUiTheme, source: "builtin" } : undefined;
}

export function readUiThemeSelection(directories: UiThemeDirectories, projectDir?: string): UiThemeSelection {
  const storedGlobalId = selection(join(directories.agentDir, "settings.json"));
  const globalThemeId = storedGlobalId && findTheme(storedGlobalId, { ...directories, project: undefined }) ? storedGlobalId : "default";
  const storedProjectId = projectDir ? selection(join(projectDir, ".pi", "settings.json")) : undefined;
  const projectThemeId = storedProjectId && findTheme(storedProjectId, directories) ? storedProjectId : null;
  const effectiveThemeId = projectThemeId ?? globalThemeId;
  const theme = findTheme(effectiveThemeId, { ...directories, project: projectDir ? directories.project : undefined })
    ?? findTheme(globalThemeId, { ...directories, project: undefined })
    ?? { ...defaultUiTheme, source: "builtin" as const };
  return { globalThemeId, projectThemeId, effectiveThemeId: theme.id, theme };
}

export function writeUiThemeSelection(options: {
  directories: UiThemeDirectories;
  projectDir: string;
  scope: "global" | "project";
  themeId: string | null;
  allowGlobal?: boolean;
}): UiThemeSelection {
  const { directories, projectDir, scope, themeId, allowGlobal = true } = options;
  if (scope === "global" && !allowGlobal) throw new Error("隔离项目只能修改当前项目主题。");
  if (themeId !== null && !themeIdPattern.test(themeId)) throw new Error("主题 ID 无效");
  if (scope === "project" && themeId === null) {
    // A missing project value inherits the global selection.
  } else {
    const catalog = listUiThemes(scope === "global" ? { ...directories, project: undefined } : directories);
    const available = scope === "global" ? catalog.global : catalog.project;
    if (!themeId || !available.some(theme => theme.id === themeId)) throw new Error("所选主题不存在或当前范围不可用");
  }

  const file = join(scope === "global" ? directories.agentDir : join(projectDir, ".pi"), "settings.json");
  const settings = readSettingsRecord(file);
  const pinory = isSettingsRecord(settings.pinory) ? { ...settings.pinory } : {};
  const appearance = isSettingsRecord(pinory.appearance) ? { ...pinory.appearance } : {};
  if (themeId === null) delete appearance.themeId;
  else appearance.themeId = themeId;
  if (Object.keys(appearance).length) pinory.appearance = appearance;
  else delete pinory.appearance;
  if (Object.keys(pinory).length) settings.pinory = pinory;
  else delete settings.pinory;
  writeJsonAtomic(file, settings);
  return readUiThemeSelection(directories, projectDir);
}

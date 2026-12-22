import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, parse, resolve } from "node:path";
import { assertCustomWorkspaceThemeId, parseWorkspaceTheme, workspaceThemeAssetPaths, workspaceThemeDocuments, workspaceThemeFileLimit, workspaceThemeId } from "../../resources/extension-runtime/workspace-theme.ts";
import { WorkspaceThemeValidationError } from "../../resources/extension-runtime/workspace-theme-validation.ts";
import { ThemeLocaleFiles, themeLocaleLimit } from "../../resources/extension-runtime/workspace-theme-text.ts";
import type { WorkspaceThemePackage } from "../../resources/extension-runtime/workspace-theme-archive.ts";
import type { InstalledWorkspaceTheme, WorkspaceThemeLibraryEntry, WorkspaceThemeLayer } from "../shared/workspace-presentation.ts";
import { defaultProjectDir, agentDir, resourcesDir } from "./paths.ts";
import { readResourceOrigin, originFile, type ManagedResourceOrigin } from "./installation-identity.ts";
import { resourceOriginKey, type ResourceOrigin } from "./resource-origin.ts";
import type { WorkspaceThemeTransaction } from "./control-plane/workspace-theme-data.ts";

type Roots = Readonly<{ system: string; global: string; project?: string }>;

type ThemeOriginRecord = ManagedResourceOrigin & { releaseVersion?: string };

export class WorkspaceThemeReplaceRequired extends Error {
  readonly key: string;
  constructor(key: string) {
    super("此主题 ID 已安装。确认覆盖后再安装，项目布局会保留。");
    this.key = key;
  }
}

export function workspaceThemeKey(layer: WorkspaceThemeLayer, id: string): string {
  return `${layer}/${id}`;
}

function parseKey(key: string): { layer: WorkspaceThemeLayer; id: string } | undefined {
  const match = /^(system|global|project)\/([a-z][a-z0-9-]{0,47})$/.exec(key);
  return match ? { layer: match[1] as WorkspaceThemeLayer, id: match[2]! } : undefined;
}

function readRegularFile(path: string, limit: number): Buffer | undefined {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) return;
    return readFileSync(path);
  } catch { return; }
}

function readThemeAssetFile(directory: string, assetPath: string): Buffer | undefined {
  if (assetPath.includes("\\") || isAbsolute(assetPath)) return;
  const parts = assetPath.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return;
  let current = directory;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    } catch { return; }
  }
  return readRegularFile(join(current, parts.at(-1)!), 4 * 1024 * 1024);
}

function readOrigin(path: string): ThemeOriginRecord | undefined {
  return readResourceOrigin(path) as ThemeOriginRecord | undefined;
}

function readThemeLocales(directory: string) {
  const locales = new ThemeLocaleFiles();
  const root = join(directory, "locales");
  try {
    const stat = lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Invalid theme locales directory");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return locales;
    throw cause;
  }
  for (const name of readdirSync(root).sort()) {
    const bytes = readRegularFile(join(root, name), themeLocaleLimit);
    if (!bytes) throw new Error(`Invalid locale file: ${name}`);
    locales.add(`locales/${name}`, bytes);
  }
  return locales;
}

function ensureDirectoryTree(path: string, create: boolean): boolean {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const segment of absolute.slice(root.length).split(/[\\/]+/).filter(Boolean)) {
    current = join(current, segment);
    try {
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) return false;
      try { mkdirSync(current, { mode: 0o700 }); }
      catch (mkdirError) { if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError; }
      const stat = lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    }
  }
  return true;
}

function digest(pkg: WorkspaceThemePackage): string {
  const hash = createHash("sha256").update(JSON.stringify(pkg.theme));
  for (const path of workspaceThemeAssetPaths(pkg.theme)) {
    const bytes = pkg.assets.get(path);
    if (!bytes) throw new Error(`主题包缺少资源：${path}`);
    hash.update("\0").update(path).update("\0").update(bytes);
  }
  return hash.digest("hex");
}

/** Resolves theme packages from the same three resource layers used elsewhere. */
export class WorkspaceThemeResources {
  private readonly roots: Roots;

  constructor(roots: Roots = {
    system: join(resourcesDir, "themes"),
    global: join(agentDir, "themes"),
    project: undefined,
  }) {
    this.roots = roots;
  }

  withProject(projectDir: string): WorkspaceThemeResources {
    return new WorkspaceThemeResources({ ...this.roots, project: join(resolve(projectDir), ".pi", "themes") });
  }

  private root(layer: WorkspaceThemeLayer): string | undefined {
    return this.roots[layer];
  }

  private directory(layer: WorkspaceThemeLayer, id: string): string | undefined {
    if (!workspaceThemeId.test(id)) return;
    const root = this.root(layer);
    return root ? join(root, id) : undefined;
  }

  private readDirectory(layer: WorkspaceThemeLayer, id: string): InstalledWorkspaceTheme | undefined {
    const directory = this.directory(layer, id);
    if (!directory || !ensureDirectoryTree(directory, false)) return;
    try {
      const entry = lstatSync(directory, { bigint: true });
      if (!entry.isDirectory() || entry.isSymbolicLink()) return;
      const manifest = readRegularFile(join(directory, "theme.json"), workspaceThemeFileLimit);
      if (!manifest) return;
      const theme = parseWorkspaceTheme(new TextDecoder("utf-8", { fatal: true }).decode(manifest), readThemeLocales(directory));
      if (theme.id !== id) return;
      if (layer !== "system") assertCustomWorkspaceThemeId(id);
      const origin = readOrigin(directory);
      return {
        key: workspaceThemeKey(layer, id),
        // Install replaces the directory atomically, even for a local ZIP with no release version.
        installation: `${entry.ino}:${entry.birthtimeNs}`,
        theme,
        ...(origin?.releaseVersion ? { version: origin.releaseVersion } : {}),
        layer,
      };
    } catch { return; }
  }

  list(): WorkspaceThemeLibraryEntry[] {
    const entries: WorkspaceThemeLibraryEntry[] = [];
    for (const layer of ["system", "global", "project"] as const) {
      const root = this.root(layer);
      if (!root) continue;
      if (!ensureDirectoryTree(root, false)) continue;
      for (const item of readdirSync(root, { withFileTypes: true })) {
        if (!item.isDirectory() || item.isSymbolicLink() || !workspaceThemeId.test(item.name)) continue;
        const key = workspaceThemeKey(layer, item.name);
        entries.push(this.readDirectory(layer, item.name) ?? { key, layer });
      }
    }
    return entries;
  }

  get(key: string): InstalledWorkspaceTheme | undefined {
    const parsed = parseKey(key);
    return parsed ? this.readDirectory(parsed.layer, parsed.id) : undefined;
  }

  origin(key: string): ResourceOrigin | undefined {
    const parsed = parseKey(key);
    const directory = parsed && this.directory(parsed.layer, parsed.id);
    return directory && ensureDirectoryTree(directory, false) ? readOrigin(directory) : undefined;
  }

  readAsset(key: string, path: string): Uint8Array | undefined {
    const parsed = parseKey(key);
    if (!parsed) return;
    const installed = this.readDirectory(parsed.layer, parsed.id);
    if (!installed || !workspaceThemeAssetPaths(installed.theme).includes(path)) return;
    const directory = this.directory(parsed.layer, parsed.id)!;
    return readThemeAssetFile(directory, path);
  }

  export(key: string): WorkspaceThemePackage | undefined {
    const parsed = parseKey(key);
    if (!parsed) return;
    const installed = this.readDirectory(parsed.layer, parsed.id);
    if (!installed) return;
    const directory = this.directory(parsed.layer, parsed.id)!;
    const assets = new Map<string, Uint8Array>();
    for (const path of workspaceThemeAssetPaths(installed.theme)) {
      const bytes = readThemeAssetFile(directory, path);
      if (!bytes) return;
      assets.set(path, bytes);
    }
    return { theme: installed.theme, assets };
  }

  install(pkg: WorkspaceThemePackage, layer: Exclude<WorkspaceThemeLayer, "system">, version?: string,
    source?: ResourceOrigin, overwrite?: boolean | string): InstalledWorkspaceTheme {
    const { theme } = pkg;
    assertCustomWorkspaceThemeId(theme.id);
    const root = this.root(layer);
    if (!root) throw new Error("安装主题需要当前项目");
    if (layer === "project" && !this.roots.project) throw new Error("项目主题缺少项目目录");
    const target = this.directory(layer, theme.id)!;
    const origin = source ? { ...source, version: version ?? "0.0.0", sha256: digest(pkg), ...(version ? { releaseVersion: version } : {}) } : undefined;
    const prior = this.readDirectory(layer, theme.id);
    if (existsSync(target) && !prior) throw new WorkspaceThemeValidationError("同 ID 主题目录不完整或无效。请先检查或移走原目录。");
    const priorOrigin = readOrigin(target);
    if (existsSync(join(target, originFile)) && !priorOrigin) {
      throw new WorkspaceThemeValidationError("此主题的安装来源记录损坏，请先检查原目录。");
    }
    if (prior && resourceOriginKey(priorOrigin) !== resourceOriginKey(source)) {
      throw new WorkspaceThemeValidationError("此主题 ID 已被其他来源使用，请先在主题设置中移除原安装。");
    }
    if (prior && overwrite !== true && overwrite !== prior.key) throw new WorkspaceThemeReplaceRequired(prior.key);

    if (!ensureDirectoryTree(root, true)) throw new Error("主题目录及其上级必须是普通目录");
    const stage = join(root, `.${theme.id}.stage-${randomUUID()}`);
    const backup = join(root, `.${theme.id}.backup-${randomUUID()}`);
    mkdirSync(stage, { mode: 0o700 });
    try {
      for (const [path, text] of workspaceThemeDocuments(theme)) {
        const file = join(stage, path);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(file, text, { flag: "wx", mode: 0o600 });
      }
      for (const path of workspaceThemeAssetPaths(theme)) {
        const bytes = pkg.assets.get(path);
        if (!bytes) throw new Error(`主题包缺少资源：${path}`);
        const file = join(stage, ...path.split("/"));
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
      }
      if (origin) writeFileSync(join(stage, originFile), JSON.stringify(origin), { flag: "wx", mode: 0o600 });
      if (prior) renameSync(target, backup);
      try { renameSync(stage, target); }
      catch (error) {
        if (prior && existsSync(backup)) renameSync(backup, target);
        throw error;
      }
      if (prior && existsSync(backup)) rmSync(backup, { recursive: true, force: true });
    } finally {
      if (existsSync(stage)) rmSync(stage, { recursive: true, force: true });
    }
    const installed = this.readDirectory(layer, theme.id);
    if (!installed) throw new Error("主题安装完成后无法读取已安装资源");
    return installed;
  }

  remove(key: string, transaction: WorkspaceThemeTransaction): boolean {
    const parsed = parseKey(key);
    if (!parsed || parsed.layer === "system") return false;
    const target = this.directory(parsed.layer, parsed.id);
    if (!target || !ensureDirectoryTree(target, false)) return false;
    const entry = lstatSync(target);
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("主题目录不是普通目录");
    transaction.removePackage(target);
    return true;
  }
}

export function workspaceThemeResources(projectDir?: string): WorkspaceThemeResources {
  const resources = new WorkspaceThemeResources({
    system: join(resourcesDir, "themes"),
    global: join(agentDir, "themes"),
    project: projectDir ? join(resolve(projectDir), ".pi", "themes") : undefined,
  });
  return resources;
}

export function workspaceThemeDefaultProject(): string {
  return defaultProjectDir;
}

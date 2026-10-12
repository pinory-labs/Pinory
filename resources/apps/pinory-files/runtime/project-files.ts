import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Dirent
} from "node:fs";
import { basename, dirname, extname, normalize, relative, resolve } from "node:path";
import { isSameOrInsideDirectory, pathKey } from "../../../extension-runtime/path.ts";
import type { ProjectDirectoryPage as UiProjectDirectoryPage, ProjectFile as UiProjectFile, ProjectSearchResult as UiProjectSearchResult } from "../ui/types.ts";

const defaultDirectoryPageSize = 200;
const maximumDirectoryPageSize = 500;
const maximumSearchResults = 200;
const maximumSearchEntries = 20_000;
const maximumSearchTimeMs = 500;
const ignoredSearchDirectories = new Set([".git", "node_modules", "runtime", "userdata", "dist", ".vite"]);

export type ProjectDirectoryOptions = {
  cursor?: number;
  limit?: number;
  showHidden?: boolean;
};

export type ProjectSearchOptions = {
  path?: string;
  limit?: number;
  showHidden?: boolean;
};

export function listProjectDirectory(
  projectDir: string,
  relativePath = "",
  options: ProjectDirectoryOptions = {}
): UiProjectDirectoryPage {
  const directory = resolveExistingProjectPath(projectDir, relativePath);
  if (!statSync(directory).isDirectory()) throw new Error("Path is not a directory");
  const normalizedPath = projectRelativePath(projectDir, directory);
  const showHidden = options.showHidden === true;
  const offset = clampInteger(options.cursor, 0, Number.MAX_SAFE_INTEGER, 0);
  const limit = clampInteger(options.limit, 1, maximumDirectoryPageSize, defaultDirectoryPageSize);
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => showHidden || !isHiddenEntry(entry.name) || (normalizedPath === "" && entry.name === ".pi"))
    .sort(compareDirectoryEntries);
  const page = entries.slice(offset, offset + limit).map((entry) => projectFileFromEntry(projectDir, directory, entry));
  const nextOffset = offset + page.length;
  return {
    path: normalizedPath,
    entries: page,
    ...(nextOffset < entries.length ? { nextCursor: String(nextOffset) } : {})
  };
}

export function searchProjectFiles(
  projectDir: string,
  query: string,
  options: ProjectSearchOptions = {}
): UiProjectSearchResult {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return { entries: [], truncated: false, scanned: 0 };
  const root = resolveExistingProjectPath(projectDir, options.path ?? "");
  if (!statSync(root).isDirectory()) throw new Error("Path is not a directory");
  const limit = clampInteger(options.limit, 1, maximumSearchResults, maximumSearchResults);
  const startedAt = Date.now();
  const stack = [root];
  const entries: UiProjectFile[] = [];
  let scanned = 0;
  let truncated = false;

  while (stack.length > 0) {
    if (scanned >= maximumSearchEntries || Date.now() - startedAt >= maximumSearchTimeMs) {
      truncated = true;
      break;
    }
    const directory = stack.pop()!;
    let children: Dirent[];
    try {
      children = readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    children.sort(compareDirectoryEntries);
    for (const entry of children) {
      scanned += 1;
      if (!options.showHidden && isHiddenEntry(entry.name) && entry.name !== ".pi") continue;
      const childPath = resolve(directory, entry.name);
      const item = projectFileFromEntry(projectDir, directory, entry);
      if (entry.name.toLocaleLowerCase().includes(normalizedQuery)) {
        entries.push(item);
        if (entries.length >= limit) {
          truncated = true;
          break;
        }
      }
      if (entry.isDirectory() && !entry.isSymbolicLink() && !ignoredSearchDirectories.has(entry.name)) {
        stack.push(childPath);
      }
    }
    if (truncated) break;
  }
  return { entries, truncated, scanned };
}

export function createProjectEntry(
  projectDir: string,
  parentPath: string,
  name: string,
  type: "file" | "folder"
): UiProjectFile {
  const parent = resolveExistingProjectPath(projectDir, parentPath);
  if (!statSync(parent).isDirectory()) throw new Error("Path is not a directory");
  assertProjectPathWritable(projectDir, parent);
  const safeName = validateEntryName(name);
  const target = resolve(parent, safeName);
  assertLexicallyInsideProject(projectDir, target);
  assertProjectPathWritable(projectDir, target);
  if (existsSync(target)) throw new Error("A file or folder with this name already exists");
  if (type === "folder") mkdirSync(target);
  else writeFileSync(target, "", { encoding: "utf8", flag: "wx" });
  return projectFileFromPath(projectDir, target);
}

export function moveProjectEntry(
  projectDir: string,
  sourcePath: string,
  targetDirectoryPath: string,
  requestedName?: string
): UiProjectFile {
  const source = resolveExistingProjectPath(projectDir, sourcePath);
  const targetDirectory = resolveExistingProjectPath(projectDir, targetDirectoryPath);
  if (pathKey(source) === pathKey(resolve(projectDir))) throw new Error("Project root cannot be moved");
  if (!statSync(targetDirectory).isDirectory()) throw new Error("Target path is not a directory");
  assertProjectPathWritable(projectDir, source);
  assertProjectPathWritable(projectDir, targetDirectory);
  const name = requestedName === undefined ? basename(source) : validateEntryName(requestedName);
  const target = resolve(targetDirectory, name);
  assertLexicallyInsideProject(projectDir, target);
  assertProjectPathWritable(projectDir, target);
  if (pathKey(source) === pathKey(target)) return projectFileFromPath(projectDir, source);
  if (isSameOrInsideDirectory(source, target)) throw new Error("A folder cannot be moved inside itself");
  if (existsSync(target)) throw new Error("A file or folder with this name already exists");
  renameSync(source, target);
  return projectFileFromPath(projectDir, target);
}

export function moveProjectEntries(
  projectDir: string,
  sourcePaths: string[],
  targetDirectoryPath: string
): UiProjectFile[] {
  const sources = prepareProjectEntries(projectDir, sourcePaths, "move");
  const targetDirectory = resolveExistingProjectPath(projectDir, targetDirectoryPath);
  if (!statSync(targetDirectory).isDirectory()) throw new Error("Target path is not a directory");
  assertProjectPathWritable(projectDir, targetDirectory);

  const moves = sources.map((source) => {
    const target = resolve(targetDirectory, basename(source.absolutePath));
    assertLexicallyInsideProject(projectDir, target);
    assertProjectPathWritable(projectDir, source.absolutePath);
    if (isSameOrInsideDirectory(source.absolutePath, target) && pathKey(source.absolutePath) !== pathKey(target)) {
      throw new Error("A folder cannot be moved inside itself");
    }
    if (pathKey(source.absolutePath) !== pathKey(target) && existsSync(target)) {
      throw new Error(`A file or folder with this name already exists: ${basename(target)}`);
    }
    return { ...source, targetPath: target };
  });

  const targetKeys = new Set<string>();
  for (const move of moves) {
    const targetKey = pathKey(move.targetPath);
    if (targetKeys.has(targetKey)) throw new Error("Multiple selected entries have the same target name");
    targetKeys.add(targetKey);
  }

  const moved: Array<{ sourcePath: string; targetPath: string }> = [];
  try {
    for (const move of moves) {
      if (pathKey(move.absolutePath) === pathKey(move.targetPath)) continue;
      renameSync(move.absolutePath, move.targetPath);
      moved.push({ sourcePath: move.absolutePath, targetPath: move.targetPath });
    }
  } catch (error) {
    for (const item of moved.reverse()) {
      try {
        renameSync(item.targetPath, item.sourcePath);
      } catch {
        // Keep the original error; rollback is best effort after a filesystem failure.
      }
    }
    throw error;
  }

  return moves.map((move) => projectFileFromPath(projectDir, move.targetPath));
}

export function deleteProjectEntry(projectDir: string, relativePath: string): void {
  const target = resolveExistingProjectPath(projectDir, relativePath);
  if (pathKey(target) === pathKey(resolve(projectDir))) throw new Error("Project root cannot be deleted");
  rmSync(target, { recursive: true, force: false });
}

export function deleteProjectEntries(projectDir: string, relativePaths: string[]): string[] {
  const targets = prepareProjectEntries(projectDir, relativePaths, "delete");
  for (const target of targets) assertProjectPathWritable(projectDir, target.absolutePath);
  for (const target of targets) rmSync(target.absolutePath, { recursive: true, force: false });
  return targets.map((target) => target.relativePath);
}

export function resolveExistingProjectPath(projectDir: string, relativePath: string): string {
  const target = resolveProjectPath(projectDir, relativePath);
  if (!existsSync(target)) throw new Error("Path does not exist");
  const realRoot = realpathSync(projectDir);
  const realTarget = realpathSync(target);
  if (!isSameOrInsideDirectory(realRoot, realTarget)) throw new Error("Path escapes the project directory");
  return target;
}

export function resolveProjectPath(projectDir: string, relativePath: string): string {
  const normalizedRelative = normalize(relativePath || ".").replace(/^([/\\])+/, "");
  const target = resolve(projectDir, normalizedRelative);
  assertLexicallyInsideProject(projectDir, target);
  return target;
}

/** Create each component only after its parent has been checked against the project root. */
export function ensureProjectDirectory(projectDir: string, relativePath: string): string {
  const target = resolveProjectPath(projectDir, relativePath);
  let current = resolve(projectDir);
  for (const segment of relative(current, target).split(/[\\/]/).filter(Boolean)) {
    current = resolve(current, segment);
    if (!existsSync(current)) mkdirSync(current);
    resolveExistingProjectPath(projectDir, relative(projectDir, current));
    if (!statSync(current).isDirectory()) throw new Error("Path is not a directory");
  }
  return target;
}

export function assertProjectPathWritable(projectDir: string, filePath: string): void {
  assertLexicallyInsideProject(projectDir, filePath);
}

function projectFileFromEntry(projectDir: string, directory: string, entry: Dirent): UiProjectFile {
  const path = resolve(directory, entry.name);
  const symbolicLink = entry.isSymbolicLink();
  const type: UiProjectFile["type"] = symbolicLink ? "symlink" : entry.isDirectory() ? "folder" : "file";
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    stats = undefined;
  }
  const relativePath = projectRelativePath(projectDir, path);
  return {
    name: entry.name,
    type,
    depth: 0,
    path: relativePath,
    size: type === "file" ? stats?.size ?? 0 : 0,
    modifiedAt: stats?.mtime.toISOString(),
    extension: type === "file" ? extname(entry.name).toLowerCase() : "",
    hidden: isHiddenEntry(entry.name),
    canDelete: true,
    canWrite: true,
    hasChildren: type === "folder"
  };
}

function projectFileFromPath(projectDir: string, path: string): UiProjectFile {
  const parent = dirname(path);
  const entry = readdirSync(parent, { withFileTypes: true }).find((candidate) => candidate.name === basename(path));
  if (!entry) throw new Error("Path does not exist");
  return projectFileFromEntry(projectDir, parent, entry);
}

function prepareProjectEntries(
  projectDir: string,
  relativePaths: string[],
  operation: "move" | "delete"
): Array<{ relativePath: string; absolutePath: string }> {
  if (relativePaths.length === 0) throw new Error(`No entries to ${operation}`);
  const root = resolve(projectDir);
  const unique = new Map<string, { relativePath: string; absolutePath: string }>();
  for (const relativePath of relativePaths) {
    const absolutePath = resolveExistingProjectPath(projectDir, relativePath);
    if (pathKey(absolutePath) === pathKey(root)) throw new Error(`Project root cannot be ${operation === "move" ? "moved" : "deleted"}`);
    const key = pathKey(absolutePath);
    if (!unique.has(key)) {
      unique.set(key, { relativePath: projectRelativePath(projectDir, absolutePath), absolutePath });
    }
  }

  const entries = [...unique.values()];
  return entries.filter((candidate) => !entries.some((parent) => (
    parent !== candidate && isSameOrInsideDirectory(parent.absolutePath, candidate.absolutePath)
  )));
}

function projectRelativePath(projectDir: string, path: string): string {
  return relative(resolve(projectDir), resolve(path)).replace(/\\/g, "/");
}

function assertLexicallyInsideProject(projectDir: string, path: string): void {
  if (!isSameOrInsideDirectory(resolve(projectDir), resolve(path))) {
    throw new Error("Path escapes the project directory");
  }
}

function validateEntryName(value: string): string {
  const name = value.trim();
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) {
    throw new Error("Invalid file or folder name");
  }
  return name;
}

function compareDirectoryEntries(a: Dirent, b: Dirent): number {
  const aDirectory = a.isDirectory() && !a.isSymbolicLink();
  const bDirectory = b.isDirectory() && !b.isSymbolicLink();
  return Number(bDirectory) - Number(aDirectory) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

function isHiddenEntry(name: string): boolean {
  return name.startsWith(".");
}

function clampInteger(value: number | undefined, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value!)));
}

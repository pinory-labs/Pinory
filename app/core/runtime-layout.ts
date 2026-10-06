import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readSync,
  readdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

type RuntimeLayout = { appHomeDir: string; runtimeHomeDir: string; hostStateDir: string; cacheDir: string };
export type RuntimeLayoutMigration = { moved: string[]; conflicts: string[]; duplicates: string[] };

/** Run once at server startup, with previous workspace services stopped. Never from path imports. */
export function migrateRuntimeLayout(layout: RuntimeLayout): RuntimeLayoutMigration {
  const result: RuntimeLayoutMigration = { moved: [], conflicts: [], duplicates: [] };
  const conflictRoot = join(layout.hostStateDir, "migration-conflicts");

  function assertPlainPath(path: string): void {
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
      throw new Error(`Runtime directory migration refuses symbolic links: ${path}`);
    }
  }

  function checkedParents(path: string): void {
    let parent = resolve(path);
    while (dirname(parent) !== parent) {
      assertPlainPath(parent);
      parent = dirname(parent);
    }
  }

  function digest(file: string): string {
    const hash = createHash("sha256");
    const fd = openSync(file, "r");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    try {
      let count;
      while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
      return hash.digest("hex");
    } finally { closeSync(fd); }
  }

  function within(path: string, root: string): boolean {
    const value = relative(resolve(root), resolve(path));
    return value === "" || (!value.startsWith("..") && !isAbsolute(value));
  }

  function sameFile(source: string, target: string): boolean {
    const a = lstatSync(source), b = lstatSync(target);
    return a.isFile() && b.isFile() && a.size === b.size && digest(source) === digest(target);
  }

  function move(source: string, target: string, legacyRelative: string): void {
    if (!existsSync(source) || relative(resolve(source), resolve(target)) === "") return;
    if (within(target, source) || within(source, target)) throw new Error(`Runtime migration paths overlap: ${source} -> ${target}`);
    checkedParents(source);
    checkedParents(target);
    const sourceStat = lstatSync(source);
    if (existsSync(target)) {
      const targetStat = lstatSync(target);
      if (sourceStat.isDirectory() && targetStat.isDirectory()) {
        for (const name of readdirSync(source)) move(join(source, name), join(target, name), join(legacyRelative, name));
        rmdirSync(source);
      } else if (sameFile(source, target)) {
        unlinkSync(source);
        result.duplicates.push(source);
      } else {
        const archived = join(conflictRoot, legacyRelative);
        move(source, archived, join("previous-conflicts", legacyRelative));
        result.conflicts.push(archived);
      }
      return;
    }
    mkdirSync(dirname(target), { recursive: true });
    try {
      renameSync(source, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
      if (sourceStat.isDirectory()) {
        mkdirSync(target);
        for (const name of readdirSync(source)) move(join(source, name), join(target, name), join(legacyRelative, name));
        rmdirSync(source);
      } else if (sourceStat.isFile()) {
        copyFileSync(source, target, constants.COPYFILE_EXCL);
        if (!sameFile(source, target)) throw new Error(`Runtime migration copy verification failed: ${source}`);
        unlinkSync(source);
      } else {
        throw new Error(`Runtime migration cannot move special file: ${source}`);
      }
    }
    result.moved.push(target);
  }

  // Keep the prior Pinory directory ahead of the older brand when both exist.
  for (const legacyName of [".pinory", ".piagentui"]) {
    const legacy = join(layout.appHomeDir, legacyName);
    if (!existsSync(legacy)) continue;
    checkedParents(legacy);
    if (!lstatSync(legacy).isDirectory()) throw new Error(`Expected runtime state directory: ${legacy}`);
    for (const name of readdirSync(legacy)) {
      move(join(legacy, name), name === "mcp-tools" ? join(layout.cacheDir, name) : join(layout.hostStateDir, name), join(legacyName, name));
    }
    rmdirSync(legacy);
  }
  move(join(layout.hostStateDir, "mcp-tools"), join(layout.cacheDir, "mcp-tools"), "pinory-mcp-tools");
  move(join(layout.appHomeDir, ".pi", "model-catalog-cache.json"), join(layout.cacheDir, "model-catalog-cache.json"), "pi-model-catalog-cache.json");
  move(join(layout.runtimeHomeDir, ".cache"), join(layout.cacheDir, "xdg"), "runtime-home-xdg");
  const previousTools = join(layout.runtimeHomeDir, "tool-cache");
  if (existsSync(previousTools) && relative(resolve(previousTools), resolve(layout.cacheDir)) !== "") {
    checkedParents(previousTools);
    if (!lstatSync(previousTools).isDirectory()) throw new Error(`Expected tool cache directory: ${previousTools}`);
    for (const name of readdirSync(previousTools)) {
      // npm prefix contains installed tools, so it stays with the child HOME.
      const target = name === "npm-global" ? join(layout.runtimeHomeDir, name) : join(layout.cacheDir, name);
      move(join(previousTools, name), target, join("runtime-home-tools", name));
    }
    rmdirSync(previousTools);
  }
  return result;
}

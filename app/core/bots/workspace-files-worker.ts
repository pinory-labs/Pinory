import { createHash } from "node:crypto";
import { chmod, copyFile, lstat, mkdir, opendir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { readOrdinarySnapshot } from "../security/snapshot-file.ts";
import type { WorkspaceChanges } from "../security/sandbox/overlay-work-changes.ts";
import { botFileChunkSize, botOutputRoot, botRetainedTreeNames, botRetainedTrees, discardWorkDirectory,
  maxBotWorkBytes, maxBotWorkEntries, validateBotTree, type BotWorkEntry, type BotFileTree, type BotRetainedTree } from "./workspace-contract.ts";
import { maxBotOutputBytes, maxBotOutputFiles } from "./task-files.ts";

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const treeRoot = (tree: BotFileTree) => tree === "output" ? botOutputRoot : botRetainedTrees[tree].target;

export async function restoreRetainedTrees(signal: AbortSignal) {
  const baselines = new Map<BotRetainedTree, ReadonlyMap<string, BotWorkEntry>>();
  for (const tree of botRetainedTreeNames) {
    const { target, baseline, overlayEnv } = botRetainedTrees[tree];
    const index = await readFile(`${baseline}/index.json`, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    const direct = process.env[overlayEnv] === "1";
    delete process.env[overlayEnv];
    if (index === undefined) {
      if (direct) throw new Error("Bot 暂存目录缺少清单");
      continue;
    }
    const entries = validateBotTree(tree, JSON.parse(index));
    if (direct) {
      baselines.set(tree, new Map(entries.map(entry => [entry.name, entry])));
      continue;
    }
    const staged = entries.length ? await lstat(`${baseline}/tree`).catch(() => undefined) : undefined;
    for (const [index, entry] of entries.entries()) {
      signal.throwIfAborted();
      const path = join(target, entry.name);
      if (entry.sha === null) await mkdir(path);
      else {
        await copyFile(staged?.isDirectory() ? join(baseline, "tree", entry.name) : `${baseline}/${index}`, path);
        await chmod(path, entry.executable ? 0o755 : 0o644);
      }
    }
  }
  return baselines;
}

/** A dirty directory invalidates every file below it, including same-name files
 * that now come from a different lower directory after a rename. */
function isDirty(paths: ReadonlySet<string>, name: string): boolean {
  if (paths.has("")) return true;
  for (let end = name.length; end > 0; end = name.lastIndexOf("/", end - 1))
    if (paths.has(name.slice(0, end))) return true;
  return false;
}

/** Export only ordinary files, in bounded chunks. A task can never request host file access. */
export class BotTaskFileExport {
  private readonly manifests = new Map<BotFileTree, Map<string, BotWorkEntry>>();
  private readonly baselines: ReadonlyMap<BotRetainedTree, ReadonlyMap<string, BotWorkEntry>>;
  constructor(baselines: ReadonlyMap<BotRetainedTree, ReadonlyMap<string, BotWorkEntry>>) { this.baselines = baselines; }
  private current?: { tree: BotFileTree; name: string; bytes: Buffer };

  async list(tree: BotFileTree, signal: AbortSignal, changes?: WorkspaceChanges) {
    return (await this.collect(tree, signal, changes)).entries;
  }

  checkpoint(tree: BotRetainedTree, signal: AbortSignal, changes?: WorkspaceChanges) {
    return this.collect(tree, signal, changes);
  }

  private async collect(tree: BotFileTree, signal: AbortSignal, changes?: WorkspaceChanges) {
    const working = tree !== "output";
    const baseline = working ? this.baselines.get(tree) : undefined;
    const dirty = baseline && changes ? new Set(changes.paths) : undefined;
    const stableBefore = changes ? changes.before - 100 : 0;
    const entries: BotWorkEntry[] = [];
    let remaining = working ? maxBotWorkBytes : maxBotOutputBytes, visited = 0, reusedBytes = 0;
    const walk = async (directory: string, prefix: string, depth: number, stable: boolean) => {
      if (depth > (working ? 20 : 12)) throw new Error("Bot 文件目录过深");
      for await (const { name } of await opendir(directory)) {
        signal.throwIfAborted();
        if (++visited > (working ? maxBotWorkEntries * 2 : 160)) throw new Error("Bot 文件目录项目过多");
        const path = join(directory, name), key = prefix + name, stat = await lstat(path);
        if (stat.isDirectory()) {
          if (tree === "work" && discardWorkDirectory(name)) continue;
          const count = entries.length;
          await walk(path, `${key}/`, depth + 1, stable && stat.ctimeMs < stableBefore && !isDirty(dirty!, key));
          // An SDK opening a read-only service may prepare empty data
          // directories. Do not create a revision or renew retention for that.
          if (tree === "work" || tree === "runtime" && entries.length > count)
            entries.push({ name: key, size: 0, sha: null, executable: false });
        } else {
          if (!stat.isFile() || entries.length >= (working ? maxBotWorkEntries : maxBotOutputFiles))
            throw new Error("Bot 文件过多或包含链接等不支持的类型");
          const prior = baseline?.get(key);
          // Concurrent edits must be read even if the upper walk missed them.
          // Only retain old lower timestamps; metadata-only copies may use
          // the full scan too when their ctime no longer comes from the lower.
          const unchanged = stable && prior && prior.sha !== null && prior.size === stat.size &&
            stat.nlink === 1 && stat.ctimeMs < stableBefore && !isDirty(dirty!, key);
          const executable = working && Boolean(stat.mode & 0o111);
          if (unchanged && prior.size <= remaining) {
            remaining -= prior.size;
            reusedBytes += prior.size;
            entries.push({ ...prior, executable });
          } else {
            const bytes = await readOrdinarySnapshot(path, remaining);
            remaining -= bytes.length;
            entries.push({ name: key, sha: sha(bytes), size: bytes.length, executable });
          }
        }
      }
    };
    const root = treeRoot(tree);
    await walk(root, "", 1, Boolean(dirty && !dirty.has("") && (await lstat(root)).ctimeMs < stableBefore));
    const manifest = validateBotTree(tree, entries);
    this.manifests.set(tree, new Map(manifest.map(entry => [entry.name, entry])));
    return { entries: manifest, reusedBytes };
  }

  async chunk(tree: BotFileTree, name: string, offset: number) {
    const entry = this.manifests.get(tree)?.get(name);
    if (!entry?.sha || !Number.isSafeInteger(offset) || offset < 0 || offset >= entry.size)
      throw new Error("Bot 文件读取范围无效");
    if (this.current?.tree !== tree || this.current.name !== name) {
      const bytes = await readOrdinarySnapshot(join(treeRoot(tree), name), entry.size);
      if (bytes.length !== entry.size || sha(bytes) !== entry.sha) throw new Error("Bot 文件正在变更");
      this.current = { tree, name, bytes };
    }
    const end = Math.min(offset + botFileChunkSize, entry.size);
    const result = this.current.bytes.toString("base64", offset, end);
    if (end === entry.size) this.current = undefined;
    return result;
  }
}

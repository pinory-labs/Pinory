import { createHash } from "node:crypto";
import { lstat, opendir, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import { join, resolve } from "node:path";
import { pathKey } from "../path-utils.ts";
import { isPackageCodePath } from "../extension-code.ts";
import { type ExtensionProgramViews, type ProgramFile } from "../extension-program-views.ts";
import { botProgramViews, type BotWorkspaceSourceMount } from "../security/sandbox/task-workspace.ts";

const bytesLimit = 32 * 1024 * 1024;
const safeSegment = /^[\p{L}\p{N}\p{M}_.@+() -]{1,120}$/u;
const privateDirectory = /^(?:\.|config(?:uration)?(?:[._-]|$)|settings?(?:[._-]|$)|data$|userdata$|node_modules$|credentials?|secrets?|auth)$/i;
const privateFile = /(?:^|[._-])(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|credential|cookie|private[_-]?key|secret|auth)(?:[._-]|$)/i;
const digest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const sorted = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function isPrivateEntry(name: string, entry: string, directory: boolean) {
  if (name.startsWith(".")) return true;
  if (directory) return privateDirectory.test(name);
  // Extension source is the capability the author explicitly enabled. Keep
  // source modules even when their filename mentions an auth/security helper;
  // private data files remain excluded by name and by the file-type allowlist.
  return !isPackageCodePath(entry) && privateFile.test(name);
}

export function isBotPackageAsset(entry: string) {
  return isPackageCodePath(entry) || /\.(?:json|ya?ml|toml|csv|tsv|pdf|xlsx|docx|bin|wasm|lock)$/i.test(entry)
    || /\.(?:dll|dylib|so(?:\.\d+)*)$/i.test(entry)
    || /(?:^|\/)requirements(?:[-_.][\w.-]+)?\.txt$/i.test(entry);
}

/** Builds a bounded, immutable mount allowlist from the installed package. */
export class BotPackageAssetPlanner {
  private remaining = bytesLimit;
  private count = 0;
  private visited = 0;
  private aliases = 0;
  readonly mounts: BotWorkspaceSourceMount[] = [];
  private readonly included = new Map<string, { source: string; names: Set<string> }>();
  private readonly programs: ExtensionProgramViews;

  constructor(programs: ExtensionProgramViews = botProgramViews) { this.programs = programs; }

  hasFile(root: string, name: string) {
    return this.included.get(pathKey(resolve(root)))?.names.has(name) ?? false;
  }

  /** Give an embedded Skill its own dependency namespace using the package
   * scan we already performed. The original instruction path stays stable. */
  projectSubtree(root: string, child: string, target: string) {
    const view = this.included.get(pathKey(resolve(root)));
    const prefix = child ? `${child}/` : "";
    if (!view) throw new Error("缺少扩展包的文件视图");
    for (const name of view.names) {
      if (!name.startsWith(prefix)) continue;
      if (++this.aliases > 4096) throw new Error("Skill 运行视图文件过多");
      this.mounts.push({ source: join(view.source, name), target: `${target}/${name.slice(prefix.length)}` });
    }
  }

  async mount(root: string, target: string, include: (name: string) => boolean,
    required: readonly string[], options: { direct?: boolean; childMounts?: readonly string[] } = {}) {
    const { direct, childMounts = [] } = options;
    if (pathKey(await realpath(root)) !== pathKey(resolve(root))) throw new Error("不支持链接目录");
    const files: ProgramFile[] = [];
    const requiredNames = new Set(required);
    const allowed = new Set<string>();
    const take = (stat: Stats, name: string) => {
      if (++this.count > 4096) throw new Error("扩展包文件过多");
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("扩展包包含非普通文件");
      this.remaining -= stat.size;
      if (this.remaining < 0) throw new Error("扩展包超过 32 MB");
      files.push({ name, stat });
      allowed.add(name);
    };
    const walk = async (directory: string, parent: string, depth: number): Promise<void> => {
      if (depth > 24) throw new Error("扩展包目录过深");
      for await (const { name } of await opendir(directory)) {
        if (++this.visited > 20_000) throw new Error("扩展包目录项过多");
        // A host package manager can install this as a Windows junction.
        // Only the target-ready ingest may supply dependency code to a Bot.
        if (name.toLowerCase() === "node_modules") continue;
        const path = join(directory, name), entry = parent ? `${parent}/${name}` : name;
        const stat = await lstat(path);
        if (stat.isSymbolicLink()) throw new Error("扩展包包含链接文件");
        if (!safeSegment.test(name) || isPrivateEntry(name, entry, stat.isDirectory()) || /[. ]$/.test(name)) continue;
        if (stat.isDirectory()) await walk(path, entry, depth + 1);
        else if (stat.isFile() && (include(entry) || requiredNames.has(entry))) {
          take(stat, entry);
        }
      }
    };
    if (direct) take(await lstat(join(root, required[0]!)), required[0]!);
    else await walk(root, "", 0);
    if (required.some(name => !allowed.has(name))) throw new Error("缺少可隔离执行的入口或资料");

    let source = root;
    if (direct) this.mounts.push({ source: join(root, required[0]!), target: `${target}/${required[0]}` });
    else if (files.length) {
      const placeholders = childMounts.filter(path => path.startsWith(`${target}/`)).map(path => path.slice(target.length + 1));
      source = await this.programs.prepare(root, files, placeholders);
      this.mounts.push({ source, target });
    }
    this.included.set(pathKey(resolve(root)), { source, names: allowed });
    // Keep the digest used by existing editions separate from the view key.
    const entries = files.map(({ name, stat }) => [name, stat.size, Math.trunc(stat.mtimeMs)] as const);
    return digest(JSON.stringify(entries.sort(([a], [b]) => sorted(a, b))));
  }
}

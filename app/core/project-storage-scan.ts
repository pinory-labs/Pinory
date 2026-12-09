import { constants } from "node:fs";
import { lstat, open, opendir, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { StorageBreakdown, StorageCategory, StoragePackage, StoragePackageIdentity } from "../shared/project-storage-usage.ts";
import { pathKey } from "./path-utils.ts";
import { packageDataIdentity, projectPiCategory } from "./project-pi-layout.ts";
import type { PackageInstallation } from "./project-storage-packages.ts";
import { extensionDataStorageIdentity } from "./security/sandbox/extension-data-storage.ts";

type ScanScope = {
  workspace: string;
  privateFiles?: string;
  excluded: string[];
  retainedBytes?: number;
  installations?: readonly PackageInstallation[];
  volumeUsage?: () => Promise<ReadonlyMap<string, number>>;
};

type Bucket = { category: StorageCategory; fixed?: boolean; record?: StoragePackage; field?: "programBytes" | "dataBytes"; dependency?: string };

export async function linuxMountPoints(): Promise<string[]> {
  if (process.platform !== "linux") return [];
  return (await readFile("/proc/self/mountinfo", "utf8")).split("\n").flatMap(line => {
    const path = line.split(" ", 6)[4];
    return path ? [path.replace(/\\([0-7]{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)))] : [];
  });
}

// Use file lengths for every category. Native quota accounting can include metadata
// and shared/compressed extents, so it is reported separately from this breakdown.
export async function scanProjectStorage(scope: ScanScope): Promise<StorageBreakdown> {
  const bytes = { files: 0, agents: 0, extensionData: 0, programs: 0, bot: scope.retainedBytes ?? 0, other: 0, unrecognized: 0 };
  const unknown = { count: 0, examples: [] as string[] };
  const reportUnknown = (path: string) => { unknown.count++; if (unknown.examples.length < 12) unknown.examples.push(path); };
  const packages = new Map<string, StoragePackage>(), programs = new Map<string, StoragePackage>();
  const identities = new Map<string, StoragePackage>();
  const dependencies = new Map<string, number>();
  function record(owner: StoragePackageIdentity) {
    const key = JSON.stringify([owner.kind, owner.id]);
    let row = packages.get(key);
    if (!row) {
      row = { ...owner, name: owner.id, programBytes: 0, dataBytes: 0, dependencyBytes: 0, volumeBytes: 0 };
      packages.set(key, row);
      if (owner.kind !== "theme") identities.set(extensionDataStorageIdentity(owner.id, owner.kind), row);
      else row.sharedProgram = true; // Workspace theme libraries are outside the project.
    }
    return row;
  }
  for (const item of scope.installations ?? []) {
    const row = record({ kind: item.kind, id: item.id });
    row.name = item.name;
    row.sharedProgram = !item.project;
    if (item.project) programs.set(relative(scope.workspace, item.path).split(sep).join("/"), row);
  }
  function classify(path: string, dir: boolean): Bucket {
    const [first, ...parts] = path.split("/");
    if (first !== ".pi") return { category: "files", fixed: true };
    const category = projectPiCategory(parts, dir ? "directory" : "file");
    if (category === "unrecognized") { reportUnknown(path); return { category, fixed: true }; }
    if (parts.length === 2 && category === "extensionData") {
      const owner = packageDataIdentity(parts[1]!)!;
      return { category, fixed: owner.kind !== "theme", record: record(owner), field: "dataBytes" };
    }
    if (category === "extensionData" && parts.length > 2)
      return { category, record: record(packageDataIdentity(parts[1]!)!), field: "dataBytes", fixed: true };
    if (category === "programs" && parts.length === 2) {
      const row = programs.get(path);
      if (row) return { category, fixed: true, record: row, field: "programBytes" };
      if (parts[0] === "dependencies" && parts[1] !== ".cache") {
        dependencies.set(parts[1]!, 0);
        return { category, fixed: true, dependency: parts[1] };
      }
      if (["apps","skills","extensions"].includes(parts[0]!)) {
        reportUnknown(path); return { category: "unrecognized", fixed: true };
      }
      if (parts[0] === "themes") {
        const id = parts[1]!.slice(0, -5), row = record({ kind: "theme", id });
        row.sharedProgram = false;
        return { category, fixed: true, record: row, field: "programBytes" };
      }
      return { category, fixed: true };
    }
    return { category };
  }
  const excluded = new Set(scope.excluded.map(p => pathKey(resolve(p))));
  const seenLinks = new Set<string>();
  const linux = process.platform === "linux";
  for (const path of await linuxMountPoints()) excluded.add(pathKey(path));
  let partial = false;
  async function scanRoot(root: string, bot: boolean) {
    const canonical = await realpath(root);
    const base = await lstat(root, { bigint: true });
    if (!base.isDirectory() || pathKey(resolve(root)) !== pathKey(canonical)) throw new Error("Storage root unavailable");
    async function visit(path: string, access: string, prefix: string, depth: number, inherited?: Bucket) {
      // Bound descriptor use even if an application creates a pathological tree.
      if (depth > 128) { partial = true; return; }
      const fd = linux ? await open(access, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY) : undefined;
      try {
        const anchored = fd ? `/proc/self/fd/${fd.fd}` : access;
        if ((fd ? (await fd.stat({ bigint: true })).dev !== base.dev : pathKey(await realpath(access)) !== pathKey(path))) return;
        for await (const entry of await opendir(anchored)) {
          const full = join(path, entry.name);
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          const unmanagedLink = () => {
            if (!inherited?.fixed && (rel === ".pi" || rel.startsWith(".pi/"))) reportUnknown(rel);
          };
          if (entry.isSymbolicLink()) { unmanagedLink(); continue; }
          if (excluded.has(pathKey(full))) continue;
          const child = join(anchored, entry.name);
          try {
            const st = await lstat(child, { bigint: true });
            if (st.isSymbolicLink()) { unmanagedLink(); continue; }
            if (st.dev !== base.dev) continue;
            const bucket = inherited?.fixed ? inherited : classify(rel, st.isDirectory());
            if (st.isDirectory()) await visit(full, child, rel, depth + 1, bucket);
            else if (st.isFile()) {
              if (st.nlink > 1n) {
                const key = `${st.dev}:${st.ino}`;
                if (seenLinks.has(key)) continue;
                seenLinks.add(key);
              }
              const size = Number(st.size);
              bytes[bucket.category] += size;
              if (bucket.field && bucket.record) bucket.record[bucket.field] += size;
              if (bucket.dependency) dependencies.set(bucket.dependency, dependencies.get(bucket.dependency)! + size);
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") partial = true;
          }
        }
      } finally { await fd?.close(); }
    }
    await visit(canonical, canonical, "", 0, bot ? { category: "bot", fixed: true } : undefined);
  }
  await scanRoot(scope.workspace, false);
  if (scope.privateFiles) await scanRoot(scope.privateFiles, true);
  let volume: ReadonlyMap<string, number> | undefined, volumeUnavailable = false;
  try { volume = await scope.volumeUsage?.(); } catch { volumeUnavailable = true; }
  for (const key of new Set([...dependencies.keys(), ...volume?.keys() ?? []])) {
    const local = dependencies.get(key) ?? 0, external = volume?.get(key) ?? 0, row = identities.get(key);
    if (row) {
      row.dependencyBytes += local + external; row.volumeBytes = external;
      bytes.programs += external;
    } else {
      reportUnknown(dependencies.has(key) ? `.pi/dependencies/${key}` : `Docker: ${key}`);
      bytes.programs -= local; bytes.unrecognized += local + external;
    }
  }
  return { bytes, packages: [...packages.values()].filter(p => p.programBytes || p.dataBytes || p.dependencyBytes)
    .sort((a,b) => b.programBytes+b.dataBytes+b.dependencyBytes-a.programBytes-a.dataBytes-a.dependencyBytes || a.id.localeCompare(b.id)),
    unknown, measuredAt: Date.now(), partial, ...(volumeUnavailable && { volumeUnavailable }) };
}

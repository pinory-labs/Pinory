import { randomUUID } from "node:crypto";
import { lstat, mkdir, opendir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { getSandboxAdapter } from "../security/sandbox/registry.ts";
import { botContainerCpuCores, botContainerRoot, botTaskPath, botWorkspaceRoot, botWorkspaceWorker, isBotVolumeDependencySource, retainBotProgramViews, taskWorkspaceFolders,
  type BotRetainedStorage, type BotWorkspaceSourceMount } from "../security/sandbox/task-workspace.ts";
import { captureDependencyUse, extensionDependencySlot, isDependencyUseCurrent, retainDependencyUses } from "../extension-dependency-lifecycle.ts";
import type { SandboxExecution } from "../security/sandbox/types.ts";
import { readOrdinarySnapshot } from "../security/snapshot-file.ts";
import { pathKey } from "../path-utils.ts";

const safeStagedPath = /^[\p{L}\p{M}\p{N}_.@+() /-]+$/u;
const running = new Set<string>();
let nextCleanup = 0;
let orphanDirectories: Awaited<ReturnType<typeof opendir>> | undefined;
let cleanup: Promise<void> | undefined;

type StartupLane = { active: number; waiting: Set<() => void> };
const startupLanes = new Map<string, StartupLane>();

/** Limit simultaneous Node initializations in a single CPU-limited pool. Ready workers run independently. */
export async function withBotWorkerStartup<T>(source: string, signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const key = pathKey(botContainerRoot(source));
  let lane = startupLanes.get(key);
  if (!lane) startupLanes.set(key, lane = { active: 0, waiting: new Set() });
  const state = lane;
  if (state.active < botContainerCpuCores) state.active++;
  else await new Promise<void>((ready, reject) => {
    const enter = () => { signal.removeEventListener("abort", abort); ready(); };
    const abort = () => { state.waiting.delete(enter); reject(signal.reason); };
    state.waiting.add(enter);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await start();
  } finally {
    const next = state.waiting.values().next().value;
    if (next) { state.waiting.delete(next); next(); }
    else if (--state.active === 0) startupLanes.delete(key);
  }
}

async function collectAbandonedWorkspaces() {
  const now = Date.now();
  if (now < nextCleanup || cleanup) return;
  nextCleanup = now + 60_000;
  return cleanup = (async () => {
    orphanDirectories ??= await opendir(botWorkspaceRoot);
    for (let count = 0; count < 32; count++) {
      const entry = await orphanDirectories.read();
      if (!entry) { await orphanDirectories.close(); orphanDirectories = undefined; break; }
      if (!entry.isDirectory() || !z.uuid().safeParse(entry.name).success || running.has(entry.name)) continue;
      const target = botTaskPath(entry.name);
      const stat = await lstat(target).catch(() => undefined);
      if (stat?.isDirectory() && now - stat.mtimeMs > 60 * 60_000) await rm(target, { recursive: true, force: true });
    }
  })().catch(async () => { await orphanDirectories?.close().catch(() => {}); orphanDirectories = undefined; })
    .finally(() => { cleanup = undefined; });
}

export type StagedBotTask = { execution: SandboxExecution; close(): Promise<void> };

/** Start one process with exactly the host-selected mounts in a fresh task namespace. */
export async function openBotTask(options: {
  entry: string; sourceProject: string; sourceMounts: readonly BotWorkspaceSourceMount[];
  storage?: BotRetainedStorage; signal: AbortSignal; assertAllowed: () => void;
  stage?: (directory: string) => Promise<void>;
}): Promise<StagedBotTask> {
  const id = randomUUID(), directory = botTaskPath(id);
  await mkdir(botWorkspaceRoot, { recursive: true, mode: 0o700 });
  const root = await lstat(botWorkspaceRoot);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("无效的 Bot 独立空间");
  running.add(id);
  let releaseDependencies: (() => void) | undefined;
  let releasePrograms: (() => void) | undefined;
  try {
    releasePrograms = retainBotProgramViews(options.sourceMounts);
    await mkdir(directory, { mode: 0o755 });
    for (const name of [...taskWorkspaceFolders, "node_modules"]) await mkdir(join(directory, name), { mode: 0o755 });
    const worker = await readOrdinarySnapshot(options.entry, 4 * 1024 * 1024);
    await placeBotTaskFile(directory, ".pinory-worker/worker.mjs", worker);
    await options.stage?.(directory);
    options.signal.throwIfAborted();
    options.assertAllowed();
    const dependencyUses: ReturnType<typeof captureDependencyUse>[] = [];
    const sourceMounts = options.sourceMounts.flatMap(mount => {
      if (mount.botDependencyStore) {
        const volumeProject = isBotVolumeDependencySource(mount.source) ? options.sourceProject : undefined;
        const store = captureDependencyUse(extensionDependencySlot(mount.source, volumeProject));
        if (!isDependencyUseCurrent(store)) return [];
        const pythonSlot = volumeProject ? `${mount.source}/${mount.botDependencyStore.platform}/python`
          : join(mount.source, mount.botDependencyStore.platform, "python");
        const python = captureDependencyUse(extensionDependencySlot(pythonSlot, volumeProject));
        dependencyUses.push(store);
        if (isDependencyUseCurrent(python)) dependencyUses.push(python);
        else return { ...mount, botDependencyStore: { ...mount.botDependencyStore, pythonUpdating: true } };
        return mount;
      }
      if (!mount.botNodeDependency) return mount;
      const volumeProject = isBotVolumeDependencySource(mount.source) ? options.sourceProject : undefined;
      const slotPath = dirname(dirname(mount.source));
      const uses = [slotPath, dirname(dirname(slotPath))].map(path => captureDependencyUse(extensionDependencySlot(path, volumeProject)));
      if (!uses.every(isDependencyUseCurrent)) return { ...mount, botNodeDependency: { ...mount.botNodeDependency, updating: true } };
      dependencyUses.push(...uses);
      return mount;
    });
    releaseDependencies = retainDependencyUses(dependencyUses);
    // Bubblewrap cannot create a bind target below the read-only staged
    // workspace mount. Materialize every trusted, host-derived mount point
    // before startup; the task sees the resulting tree read-only.
    for (const mount of sourceMounts) {
      if (mount.botDependencyStore) {
        continue;
      }
      if (!mount.target.startsWith("/workspace/") ||
          mount.target.split("/").some(part => part === "." || part === ".." || part.includes("\0")))
        throw new Error("Bot 来源挂载目标无效");
      const target = join(directory, ...mount.target.slice("/workspace/".length).split("/"));
      if (mount.botNodeDependency) {
        await mkdir(target, { recursive: true, mode: 0o755 });
        continue; // The trusted Supervisor checks files on the Linux filesystem.
      }
      const source = await lstat(mount.source);
      if (source.isSymbolicLink() || !source.isFile() && !source.isDirectory())
        throw new Error("Bot 来源挂载只能是普通文件或文件夹");
      if (source.isDirectory()) await mkdir(target, { recursive: true, mode: 0o755 });
      else {
        await mkdir(dirname(target), { recursive: true, mode: 0o755 });
        await writeFile(target, new Uint8Array(), { flag: "wx", mode: 0o644 });
      }
    }
    const sourceProject = options.sourceProject;
    const poolRoot = botContainerRoot(sourceProject);
    await mkdir(poolRoot, { recursive: true, mode: 0o700 });
    const poolStat = await lstat(poolRoot);
    if (!poolStat.isDirectory() || poolStat.isSymbolicLink()) throw new Error("无效的 Bot 容器池目录");
    const adapter = getSandboxAdapter("container");
    const execution = await adapter.start({ requestId: id,
      workspace: { kind: "bot", taskId: id, poolRoot, sourceProject, sourceMounts, retainedStorage: options.storage },
      cwd: directory, projectDir: poolRoot, readOnlyMounts: sourceMounts, env: {}, executable: adapter.layout.nodeExecutable,
      arguments: [botWorkspaceWorker], constraints: { network: "deny", globalAccess: "deny" }, signal: options.signal });
    let closing: Promise<void> | undefined;
    return { execution, close: () => closing ??= execution.terminate().then(async () => {
      releaseDependencies?.();
      releasePrograms?.();
      await cleanup();
    }).catch(error => { closing = undefined; throw error; }) };
  } catch (error) {
    releaseDependencies?.();
    releasePrograms?.();
    await cleanup();
    throw error;
  }
  async function cleanup() {
    running.delete(id);
    await rm(directory, { force: true, recursive: true }).catch(() => {});
    void collectAbandonedWorkspaces();
  }
}

export async function placeBotTaskFile(directory: string, name: string, content: Uint8Array) {
  const parts = name.split("/");
  if (!safeStagedPath.test(name) || parts.some(part => !part || part === "." || part === ".." || /[. ]$/.test(part)))
    throw new Error("Bot 暂存路径无效");
  const target = resolve(directory, ...parts);
  await mkdir(dirname(target), { recursive: true, mode: 0o755 });
  await writeFile(target, content, { flag: "wx", mode: 0o644 });
}

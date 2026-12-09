import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathKey } from "./path-utils.ts";
import { resultAreas, resultDay, resultFileLifetime, type ResultArea } from "./project-temp-layout.ts";

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";
const linux = process.platform === "linux";
const dirFlags = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const mount = (fd: number) => /^mnt_id:\s*(\d+)$/m.exec(readFileSync(`/proc/self/fdinfo/${fd}`, "utf8"))?.[1];

/** Both publication and collection enter the same ordinary project directories.
 * On Linux keep the directory handle, so a concurrent rename cannot turn a checked path into a symlink traversal. */
export function openResultDirectory(project: string, area: ResultArea, create: boolean) {
  const root = resolve(project);
  const invalid = () => new Error("项目工具结果目录必须是本项目内的普通目录");
  if (pathKey(realpathSync.native(root)) !== pathKey(root)) throw invalid();
  let physical = root, fd = linux ? openSync(root, dirFlags) : undefined;
  try {
    const rootMount = fd === undefined ? undefined : mount(fd);
    if (linux && !rootMount) throw invalid();
    for (const part of [".pi", "tmp", area]) {
      const child = join(fd === undefined ? physical : `/proc/self/fd/${fd}`, part);
      physical = join(physical, part);
      let info = lstatSync(child, { throwIfNoEntry: false });
      if (!info && create) {
        try { mkdirSync(child, { mode: 0o700 }); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
        info = lstatSync(child);
      }
      if (!info) throw Object.assign(new Error("没有项目工具结果目录"), { code: "ENOENT" });
      if (!info.isDirectory()) throw invalid();
      if (fd !== undefined) {
        const next = openSync(child, dirFlags);
        closeSync(fd); fd = next;
        if (mount(next) !== rootMount) throw invalid();
      } else if (pathKey(realpathSync.native(physical)) !== pathKey(physical)) throw invalid();
    }
    const original = fd === undefined ? lstatSync(physical, { bigint: true }) : undefined;
    const verify = () => {
      if (!original) return;
      const current = lstatSync(physical, { bigint: true });
      if (!current.isDirectory() || original.dev !== current.dev || original.ino !== current.ino ||
          pathKey(realpathSync.native(physical)) !== pathKey(physical)) throw invalid();
    };
    return { path: fd === undefined ? physical : `/proc/self/fd/${fd}`, verify, close: () => { if (fd !== undefined) closeSync(fd); } };
  } catch (e) { if (fd !== undefined) closeSync(fd); throw e; }
}

/** No full project scan, recursion, or creation of missing paths. */
export async function pruneProjectResults(project: string, options: {
  now?: number; signal?: AbortSignal; registered?: ReadonlySet<string>;
} = {}) {
  const now = options.now ?? Date.now();
  let removed = 0;
  for (const area of resultAreas) {
    if (options.signal?.aborted) break;
    if ([".pi", ".pi/tmp", `.pi/tmp/${area}`].some(p => options.registered?.has(pathKey(resolve(project, p))))) continue;
    let opened;
    try {
      opened = openResultDirectory(project, area, false);
      for await (const entry of await opendir(opened.path)) {
        if (options.signal?.aborted) break;
        if (!entry.isFile()) continue;
        const lifetime = resultFileLifetime(area, entry.name);
        if (!lifetime) continue;
        const path = join(opened.path, entry.name);
        try {
          const info = await lstat(path);
          if (info.isFile() && info.mtimeMs <= now - lifetime) {
            opened.verify();
            const latest = lstatSync(path, { throwIfNoEntry: false });
            if (latest?.isFile() && latest.ino === info.ino && latest.dev === info.dev && latest.mtimeMs <= now - lifetime) {
              unlinkSync(path); removed++;
            }
          }
        } catch (e) { if (!missing(e)) throw e; }
      }
    } catch (e) { if (!missing(e)) throw e; }
    finally { opened?.close(); }
  }
  return removed;
}

/** One host timer, independent of messages or project activity. Delay the first pass until after startup. */
export function scheduleProjectResultCleanup(projects: () => readonly { path: string }[]) {
  const controller = new AbortController();
  let job: Promise<void> | undefined;
  const warn = (e: unknown) => console.warn("[Pinory] Project temporary results:", e instanceof Error ? e.message : e);
  const schedule = (delay: number) => setTimeout(() => {
    job = (async () => {
      const entries = projects(), registered = new Set(entries.map(p => pathKey(resolve(p.path))));
      for (const { path } of entries) {
        if (controller.signal.aborted) break;
        try { await pruneProjectResults(path, { registered, signal: controller.signal }); }
        catch (e) { warn(e); }
      }
    })().catch(warn).finally(() => { if (!controller.signal.aborted) timer = schedule(resultDay); });
  }, delay).unref();
  let timer = schedule(60_000);
  return async () => { controller.abort(); clearTimeout(timer); await job; };
}

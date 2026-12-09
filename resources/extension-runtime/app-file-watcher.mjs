import { Worker } from "node:worker_threads";
import { packageInstallDirectory } from "./dependency-layout.mjs";

// Keep the dedicated worker self-contained when an App bundles the SDK.
// import.meta.url would point to the App bundle, whose entry must not run again.
const watcherSource = String.raw`(function watchAppTree() {
  const { watch } = require("node:fs");
  const { lstat, readdir } = require("node:fs/promises");
  const { resolve, dirname, basename, join, sep } = require("node:path");
  const { parentPort, workerData } = require("node:worker_threads");
  const ignored = new Set(workerData.ignoredDirectories);
  const watched = new Map(), pending = new Set();
  let timer, running = 0;
  const changed = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = undefined; parentPort.postMessage("changed"); }, 75);
  };
  const report = error => {
    if (!["ENOENT", "ENOTDIR"].includes(error.code)) console.warn("[Pinory] App file watcher failed:", error.message);
  };
  const drop = path => {
    for (const [key, record] of watched) if (key === path || key.startsWith(path + sep)) {
      record.watcher.close(); watched.delete(key);
    }
  };
  const enqueue = path => { pending.add(path); pump(); };
  const scan = async path => {
    let stat;
    try { stat = await lstat(path); } catch (error) { drop(path); report(error); return; }
    if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) { drop(path); return; }
    const identity = String(stat.dev) + ":" + String(stat.ino) + ":" + String(stat.birthtimeMs);
    let record = watched.get(path);
    if (record && record.identity !== identity) { drop(path); record = undefined; }
    if (!record) {
      const directory = stat.isDirectory();
      try {
        const watcher = watch(directory ? path : dirname(path), (event, name) => {
          if (!directory && name && String(name) !== basename(path)) return;
          if (directory && name && ignored.has(String(name))) return;
          changed();
          if (directory && event === "rename") {
            enqueue(path);
            if (name) { const child = join(path, String(name)); if (watched.has(child)) enqueue(child); }
          }
        });
        record = { watcher, identity, children: new Set() };
        watched.set(path, record);
        watcher.on("error", error => { drop(path); report(error); });
      } catch (error) { report(error); return; }
    }
    if (!stat.isDirectory()) return;
    try {
      const entries = await readdir(path, { withFileTypes: true });
      const children = new Set(entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !ignored.has(entry.name)).map(entry => join(path, entry.name)));
      if (watched.get(path) !== record) return;
      for (const child of record.children) if (!children.has(child)) drop(child);
      record.children = children;
      for (const child of children) if (!watched.has(child)) enqueue(child);
    } catch (error) { report(error); }
  };
  function pump() {
    while (running < 4 && pending.size) {
      const path = pending.values().next().value; pending.delete(path); running++;
      void scan(path).catch(report).finally(() => { running--; pump(); });
    }
  }
  for (const path of workerData.paths) enqueue(resolve(path));
})()`;

const defaultIgnoredDirectories = [".pi", ".git", "node_modules", "dependencies", packageInstallDirectory, "runtime-home", "__pycache__"];

/** Recursive watch setup can synchronously scan a large or mounted tree.
 * Keep it off the App request thread, including while the watcher starts. */
export function watchAppFiles(paths, changed, { ignoredDirectories = defaultIgnoredDirectories } = {}) {
  if (!paths.length) return () => {};
  const worker = new Worker(watcherSource, { eval: true, workerData: { paths, ignoredDirectories } });
  worker.on("message", changed);
  worker.on("error", error => console.warn("[Pinory] App file watcher failed:", error.message));
  worker.unref();
  return () => { worker.removeAllListeners("message"); void worker.terminate(); };
}

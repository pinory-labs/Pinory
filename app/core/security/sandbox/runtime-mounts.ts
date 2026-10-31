import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { projectRoot, runtimeDir } from "../../paths.ts";
import { sandboxLayout } from "./registry.ts";
import type { RunnerBackend, SandboxMount } from "./types.ts";

/** Portable installations keep Node outside /usr; expose only its approved directory. */
export function sandboxRuntimeMounts(backend: RunnerBackend): SandboxMount[] {
  const layout = sandboxLayout(backend), mounts: SandboxMount[] = [];
  if (layout.dependencies === "host") {
    const source = join(projectRoot, "node_modules");
    mounts.push({ source, target: layout.filesystem === "mapped" ? "/pinory/node_modules" : source });
  }
  if (layout.mountHostRuntime) mounts.push({ source: dirname(process.execPath), target: dirname(process.execPath) });
  if (layout.runtimeComponents?.length) {
    const components = planRuntimeAssetMounts(runtimeDir, backend, layout.runtimeComponents.map(directory => ({ directory, access: "read" as const })));
    mounts.push(...components.readOnlyMounts);
  }
  return mounts;
}

/** Host-selected component directories. An extension cannot submit these through RPC. */
export function planRuntimeAssetMounts(root: string, backend: RunnerBackend,
  directories: readonly { directory: string; access: "read" | "write" }[], mappedRoot = "/pinory/runtime") {
  const runtimeRoot = resolve(root), mapped = sandboxLayout(backend).filesystem === "mapped";
  const readOnlyMounts: SandboxMount[] = [], writableMounts: SandboxMount[] = [];
  const entries = directories.map(entry => {
    const directory = entry.directory.replaceAll("\\", "/");
    if (directory && (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(directory) || directory.split("/").some(part => part === "." || part === "..")))
      throw new Error("Runtime component directory must stay inside its runtime root");
    if (!directory && entry.access === "write") throw new Error("A component cannot write the entire shared runtime");
    return { ...entry, directory };
  });
  // macOS deny rules and mount-based backends must express the same boundary.
  for (const a of entries) for (const b of entries) if (a.access !== b.access
    && (a.directory === b.directory || !a.directory || b.directory.startsWith(a.directory + "/")))
    throw new Error("Runtime component read and write directories must not overlap");
  for (const entry of entries) {
    let source = runtimeRoot;
    for (const part of entry.directory ? entry.directory.split("/") : []) {
      source = join(source, part);
      try {
        const stat = lstatSync(source);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Runtime component directory contains a link or file: ${source}`);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    if (entry.access === "write") mkdirSync(source, { recursive: true });
    else if (!existsSync(source)) continue;
    const mount = { source, target: mapped ? mappedRoot + (entry.directory ? "/" + entry.directory : "") : source };
    (entry.access === "write" ? writableMounts : readOnlyMounts).push(mount);
  }
  return { readOnlyMounts, writableMounts };
}

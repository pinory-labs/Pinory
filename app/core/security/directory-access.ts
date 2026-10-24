import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { mapExtensionDataDirectories, type ExtensionDataDirectories } from "../../../resources/extension-runtime/extension-data.ts";
import { pathInside } from "./resources.ts";
import type { ExecutionConstraints } from "./types.ts";
import type { RunnerBackend } from "./runner.ts";

/** Private storage is an automatic entitlement, not an expansion of business roots. */
export function extensionStorageAccess(constraints: ExecutionConstraints | undefined, path: string, base?: string): "read" | "write" | undefined {
  const data = constraints?.extensionStorage?.data;
  if (!data) return;
  if ([data.system, data.globalDefaults, data.systemDefaults].some(root => root && storageRootWithoutLinks(root) && pathInside(root, path, base))) return "read";
  if ([data.project, data.global].some(root => root && storageRootWithoutLinks(root) && pathInside(root, path, base))) return "write";
}

// An allocated root must not acquire automatic privileges by being replaced
// with a symlink/junction. The project/installation owner itself may be a link.
function storageRootWithoutLinks(path: string): boolean {
  let current = resolve(path);
  while (true) {
    try { if (lstatSync(current).isSymbolicLink()) return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false; }
    if (basename(current) === ".pi" || dirname(current) === current) return true;
    current = dirname(current);
  }
}

export function canAccessExecutionDirectory(constraints: ExecutionConstraints, path: string, base?: string): boolean {
  return Boolean(extensionStorageAccess(constraints, path, base)) || constraints.roots === undefined
    || constraints.roots.some(root => pathInside(root, path, base));
}

/** Only private storage is mounted automatically; access to other directories uses ordinary roots. */
export function planExtensionDataAccess(data: ExtensionDataDirectories, backend: RunnerBackend) {
  const virtual = backend === "container" || backend === "linux-sandbox";
  const readOnlyMounts: Array<{ source: string; target: string }> = [];
  const writableMounts: Array<{ source: string; target: string }> = [];
  for (const scope of ["project", "global", "system", "globalDefaults", "systemDefaults"] as const) {
    const source = data[scope];
    const readOnly = scope === "system" || scope.endsWith("Defaults");
    if (!source || readOnly && !existsSync(source)) continue;
    if (!storageRootWithoutLinks(source)) throw new Error(`Extension data root contains a link: ${source}`);
    const mount = { source, target: virtual ? `/pinory/data/${scope}` : source };
    (readOnly ? readOnlyMounts : writableMounts).push(mount);
  }
  return { readOnlyMounts, writableMounts,
    data: virtual ? mapExtensionDataDirectories(data, [...readOnlyMounts, ...writableMounts]) : data };
}

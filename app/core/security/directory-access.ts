import { dataMountTarget } from "./sandbox/mount-identity.ts";
import { sandboxLayout } from "./sandbox/registry.ts";
import { agentDir, resourcesDir } from "../paths.ts";
import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { mapExtensionDataDirectories, type ExtensionDataDirectories } from "../../../resources/extension-runtime/extension-data.ts";
import { pathInside, type CanonicalPathReader } from "./resources.ts";
import type { ExecutionConstraints } from "./types.ts";
import type { RunnerBackend } from "./runner.ts";
import { isProjectConfigPath } from "./project-config.ts";
import { isHostPrivatePath } from "./host-private-files.ts";

/** Private storage is an automatic entitlement, not an expansion of business roots. */
export function extensionStorageAccess(constraints: ExecutionConstraints | undefined, path: string, base?: string, readPath?: CanonicalPathReader,
  withoutLinks = storageRootWithoutLinks): "read" | "write" | undefined {
  const data = constraints?.extensionStorage?.data;
  if (!data) return;
  if ([data.system, data.globalDefaults, data.systemDefaults].some(root => root && pathInside(root, path, base, readPath) && withoutLinks(root))) return "read";
  if ([data.project, data.global].some(root => root && pathInside(root, path, base, readPath) && withoutLinks(root))) return "write";
}

// An allocated root must not acquire automatic privileges by being replaced
// with a symlink/junction. The project/installation owner itself may be a link.
export function storageRootWithoutLinks(path: string): boolean {
  let current = resolve(path);
  while (true) {
    try { if (lstatSync(current).isSymbolicLink()) return false; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false; }
    if (basename(current) === ".pi" || dirname(current) === current) return true;
    current = dirname(current);
  }
}

export function canAccessExecutionDirectory(constraints: ExecutionConstraints, path: string, base?: string, readPath?: CanonicalPathReader,
  withoutLinks = storageRootWithoutLinks): boolean {
  if (isHostPrivatePath(path, base, readPath)) return false;
  if (extensionStorageAccess(constraints, path, base, readPath, withoutLinks)) return true;
  // An installed extension must be able to load its own verified code even
  // when it has no general permission to browse or edit project .pi files.
  if (isExtensionPackageDirectory(constraints, path, base, readPath, withoutLinks)) return true;
  if (constraints.projectConfig === false && isProjectConfigPath(base, path, readPath)) return false;
  return constraints.roots === undefined
    || constraints.roots.some(root => pathInside(root, path, base, readPath));
}

/** Code location is separate from the directories an extension may read/write. */
export function isExtensionPackageDirectory(constraints: ExecutionConstraints, path: string, base?: string, readPath?: CanonicalPathReader,
  withoutLinks = storageRootWithoutLinks): boolean {
  const root = constraints.extensionStorage?.packagePath;
  return Boolean(root && pathInside(root, path, base, readPath) && withoutLinks(root));
}

export function canUseExecutionCwd(constraints: ExecutionConstraints, path: string, base?: string): boolean {
  if (isExtensionPackageDirectory(constraints, path, base)) return true;
  if (extensionStorageAccess(constraints, path, base)) return true;
  // Scoped callers cannot use system resources as a command workspace. The
  // host-issued unrestricted-local Agent permission is the only exception.
  if (!constraints.unrestrictedLocalAgent && pathInside(resourcesDir, path)) return false;
  if (constraints.globalAccess !== "write" && pathInside(agentDir, path)) return false;
  return canAccessExecutionDirectory(constraints, path, base);
}

/** Only private storage is mounted automatically; access to other directories uses ordinary roots. */
export function planExtensionDataAccess(data: ExtensionDataDirectories, backend: RunnerBackend, project?: string, projectTarget = "/workspace") {
  const virtual = sandboxLayout(backend).filesystem === "mapped";
  const readOnlyMounts: Array<{ source: string; target: string }> = [];
  const writableMounts: Array<{ source: string; target: string }> = [];
  for (const scope of ["project", "global", "system", "globalDefaults", "systemDefaults"] as const) {
    const source = data[scope];
    const readOnly = scope === "system" || scope.endsWith("Defaults");
    if (!source || readOnly && !existsSync(source)) continue;
    if (!storageRootWithoutLinks(source)) throw new Error(`Extension data root contains a link: ${source}`);
    const mount = { source, target: virtual ? dataMountTarget(source, scope, project, projectTarget) : source };
    (readOnly ? readOnlyMounts : writableMounts).push(mount);
  }
  return { readOnlyMounts, writableMounts,
    data: virtual ? mapExtensionDataDirectories(data, [...readOnlyMounts, ...writableMounts]) : data };
}

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

/** Logical source token resolved by the Supervisor, never a Docker volume. */
export const dependencyImageSourceRoot = "/pinory/extension-data";
/** Stable execution path, independent of business-data scope and backing filesystem. */
export const extensionDependencyTargetRoot = "/pinory/dependencies";

export function extensionDataStorageIdentity(id: string, kind: string): string {
  if (!id || !["app", "plugin", "skill"].includes(kind)) throw new Error("Invalid extension storage identity");
  return createHash("sha256").update(JSON.stringify([kind, id])).digest("hex").slice(0, 32);
}

export function extensionDataStorageSource(id: string, kind: string): string {
  return dependencyImageSource(extensionDataStorageIdentity(id, kind));
}

export function dependencyImageSource(identity: string): string {
  return `${dependencyImageSourceRoot}/${identity}/dependencies`;
}

export function extensionDependencyPath(project: string, id: string, kind: string): string {
  return resolve(project, ".pi", "dependencies", extensionDataStorageIdentity(id, kind));
}

export function extensionDependencyTarget(id: string, kind: string): string {
  return `${extensionDependencyTargetRoot}/${extensionDataStorageIdentity(id, kind)}`;
}

/** Reject symlinks/junctions at each managed component, including the slot. */
export function ensureExtensionDependencyDirectory(project: string, path: string, create = false): boolean {
  for (const current of [join(project, ".pi"), join(project, ".pi", "dependencies"), path]) {
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error(`Invalid extension dependency directory: ${current}`);
    if (!stat) {
      if (!create) return false;
      try { mkdirSync(current); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const concurrent = lstatSync(current, { throwIfNoEntry: false });
        if (!concurrent?.isDirectory() || concurrent.isSymbolicLink()) throw error;
      }
    }
  }
  return true;
}

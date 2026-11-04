import { createHash } from "node:crypto";

/** Private backing store exposed only as an extension's own data/dependencies. */
export const extensionDataVolumeRoot = "/pinory/extension-data";

export function extensionDataStorageIdentity(id: string, kind: string): string {
  if (!id || !["app", "plugin", "skill"].includes(kind)) throw new Error("Invalid extension storage identity");
  return createHash("sha256").update(JSON.stringify([kind, id])).digest("hex").slice(0, 32);
}

/** Internal volume source for the logical .pi/data/<kind>.<id>/dependencies path. */
export function extensionDataStorageSource(id: string, kind: string): string {
  return `${extensionDataVolumeRoot}/${extensionDataStorageIdentity(id, kind)}/dependencies`;
}

export function isExtensionDataStorageSource(source: string, id: string, kind: string): boolean {
  const root = extensionDataStorageSource(id, kind);
  return (source === root || source.startsWith(root + "/"))
    && !source.split("/").some(segment => segment === "." || segment === "..");
}

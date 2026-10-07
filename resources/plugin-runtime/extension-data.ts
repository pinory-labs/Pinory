/** Shared SDK path contract, also used by the host policy and persistence layers. */
import { join, resolve } from "node:path";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";

export type ExtensionKind = "app" | "plugin" | "skill";

/** One directory immediately under .pi/data; kinds cannot share private data. */
export function extensionDataSegments(id: string, kind: ExtensionKind): string[] {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)) throw new Error(`Invalid extension identity: ${id}`);
  const parts = kind === "app" ? id.split(":") : [id];
  if (parts.some(part => !part || part === "." || part === "..")) throw new Error(`Invalid extension identity: ${id}`);
  return [`${kind}.${encodeURIComponent(parts[0]!)}`, ...parts.slice(1)];
}

export function extensionDataPath(ownerRoot: string, id: string, kind: ExtensionKind = "plugin"): string {
  return join(resolve(ownerRoot), ".pi", "data", ...extensionDataSegments(id, kind));
}

/** Create components individually so a linked parent cannot redirect writes. */
export function ensureExtensionDataDirectory(ownerRoot: string, id: string, kind: ExtensionKind = "plugin"): string {
  let current = realpathSync(ownerRoot);
  for (const segment of [".pi", "data", ...extensionDataSegments(id, kind)]) {
    current = join(current, segment);
    try { mkdirSync(current); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const stat = lstatSync(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Extension data path must be a directory without links: ${current}`);
  }
  return current;
}

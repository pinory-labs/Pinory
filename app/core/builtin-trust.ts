import { realpathSync } from "node:fs";
import { join } from "node:path";
import { resourceAppsDir, resourceExtensionsDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import type { PrincipalRef } from "./security/types.ts";

// Host-only provenance. JSON/Worker callers cannot manufacture this symbol.
const provenance = Symbol("bundled-operation");
const shipped = {
  plugin: new Set(["pi-channels", "pi-knowledge", "pi-plugin-manager", "pi-secrets-local", "pinory-browser", "pinory-memory"]),
  app: new Set(["pinory-files", "pinory-starbreaker", "pinory-tasks"])
};
export function isBundledInstallation(kind: string, id: string, path: string): boolean {
  if (kind !== "plugin" && kind !== "app" || !shipped[kind].has(id)) return false;
  const root = kind === "app" ? resourceAppsDir : resourceExtensionsDir;
  try { return pathKey(realpathSync(path)) === pathKey(join(realpathSync(root), id)); } catch { return false; }
}
export function markBuiltin<T extends object>(request: T): T {
  return { ...request, [provenance]: true };
}
export function unmarkBuiltin<T extends object>(request: T): T {
  const clean = { ...request };
  delete (clean as Record<symbol, unknown>)[provenance];
  return clean;
}
export function isBuiltin(request: object): boolean { return (request as Record<symbol, unknown>)[provenance] === true; }
export function builtinChain(chain: PrincipalRef[], resolve: (kind: "app" | "plugin", id: string) => string | undefined): boolean {
  return chain.every(item => {
    if (item.kind === "skill") return false;
    if (item.kind !== "plugin" && item.kind !== "app") return true;
    const path = resolve(item.kind, item.id);
    return Boolean(path && isBundledInstallation(item.kind, item.id, path));
  });
}

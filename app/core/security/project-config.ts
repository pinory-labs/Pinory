import { join } from "node:path";
import { pathInside } from "./resources.ts";
import { permissionSourceKey } from "../../shared/permission-categories.ts";
import type { PrincipalRef, SecurityPolicy } from "./types.ts";

/** Every extension in the originating chain must be explicitly authorized.
 * Calling the Agent or another extension cannot discard an origin's ceiling.
 * Skills inherit their caller's authority rather than owning a settings switch.
 */
export function projectConfigAllowed(chain: readonly PrincipalRef[], preferences: SecurityPolicy["sourcePermissions"]): boolean {
  return chain.filter(ref => ref.kind === "app" || ref.kind === "plugin")
    .every(ref => preferences?.[permissionSourceKey(ref)]?.["project-config"] === "allow");
}

export function isProjectConfigPath(projectDir: string | undefined, path: string): boolean {
  return Boolean(projectDir && pathInside(join(projectDir, ".pi"), path, projectDir));
}

/** Authorization records belong to Core, even when an extension may edit .pi.
 * Writes to a parent could otherwise remove or replace those records as well.
 */
export function isHostControlPath(projectDir: string | undefined, path: string, write = false, operation?: string): boolean {
  if (!projectDir) return false;
  const root = join(projectDir, ".pi", "pinory");
  // Directory previews ask whether children can be created. Removing/replacing
  // the directory is a separate write, checked again by the mutation handler.
  const replacesDirectory = write && operation !== "workspace.inspect" && operation !== "workspace.locations";
  return pathInside(root, path, projectDir) || replacesDirectory && pathInside(path, root, projectDir);
}

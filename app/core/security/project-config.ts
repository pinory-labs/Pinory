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

import { join } from "node:path";
import { nativeCanonicalPath, pathInside, type CanonicalPathReader } from "./resources.ts";
import { projectPiWriteIssue } from "../project-pi-layout.ts";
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

export function isProjectConfigPath(projectDir: string | undefined, path: string, readPath?: CanonicalPathReader): boolean {
  return Boolean(projectDir && pathInside(join(projectDir, ".pi"), path, projectDir, readPath));
}

/** Both authorization layers use the same shape and canonical-path rules. An
 * authorized removal may retire old entries; newly created destinations never
 * acquire permission just because the source of a move was valid. */
export function projectConfigWriteIssue(project: string | undefined, path: string, operation?: string, readPath: CanonicalPathReader = nativeCanonicalPath) {
  if (!project || operation === "workspace.delete" || operation === "workspace.move.source") return;
  const type = operation === "workspace.mkdir" ? "directory" :
    ["workspace.upload","workspace.commit","agent.write","agent.edit"].includes(operation ?? "") ? "file" : "either";
  return projectPiWriteIssue(project, path, type) ??
    (isProjectConfigPath(project, path, readPath) ? projectPiWriteIssue(readPath(project), readPath(path, project), type) : undefined);
}

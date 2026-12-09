import { readProjectRuntimeSettings } from "./project-settings.ts";
import { currentRequestIdentity } from "./request-identity.ts";

export type ResourceScope = "global" | "project";

export function canManageGlobalResources(projectDir: string): boolean {
  return currentRequestIdentity()?.provider !== "oidc"
    && readProjectRuntimeSettings(projectDir).executionMode === "host-unrestricted";
}

export class ResourceScopeError extends Error {}

export function assertResourceScopeAllowed(projectDir: string, scope: ResourceScope, operation: string): void {
  if (scope !== "global") return;
  if (currentRequestIdentity()?.provider === "oidc") {
    throw new ResourceScopeError(`${operation}需要宿主资源管理权限；当前只能修改项目资源。`);
  }
  if (!canManageGlobalResources(projectDir)) {
    throw new ResourceScopeError(`${operation}需要项目外访问权限；当前项目只能修改项目资源。`);
  }
}

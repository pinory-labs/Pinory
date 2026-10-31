import { readProjectRuntimeSettings } from "./project-settings.ts";

export type ResourceScope = "global" | "project";

export function assertResourceScopeAllowed(projectDir: string, scope: ResourceScope, operation: string): void {
  if (scope !== "global") return;
  const settings = readProjectRuntimeSettings(projectDir);
  if (settings.executionMode === "project-isolated") {
    throw new Error(`${operation}需要项目外访问权限；当前项目只能修改项目资源。`);
  }
}

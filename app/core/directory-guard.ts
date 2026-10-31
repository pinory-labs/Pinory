import { resolve } from "node:path";
import { internalPiExtensionPath } from "./paths.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { pathInside } from "./security/resources.ts";
import { hostProjectPath } from "./security/sandbox/environment.ts";

export const directoryGuardExtensionDir = internalPiExtensionPath("directory-guard");

export function isDirectoryRestrictionEnabled(projectDir: string): boolean {
  return readProjectRuntimeSettings(projectDir).executionMode === "project-isolated";
}

export function assertPathAllowedByDirectoryRestriction(projectDir: string, pathValue: string, label: string): string {
  if (!isDirectoryRestrictionEnabled(projectDir)) return resolveProjectPath(projectDir, pathValue);
  return assertPathInsideProjectDirectory(projectDir, pathValue, label);
}

export function assertPathInsideProjectDirectory(projectDir: string, pathValue: string, label: string): string {
  const resolvedPath = resolveProjectPath(projectDir, pathValue);
  if (pathInside(projectDir, resolvedPath) || workspaceAccess.sharedAccess(projectDir, resolvedPath)) return resolvedPath;
  throw new Error(`${label} 被文件范围阻止：${pathValue} 不在当前项目及已加入的共享中。`);
}

function resolveProjectPath(projectDir: string, pathValue: string): string {
  const trimmed = stripShellQuotes(pathValue.trim());
  return (isDirectoryRestrictionEnabled(projectDir) ? hostProjectPath(projectDir, trimmed) : undefined)
    ?? resolve(projectDir, trimmed || ".");
}

function stripShellQuotes(value: string): string {
  if (value.length < 2) return value;
  const first = value[0];
  const last = value[value.length - 1];
  return (first === last && (first === "'" || first === "\"" || first === "`")) ? value.slice(1, -1) : value;
}

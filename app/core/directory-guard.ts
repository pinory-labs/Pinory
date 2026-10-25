import { resolve } from "node:path";
import { internalPiExtensionPath } from "./paths.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { workspaceAccess } from "./workspace-access.ts";
import { pathInside } from "./security/resources.ts";
import { agentCommandResourcePaths, commandPathCandidates, maskCommandUrls } from "./command-paths.ts";
import type { AgentResource } from "./agent-resources.ts";

export type DirectoryGuardViolation = {
  reason: string;
  value: string;
};

export const directoryGuardExtensionDir = internalPiExtensionPath("directory-guard");

const relativeTraversalPattern = /(^|[\s"'`=;|&()<>])\.\.(?=$|[\\/]|[\s"'`=;|&()<>])/;
const homeReferencePattern = /(^|[\s"'`=;|&()<>])(?:~(?=$|[\\/])|\$HOME\b|\$\{HOME\}\b|\$env:HOME\b|\$env:USERPROFILE\b|%HOME%|%USERPROFILE%)/i;

export function isDirectoryRestrictionEnabled(projectDir: string): boolean {
  return readProjectRuntimeSettings(projectDir).directoryRestriction === "project";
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

export function assertCommandAllowedByDirectoryRestriction(projectDir: string, command: string): void {
  if (!isDirectoryRestrictionEnabled(projectDir)) return;
  assertCommandInsideProjectDirectory(projectDir, command);
}

export function assertCommandInsideProjectDirectory(projectDir: string, command: string, resources: readonly AgentResource[] = []): void {
  const violation = findCommandDirectoryGuardViolation(projectDir, command, resources);
  if (!violation) return;
  throw new Error(`命令被目录限制阻止：${violation.reason}（${violation.value}）。项目目录：${projectDir}`);
}

export function findCommandDirectoryGuardViolation(projectDir: string, command: string, resources: readonly AgentResource[] = []): DirectoryGuardViolation | undefined {
  const pathCommand = maskCommandUrls(command);
  if (relativeTraversalPattern.test(pathCommand)) {
    return {
      reason: "命令包含 .. 路径跳转",
      value: ".."
    };
  }

  const homeReference = pathCommand.match(homeReferencePattern)?.[0]?.trim();
  if (homeReference) {
    return {
      reason: "命令引用了用户主目录",
      value: homeReference
    };
  }

  const resourcePaths = agentCommandResourcePaths(command, projectDir, resources);
  for (const candidate of commandPathCandidates(command)) {
    const target = resolveProjectPath(projectDir, candidate.path);
    if (!pathInside(projectDir, target) && workspaceAccess.sharedAccess(projectDir, target) !== "write"
      && !resourcePaths.some(path => path.start === candidate.start && isSameOrInsideDirectory(path.path, target))) {
      return {
        reason: "命令包含项目目录外的绝对路径",
        value: candidate.path
      };
    }
  }

  return undefined;
}

function resolveProjectPath(projectDir: string, pathValue: string): string {
  const trimmed = stripShellQuotes(pathValue.trim());
  return resolve(projectDir, trimmed || ".");
}

function stripShellQuotes(value: string): string {
  if (value.length < 2) return value;
  const first = value[0];
  const last = value[value.length - 1];
  return (first === last && (first === "'" || first === "\"" || first === "`")) ? value.slice(1, -1) : value;
}

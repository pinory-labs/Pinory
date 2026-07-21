import { join, resolve } from "node:path";
import { internalPiExtensionPath } from "./paths.ts";
import { isSameOrInsideDirectory } from "./path-utils.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";

export type DirectoryGuardViolation = {
  reason: string;
  value: string;
};

export const directoryGuardExtensionDir = internalPiExtensionPath("directory-guard");

const commandPathTokenPattern = /(?:[A-Za-z]:[\\/][^\s"'`<>|;&)]*|\\\\[^\s"'`<>|;&)]*|(?<![\w:])\/[^\s"'`<>|;&)]*)/g;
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
  if (isSameOrInsideDirectory(projectDir, resolvedPath)) return resolvedPath;
  throw new Error(`${label} 被目录限制阻止：${pathValue} 不在项目目录内。项目目录：${projectDir}`);
}

export function assertCommandAllowedByDirectoryRestriction(projectDir: string, command: string): void {
  if (!isDirectoryRestrictionEnabled(projectDir)) return;
  assertCommandInsideProjectDirectory(projectDir, command);
}

export function assertCommandInsideProjectDirectory(projectDir: string, command: string): void {
  const violation = findCommandDirectoryGuardViolation(projectDir, command);
  if (!violation) return;
  throw new Error(`命令被目录限制阻止：${violation.reason}（${violation.value}）。项目目录：${projectDir}`);
}

export function findCommandDirectoryGuardViolation(projectDir: string, command: string): DirectoryGuardViolation | undefined {
  if (relativeTraversalPattern.test(command)) {
    return {
      reason: "命令包含 .. 路径跳转",
      value: ".."
    };
  }

  const homeReference = command.match(homeReferencePattern)?.[0]?.trim();
  if (homeReference) {
    return {
      reason: "命令引用了用户主目录",
      value: homeReference
    };
  }

  for (const candidate of extractCommandPathCandidates(command)) {
    if (!isSameOrInsideDirectory(projectDir, resolveProjectPath(projectDir, candidate))) {
      return {
        reason: "命令包含项目目录外的绝对路径",
        value: candidate
      };
    }
  }

  return undefined;
}

function resolveProjectPath(projectDir: string, pathValue: string): string {
  const trimmed = stripShellQuotes(pathValue.trim());
  return resolve(projectDir, trimmed || ".");
}

function extractCommandPathCandidates(command: string): string[] {
  return [...command.matchAll(commandPathTokenPattern)]
    .map((match) => stripTrailingPunctuation(stripShellQuotes(match[0])))
    .filter(isCommandPathCandidate);
}

function isCommandPathCandidate(value: string): boolean {
  if (!value) return false;
  if (value.startsWith("/") && !value.startsWith("//") && !value.includes("/", 1) && !value.includes(".", 1)) {
    return false;
  }
  return true;
}

function stripShellQuotes(value: string): string {
  if (value.length < 2) return value;
  const first = value[0];
  const last = value[value.length - 1];
  return (first === last && (first === "'" || first === "\"" || first === "`")) ? value.slice(1, -1) : value;
}

function stripTrailingPunctuation(value: string): string {
  return value.replace(/[,.]+$/g, "");
}

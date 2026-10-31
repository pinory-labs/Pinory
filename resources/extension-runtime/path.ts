/**
 * Shared path utilities; these helpers never grant filesystem access.
 *
 * This module is part of the extension runtime and is loaded directly by
 * installed apps/plugins in production. Keep the implementation here instead
 * of importing from app/core so a packaged runtime does not depend on the
 * development-only /app/app source tree.
 */
import { isAbsolute, normalize, posix, relative, resolve } from "node:path";

export function normalizePathInput(pathValue: string): string {
  const trimmed = pathValue.trim();
  assertNativePathInput(trimmed);
  return trimmed;
}

export function assertNativePathInput(pathValue: string): void {
  if (process.platform === "win32") {
    if (countWindowsDrivePrefixes(pathValue) > 1) {
      throw new Error(`Path contains multiple Windows drive prefixes: ${pathValue}`);
    }
    if (/^[\\/]mnt[\\/][A-Za-z][\\/]/.test(pathValue)) {
      throw new Error(`Windows runtime cannot use WSL paths: ${pathValue}`);
    }
    return;
  }

  if (/(?:^|[\\/])[A-Za-z]:[\\/]/.test(pathValue)) {
    throw new Error(`Linux/Docker runtime cannot use Windows paths: ${pathValue}`);
  }
}

export function pathKey(pathValue: string): string {
  const normalizedPath = trimTrailingPathSeparators(normalize(resolve(normalizePathInput(pathValue))));
  return process.platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath;
}

export function pathsEqual(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

export function isPathInsideDirectory(parentDir: string, targetPath: string): boolean {
  const result = relative(resolve(normalizePathInput(parentDir)), resolve(normalizePathInput(targetPath)));
  return result === "" || (!result.startsWith("..") && !isAbsolute(result));
}

export function isSameOrInsideDirectory(parentDir: string, targetPath: string): boolean {
  return pathsEqual(parentDir, targetPath) || isPathInsideDirectory(parentDir, targetPath);
}

export function normalizeRelativePathForCompare(pathValue: string): string {
  const normalizedPath = posix.normalize(pathValue.replace(/\\/g, "/")).replace(/^\/+/, "");
  return process.platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath;
}

function trimTrailingPathSeparators(pathValue: string): string {
  return pathValue.replace(/[\\/]+$/g, "") || pathValue;
}

function countWindowsDrivePrefixes(pathValue: string): number {
  return Array.from(pathValue.matchAll(/[A-Za-z]:[\\/]/g)).length;
}

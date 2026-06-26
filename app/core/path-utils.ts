import { isAbsolute, normalize, posix, relative, resolve } from "node:path";

export function pathKey(pathValue: string): string {
  const normalizedPath = trimTrailingPathSeparators(normalize(resolve(pathValue)));
  return process.platform === "win32" ? normalizedPath.toLowerCase() : normalizedPath;
}

export function pathsEqual(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

export function isPathInsideDirectory(parentDir: string, targetPath: string): boolean {
  const result = relative(resolve(parentDir), resolve(targetPath));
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

import { join } from "node:path";

// Only an installation transaction creates this derived tree. Never import or publish it.
export const packageInstallDirectory = ".pinory-installed";

/** The caller is the execution process, not the Pinory desktop. */
export function dependencyPlatformKey(platform = process.platform, arch = process.arch) {
  const os = platform === "win32" ? "win" : platform === "darwin" ? "macos" : platform;
  if (!/^[a-z0-9]+$/.test(os) || !/^[a-z0-9]+$/.test(arch)) throw new Error("Invalid dependency platform");
  return `${os}-${arch}`;
}

export function platformDependencyDirectory(root, platform = process.platform, arch = process.arch) {
  return join(root, dependencyPlatformKey(platform, arch));
}

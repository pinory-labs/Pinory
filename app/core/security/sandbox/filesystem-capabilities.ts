import { statfsSync } from "node:fs";

export type ExtensionDependencyStorage = "extension-data" | "private-linux-volume";

const filesystemsWithoutReliableLinuxPackageSemantics = new Set([
  0x01021997, // 9p
  0x6969, // NFS
  0xff534d42, // CIFS/SMB
  0xfe534d42, // SMB2
  0x65735546, // FUSE, including virtiofs
  0x786f4256, // VirtualBox shared folders
  0x53464846 // WSL DrvFS
]);

/** Decide whether Linux package tools can safely install in the project's data directory. */
export function extensionDependencyStorage(projectDir: string, options: {
  platform?: NodeJS.Platform;
  statfs?: (path: string) => number | bigint;
} = {}): ExtensionDependencyStorage {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") return "private-linux-volume";

  let filesystemType: number | bigint;
  try {
    filesystemType = options.statfs ? options.statfs(projectDir) : statfsSync(projectDir).type;
  } catch {
    // Unknown storage is treated conservatively because a failed chmod halfway
    // through an install leaves a broken environment in the extension's data.
    return "private-linux-volume";
  }
  return filesystemsWithoutReliableLinuxPackageSemantics.has(Number(filesystemType) >>> 0)
    ? "private-linux-volume" : "extension-data";
}


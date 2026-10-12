import { existsSync } from "node:fs";
import { join } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { runtimeGitDir } from "../paths.ts";

export function getPinoryShellConfig(): ReturnType<typeof getShellConfig> {
  // Resolve relative to this installation, never the user's project cwd.
  // The resolved path is used only to launch the process, not persisted.
  const bundledBash = join(runtimeGitDir, "bin", "bash.exe");
  return getShellConfig(process.platform === "win32" && existsSync(bundledBash) ? bundledBash : undefined);
}

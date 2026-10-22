import { existsSync } from "node:fs";
import { join } from "node:path";
import type { getShellConfig as PiShellConfig } from "@earendil-works/pi-coding-agent";
import { runtimeGitDir } from "../paths.ts";

export async function getPinoryShellConfig(): Promise<ReturnType<typeof PiShellConfig>> {
  // Importing Pi's public barrel loads the Agent and providers. Ordinary
  // executable/Worker launches do not need a shell or any of those modules.
  const { getShellConfig } = await import("@earendil-works/pi-coding-agent");
  // Resolve relative to this installation, never the user's project cwd.
  // The resolved path is used only to launch the process, not persisted.
  const bundledBash = join(runtimeGitDir, "bin", "bash.exe");
  return getShellConfig(process.platform === "win32" && existsSync(bundledBash) ? bundledBash : undefined);
}

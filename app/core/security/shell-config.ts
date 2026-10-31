import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import type { getShellConfig as PiShellConfig } from "@earendil-works/pi-coding-agent";
import { runtimeBashExecutable } from "../paths.ts";
import { prependPathEntries } from "../../../resources/extension-runtime/runtime-environment.mjs";

export async function getPinoryShellConfig(): Promise<ReturnType<typeof PiShellConfig>> {
  // Importing Pi's public barrel loads the Agent and providers. Ordinary
  // executable/Worker launches do not need a shell or any of those modules.
  const { getShellConfig } = await import("@earendil-works/pi-coding-agent");
  // Resolve relative to this installation, never the user's project cwd.
  // The resolved path is used only to launch the process, not persisted.
  if (process.platform === "win32" && (!runtimeBashExecutable || !existsSync(runtimeBashExecutable)))
    throw new Error("Windows Agent commands require the installed Pinory Bash runtime.");
  const config = getShellConfig(process.platform === "win32" ? runtimeBashExecutable : undefined);
  if (!/^bash(?:\.exe)?$/i.test(basename(config.shell))) throw new Error("Agent 命令执行需要 Bash；当前环境只找到 sh。");
  return config;
}

export function pinoryShellEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (process.platform !== "win32" || !runtimeBashExecutable) return environment;
  const shellEnvironment = { ...environment };
  for (const key of Object.keys(shellEnvironment)) if (key.toLowerCase() === "path") delete shellEnvironment[key];
  shellEnvironment.PATH = prependPathEntries(environment.PATH ?? environment.Path ?? "", [dirname(runtimeBashExecutable)], "win32");
  return shellEnvironment;
}

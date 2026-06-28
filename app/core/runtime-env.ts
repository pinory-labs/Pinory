import { mkdirSync } from "node:fs";
import { platform } from "node:os";
import { delimiter, join } from "node:path";
import { agentDir, appHomeDir, piPackageDir, resourcesDir, sessionDir } from "./paths.ts";

function packagedToolsDir(): string {
  return join(resourcesDir, "tools", platform(), "bin");
}

export function ensurePiAgentUiRuntimeDirs(cwd?: string): void {
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  if (cwd) mkdirSync(cwd, { recursive: true });
}

export function createPiAgentUiEnvironment(extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const toolsDir = packagedToolsDir();
  const binDir = join(agentDir, "bin");
  const existingPath = extraEnv.PATH ?? process.env.PATH ?? "";
  const mergedPath = [binDir, toolsDir, existingPath].filter(Boolean).join(delimiter);
  const offline = extraEnv.PI_OFFLINE ?? process.env.PI_OFFLINE;
  const skipVersionCheck = extraEnv.PI_SKIP_VERSION_CHECK ?? process.env.PI_SKIP_VERSION_CHECK ?? "1";
  return {
    ...process.env,
    HOME: appHomeDir,
    USERPROFILE: appHomeDir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_PACKAGE_DIR: piPackageDir,
    PIAGENTUI_RESOURCES_DIR: resourcesDir,
    ...extraEnv,
    ...(offline ? { PI_OFFLINE: offline } : {}),
    ...(skipVersionCheck ? { PI_SKIP_VERSION_CHECK: skipVersionCheck } : {}),
    PATH: mergedPath
  };
}

export function applyPiAgentUiEnvironment(cwd?: string): void {
  ensurePiAgentUiRuntimeDirs(cwd);
  Object.assign(process.env, createPiAgentUiEnvironment());
}

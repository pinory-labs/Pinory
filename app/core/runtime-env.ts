import { mkdirSync } from "node:fs";
import { agentDir, appHomeDir, piPackageDir, resourcesDir, sessionDir } from "./paths.ts";

export function ensurePiAgentUiRuntimeDirs(cwd?: string): void {
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(sessionDir, { recursive: true });
  if (cwd) mkdirSync(cwd, { recursive: true });
}

export function createPiAgentUiEnvironment(extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: appHomeDir,
    USERPROFILE: appHomeDir,
    PI_CODING_AGENT_DIR: agentDir,
    PI_CODING_AGENT_SESSION_DIR: sessionDir,
    PI_PACKAGE_DIR: piPackageDir,
    PIAGENTUI_RESOURCES_DIR: resourcesDir,
    PI_OFFLINE: process.env.PI_OFFLINE ?? "1",
    PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK ?? "1",
    ...extraEnv
  };
}

export function applyPiAgentUiEnvironment(cwd?: string): void {
  ensurePiAgentUiRuntimeDirs(cwd);
  Object.assign(process.env, createPiAgentUiEnvironment());
}

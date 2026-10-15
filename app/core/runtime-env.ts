import { mkdirSync } from "node:fs";
import { ensureRuntimeLayout, resolveRuntimeLayout, runtimeEnvironment } from "../../resources/extension-runtime/runtime-environment.mjs";
import { projectRoot } from "./paths.ts";
export { prependPathEntries } from "../../resources/extension-runtime/runtime-environment.mjs";

export function ensurePinoryRuntimeDirs(cwd?: string): void {
  ensureRuntimeLayout(resolveRuntimeLayout(projectRoot));
  if (cwd) mkdirSync(cwd, { recursive: true });
}

export function createPinoryEnvironment(extraEnv: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return runtimeEnvironment(resolveRuntimeLayout(projectRoot), { ...process.env, ...extraEnv });
}

export function applyPinoryEnvironment(cwd?: string): void {
  ensurePinoryRuntimeDirs(cwd);
  Object.assign(process.env, createPinoryEnvironment());
}

import type { RuntimeLayout, RuntimeInstallation } from "./runtime-environment.mjs";
import type { RuntimeCommandResult } from "./runtime-manager.mjs";

export type RuntimeComponentCategory = "runtime" | "compiler" | "tool" | "browser";
export type RuntimeComponent = Readonly<{
  id: string;
  directory: string;
  category: RuntimeComponentCategory;
  description: string;
  origins: readonly string[];
  targets: readonly string[];
  nativeInstaller?: boolean;
  buildTargets?: readonly string[];
}>;
export const runtimeComponents: readonly RuntimeComponent[];
export function runtimeComponent(id: string): RuntimeComponent | undefined;
export function runtimeComponentSupports(id: string, platform: string, arch: string): boolean;
export function runtimeComponentCanInstall(id: string, platform: string, arch: string): boolean;
export function runtimeComponentBuildTarget(id: string, target?: string): string | undefined;
export function runtimeComponentDirectory(id: string, version: string, platform: string, arch: string): string;
export function installedRuntimeComponent(id: string, runtime: string, platform: string, arch: string,
  requirement?: string, buildTarget?: string): RuntimeInstallation | undefined;
export function resolveRuntimeComponentVersion(options: { id: string; requirement?: string; platform: string; arch: string;
  download?: typeof fetch }): Promise<string>;
export function installRuntimeComponent(options: { id: string; version: string; platform: string; arch: string;
  layout: RuntimeLayout; env?: NodeJS.ProcessEnv; buildTarget?: string;
  onProgress?: (progress: { received: number; total?: number }) => void;
  run?: (executable: string, args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<RuntimeCommandResult>;
  policy?: import("./download-sources.mjs").SourcePolicy | null; download?: typeof fetch }): Promise<RuntimeInstallation>;

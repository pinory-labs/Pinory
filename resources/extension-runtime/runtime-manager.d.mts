import type { RuntimeLayout } from "./runtime-environment.mjs";
export type RuntimeDistribution = { version: string; platforms: Record<string, { url: string; sha256: string; executable: string; root?: string }> };
export type RuntimeEnvironmentSpec = { language: string; version?: string; executable?: string; dependencies?: { lockFiles: Record<string, string> }; distribution?: RuntimeDistribution; probeArgs?: string[]; target?: string };
export type RuntimeEnvironmentDeclaration = RuntimeEnvironmentSpec & { subprocesses?: Record<string, RuntimeEnvironmentSpec> };
export type RuntimeCommandResult = { code: number | null; stdout: string; stderr: string };
export type RuntimeExecutor = (executable: string, args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<RuntimeCommandResult>;
export const runtimeVersions: { node: string; python: string };
export function runtimeInstallationDirectory(layout: Pick<RuntimeLayout, "runtime"> | { runtime: string }, language: string, version: string, platform?: string, arch?: string): string;
export function runtimeExecutablePath(layout: Pick<RuntimeLayout, "runtime"> | { runtime: string }, language: "node" | "python", version: string, platform?: string, arch?: string): string;
export function runtimeExecutableTarget(language: "node" | "python", version: string, platform: "linux", arch: string): string;
export function installRuntimeDistribution(options: { language: "node" | "python"; version?: string; platform: string; arch: string; layout: Pick<RuntimeLayout, "runtime"> | { runtime: string };
  env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch }): Promise<string>;
export function resolveSearchRuntime(options: { tool: "rg" | "fd"; layout: RuntimeLayout; env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch; allowInstall?: boolean }): Promise<string>;
export function executeProcess(executable: string, args: string[], options?: Parameters<RuntimeExecutor>[2]): Promise<RuntimeCommandResult>;
export function versionMatches(actual: string, requirement?: string): boolean;
export function resolveDependencyLockFile(lockFiles: Record<string, string>, platform?: string, arch?: string): string;
export function packagePath(root: string, entry: string): string;
export function withRuntimeLock<T>(target: string, action: () => Promise<T>): Promise<T>;
export class RuntimeInstallationRequiredError extends Error { code: string; directory: string; stage: string; constructor(directory: string); }
export class DependencyInstallationRequiredError extends Error { code: string; language: string; networkRequired: boolean; stage: string; constructor(language: string, networkRequired?: boolean); }
export function resolveLanguageRuntime(options: Omit<RuntimeEnvironmentDeclaration, "dependencies"> & { layout: RuntimeLayout; env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch; allowInstall?: boolean }): Promise<{ executable: string; version: string; source: string; env?: Record<string, string>; tools?: Record<string, string> }>;
export function prepareExtensionEnvironment(options: { environment?: RuntimeEnvironmentDeclaration; command: string; args?: string[]; packageRoot: string; dataRoot?: string; dependencyRoot?: string; packageHash?: string; dependencyInputsHash?: string; nodePackageMode?: "command" | "module"; runtimeStorage?: "shared" | "extension"; layout: RuntimeLayout; env?: Record<string, string>; run?: RuntimeExecutor; download?: typeof fetch; allowInstall?: boolean; allowDependencyInstall?: boolean }): Promise<{ executable: string; args: string[]; cwd: string; packageRoot?: string; dependencyModulesRoot?: string; packageFingerprint?: string; env: Record<string, string> }>;

import type { RuntimeLayout } from "./runtime-environment.mjs";
export type RuntimeDistribution = { version: string; platforms: Record<string, { url: string; sha256: string; executable: string; root?: string }> };
export type RuntimeEnvironmentSpec = { language: string; version?: string; executable?: string; dependencies?: { lockFiles: Record<string, string> }; distribution?: RuntimeDistribution; probeArgs?: string[]; target?: string };
export type RuntimeEnvironmentDeclaration = RuntimeEnvironmentSpec & { subprocesses?: Record<string, RuntimeEnvironmentSpec> };
export type RuntimeProxyEnvironment = Partial<Record<"http_proxy" | "HTTP_PROXY" | "https_proxy" | "HTTPS_PROXY", string>> &
  Partial<Record<"no_proxy" | "NO_PROXY", string>>;
export type RuntimeCommandResult = { code: number | null; stdout: string; stderr: string };
export type ArchiveProgress = { received: number; total?: number; verified?: boolean };
export type PreparationProgress =
  | { stage: "packages"; completed: number; total: number; received: number; totalBytes?: number }
  | { stage: "runtime"; received: number; total?: number }
  | { stage: "extracting" | "installing" | "checking" }
  | { stage: "lock-mismatch"; name: string };
export type RuntimeExecutor = (executable: string, args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<RuntimeCommandResult>;
export const runtimeVersions: { node: string; python: string };
export function renameManagedDirectory(source: string, destination: string): Promise<void>;
export function recoverInterruptedDependencies(root: string, options?: {
  language?: string; runtimeHome?: string; reserve?: () => (() => void) | undefined;
}): Promise<void>;
export function runtimeProxyEnvironment(env?: NodeJS.ProcessEnv): RuntimeProxyEnvironment;
export function fetchRuntimeDistribution(url: string | URL, options?: RequestInit, proxyEnvironment?: RuntimeProxyEnvironment): Promise<Response>;
export function runtimeInstallationDirectory(layout: Pick<RuntimeLayout, "runtime"> | { runtime: string }, language: string, version: string, platform?: string, arch?: string): string;
export function runtimeExecutablePath(layout: Pick<RuntimeLayout, "runtime"> | { runtime: string }, language: "node" | "python", version: string, platform?: string, arch?: string): string;
export function runtimeExecutableTarget(language: "node" | "python", version: string, platform: "linux", arch: string): string;
export function installRuntimeDistribution(options: { language: "node" | "python"; version?: string; platform: string; arch: string; layout: Pick<RuntimeLayout, "runtime"> | { runtime: string }; policy?: import("./download-sources.mjs").SourcePolicy | null;
  env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch; onProgress?: (progress: ArchiveProgress) => void }): Promise<string>;
export function resolveSearchRuntime(options: { tool: "rg" | "fd"; layout: RuntimeLayout; env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch; allowInstall?: boolean }): Promise<string>;
export function resolveRuntimeDistributionVersion(options: { language: "node" | "python"; version?: string; platform: string; arch: string; download?: typeof fetch }): Promise<string>;
export function resolveSearchRuntimeVersion(options: { tool: "rg" | "fd"; version?: string; platform: string; arch: string; download?: typeof fetch }): Promise<string>;
export function installSearchRuntime(options: { tool: "rg" | "fd"; version?: string; platform: string; arch: string; layout: RuntimeLayout;
  env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch }): Promise<string>;
export function executeProcess(executable: string, args: string[], options?: Parameters<RuntimeExecutor>[2]): Promise<RuntimeCommandResult>;
export function versionMatches(actual: string, requirement?: string): boolean;
export function runtimeLanguageForCommand(command: string): string | undefined;
export function resolveDependencyLockFile(lockFiles: Record<string, string>, platform?: string, arch?: string): string;
export function packagePath(root: string, entry: string): string;
export function withRuntimeLock<T>(target: string, action: (stage: string) => Promise<T>): Promise<T>;
export class RuntimeInstallationRequiredError extends Error { code: string; directory: string; stage: string; constructor(directory: string); }
export class DependencyInstallationRequiredError extends Error { code: string; language: string; networkRequired: boolean; stage: string; constructor(language: string, networkRequired?: boolean); }
export function resolveLanguageRuntime(options: Omit<RuntimeEnvironmentDeclaration, "dependencies"> & { layout: RuntimeLayout; env?: NodeJS.ProcessEnv; run?: RuntimeExecutor; download?: typeof fetch; allowInstall?: boolean; policy?: import("./download-sources.mjs").SourcePolicy | null; onProgress?: (progress: ArchiveProgress) => void }): Promise<{ executable: string; version: string; source: string; env?: Record<string, string>; tools?: Record<string, string> }>;
export function prepareExtensionEnvironment(options: { offline?: boolean; policy?: import("./download-sources.mjs").SourcePolicy | null; onProgress?: (progress: PreparationProgress) => void;
  environment?: RuntimeEnvironmentDeclaration; command: string; args?: string[]; packageRoot: string; dataRoot?: string; dependencyRoot?: string; packageHash?: string; dependencyInputsHash?: string; nodePackageMode?: "command" | "module"; runtimeStorage?: "shared" | "extension"; layout: RuntimeLayout; env?: Record<string, string>; run?: RuntimeExecutor; download?: typeof fetch; runtimeDownloadProxy?: RuntimeProxyEnvironment; allowInstall?: boolean; allowDependencyInstall?: boolean; allowDependencyMutation?: boolean | "node" | "python"; reuseOnly?: { node?: { executable: string; lockFile: string }; assertExecutable(path: string): void } }): Promise<{ executable: string; args: string[]; cwd: string; packageRoot?: string; dependencyModulesRoot?: string; packageFingerprint?: string; env: Record<string, string> }>;
export function nodeDependencyLockHash(lock: Uint8Array, nodeInputs: string, runtime: { executable: string; version: string }, platform?: string, arch?: string): string;
export function pythonDependencyLockHash(lock: Uint8Array, runtime: { executable: string; version: string }, platform?: string, arch?: string): string;

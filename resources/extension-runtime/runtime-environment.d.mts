export type RuntimeLayout = { root: string; home: string; agent: string; runtime: string; runtimeHome: string; cache: string; state: string; logs: string; extensionDependencies?: string };
export type RuntimeInstallation = { language: string; version: string; platform: string; arch: string; directory: string; executable: string; manifest: Record<string, unknown> };
export function resolveRuntimeLayout(installationRoot: string, env?: NodeJS.ProcessEnv): RuntimeLayout;
export function compareRuntimeVersions(left: string, right: string): number;
export function versionMatches(actual: string, requirement?: string): boolean;
export function listRuntimeInstallations(runtime: string, name: string, platform?: string, arch?: string): RuntimeInstallation[];
export function resolveRuntimeCandidates(runtime: string, name: string, platform?: string, arch?: string, requirement?: string): RuntimeInstallation[];
export function resolveRuntimeInstallation(runtime: string, name: string, platform?: string, arch?: string, requirement?: string): RuntimeInstallation | undefined;
export function resolveVersionedRuntimeDirectory(runtime: string, name: string, platform?: string, arch?: string): string | undefined;
export function resolveSystemChromium(): string | undefined;
export function runtimeEnvironment(layout: RuntimeLayout, env?: NodeJS.ProcessEnv,
  options?: { platform?: NodeJS.Platform; arch?: string; executable?: string }): NodeJS.ProcessEnv;
export function ensureRuntimeLayout(layout: RuntimeLayout, options?: { commands?: boolean }): void;
export function prependPathEntries(existingPath: string, entries: string[], platform?: NodeJS.Platform): string;

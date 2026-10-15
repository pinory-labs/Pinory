export type RuntimeLayout = { root: string; home: string; agent: string; runtime: string; runtimeHome: string; cache: string; state: string; logs: string; reports: string };
export function resolveRuntimeLayout(installationRoot: string, env?: NodeJS.ProcessEnv): RuntimeLayout;
export function runtimeEnvironment(layout: RuntimeLayout, env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function ensureRuntimeLayout(layout: RuntimeLayout): void;
export function prependPathEntries(existingPath: string, entries: string[]): string;

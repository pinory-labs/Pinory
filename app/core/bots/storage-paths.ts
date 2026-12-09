// Shared with the standalone Supervisor script. Keep this contract free of host dependencies.
export const botRetainedFilesTarget = "/pinory/bot-files";
export const botWorkspaceStagingTarget = "/pinory/bot-staging";
export const botWorkRoot = "/workspace/work";
export const botRuntimeDataRoot = "/workspace/runtime-data";
export const botOutputRoot = "/workspace/output";
export const botBaselineRoot = "/workspace/.baseline";
export const botWorkMountBytes = 128 * 1024 * 1024;
export const botOutputMountBytes = 96 * 1024 * 1024;
export const botRetainedTrees = {
  work: { target: botWorkRoot, baseline: botBaselineRoot, bytes: botWorkMountBytes, overlayEnv: "PINORY_BOT_WORK_OVERLAY" },
  runtime: { target: botRuntimeDataRoot, baseline: `${botBaselineRoot}/runtime`, bytes: botWorkMountBytes, overlayEnv: "PINORY_BOT_RUNTIME_OVERLAY" },
} as const;
export const botRetainedTreeNames = ["work", "runtime"] as const satisfies readonly (keyof typeof botRetainedTrees)[];
export const botDiskKey = /^[a-f0-9]{2}\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function validBotRetainedKeys(value: unknown, trees: readonly string[], key: RegExp): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.every(([tree, path]) => trees.includes(tree) && typeof path === "string" && key.test(path)) &&
    new Set(entries.map(([, path]) => path)).size === entries.length;
}

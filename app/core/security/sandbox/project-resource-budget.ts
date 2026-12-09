import { RunnerUnavailableError } from "./types.ts";

/** Resource ceilings belong to a project container, never to an extension. */
export type ProjectResourceBudget = {
  /** Number of host CPUs available to the project; omitted means unlimited. */
  cpuCores?: number;
  /** Bytes of memory available to the project; omitted means unlimited. */
  memoryBytes?: number;
};

export type ProjectResourceBudgetProvider =
  (project: string) => ProjectResourceBudget | undefined | Promise<ProjectResourceBudget | undefined>;

export const unlimitedProjectResourceBudget: ProjectResourceBudget = Object.freeze({});

// Docker treats zero in `update` as "leave unchanged", so an existing limit
// needs an effectively unreachable cgroup ceiling to be cleared in place.
export const EFFECTIVELY_UNLIMITED_MEMORY_BYTES = "4611686018427355136";
export const EFFECTIVELY_UNLIMITED_MEMORY_SWAP_BYTES = "9223372036854710272";

/** Validate host-issued values at the trust boundary. Workers cannot provide this object. */
export function normalizeProjectResourceBudget(value: ProjectResourceBudget | undefined): ProjectResourceBudget {
  if (value === undefined) return unlimitedProjectResourceBudget;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new RunnerUnavailableError("container", "项目资源配额无效");
  const budget: ProjectResourceBudget = {};
  if (value.cpuCores !== undefined) {
    if (!Number.isFinite(value.cpuCores) || value.cpuCores <= 0) throw new RunnerUnavailableError("container", "CPU 配额必须是正数");
    budget.cpuCores = value.cpuCores;
  }
  if (value.memoryBytes !== undefined) {
    if (!Number.isSafeInteger(value.memoryBytes) || value.memoryBytes <= 0
      || value.memoryBytes > Math.floor(Number.MAX_SAFE_INTEGER / 2))
      throw new RunnerUnavailableError("container", "内存配额必须是有效的正整数");
    budget.memoryBytes = value.memoryBytes;
  }
  return Object.freeze(budget);
}

export function projectResourceBudgetKey(budget: ProjectResourceBudget): string {
  return JSON.stringify([budget.cpuCores ?? null, budget.memoryBytes ?? null]);
}

/** Omitted limits use the engine default at creation time. */
export function projectResourceBudgetCreateArgs(budget: ProjectResourceBudget): string[] {
  return [
    ...(budget.cpuCores === undefined ? [] : ["--cpus", String(budget.cpuCores)]),
    ...(budget.memoryBytes === undefined ? [] : ["--memory", String(budget.memoryBytes), "--memory-swap", String(budget.memoryBytes * 2)]),
  ];
}

/** Docker create/update flags. These flags are deliberately kept outside the boundary specification hash. */
export function projectResourceBudgetArgs(budget: ProjectResourceBudget, engineCpuCount: number): string[] {
  return ["--cpus", String(budget.cpuCores ?? engineCpuCount),
    "--memory", budget.memoryBytes === undefined ? EFFECTIVELY_UNLIMITED_MEMORY_BYTES : String(budget.memoryBytes),
    "--memory-swap", budget.memoryBytes === undefined ? EFFECTIVELY_UNLIMITED_MEMORY_SWAP_BYTES : String(budget.memoryBytes * 2)];
}

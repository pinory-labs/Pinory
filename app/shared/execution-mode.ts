/** Host-owned project authority; project files cannot change this setting. */
export type ExecutionMode = "project-isolated" | "host-unrestricted";

export const defaultExecutionMode: ExecutionMode = "project-isolated";

export function projectCreationExecutionMode(existingProjectCount: number, isolationReady: boolean): ExecutionMode {
  return existingProjectCount > 0 && isolationReady ? "project-isolated" : "host-unrestricted";
}

export const isolatedProjectMount = "/workspace";

export const executionModes = [
  { id: "project-isolated", label: "项目隔离", description: "在隔离环境中运行，访问项目和已授权的共享目录。" },
  { id: "host-unrestricted", label: "本机完整访问", description: "在本机运行，访问当前系统账号可访问的文件；仍遵循审批和确认。" }
] as const;

export function isExecutionMode(value: unknown): value is ExecutionMode {
  return value === "project-isolated" || value === "host-unrestricted";
}

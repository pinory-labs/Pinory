import type { ExecutionMode } from "../../shared/execution-mode.ts";
import type { Project } from "./types.ts";

/** Project-picker labels are presentation only; callers retain the real path. */
export function projectLocationLabel(project: Project, viewerMode: ExecutionMode): string {
  return viewerMode === "project-isolated" ? "项目根目录" : project.path;
}

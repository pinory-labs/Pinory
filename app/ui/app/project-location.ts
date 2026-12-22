import type { ExecutionMode } from "../../shared/execution-mode.ts";
import type { Project } from "./types.ts";
import { currentInterfaceText } from "./interface-messages.ts";

/** Project-picker labels are presentation only; callers retain the real path. */
export function projectLocationLabel(project: Project, viewerMode: ExecutionMode): string {
  return viewerMode === "project-isolated" ? currentInterfaceText()("projectRoot") : project.path;
}

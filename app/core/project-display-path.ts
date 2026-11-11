import { basename } from "node:path";
import { projectRelativePath } from "../../resources/extension-runtime/project-paths.mjs";
import { agentDir, docsDir, resourcesDir } from "./paths.ts";

/** A project file's UI label; never use this value to open or execute the file. */
export function projectRelativeDisplayPath(value: string, projectDir: string): string | undefined {
  return projectRelativePath(projectDir, value);
}

/** Human-facing locations; OS mounts and package aliases remain execution-only. */
export function scopedDisplayPath(value: string, projectDir: string | undefined, isolated: boolean): string {
  const project = projectDir && projectRelativeDisplayPath(value, projectDir);
  if (project) return project;
  if (!isolated) return value;
  for (const [root, label] of [[agentDir, "全局"], [resourcesDir, "系统内置"], [docsDir, "Pinory 文档"]] as const) {
    const path = projectRelativeDisplayPath(value, root);
    if (path) return path === "." ? label : label + "/" + path;
  }
  return "已授权资源/" + basename(value);
}

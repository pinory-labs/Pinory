import { scopedDisplayPath } from "./project-display-path.ts";

/** App and plugin settings share one project-relative or execution-package view. */
export function extensionPackageDisplayPath(packagePath: string, isolated: boolean, projectDir?: string): string {
  return scopedDisplayPath(packagePath, projectDir, isolated);
}

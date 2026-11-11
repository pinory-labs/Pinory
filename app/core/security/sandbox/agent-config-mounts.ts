import { existsSync, lstatSync } from "node:fs";
import { resolve } from "node:path";
import { agentDir, resourceAppsDir, resourceExtensionsDir, resourcesDir } from "../../paths.ts";
import { ExecutionPathMapper } from "../../../../resources/extension-runtime/execution-paths.mjs";
import { sandboxLayout } from "./registry.ts";
import type { ExecutionConstraints } from "../types.ts";
import type { RunnerBackend, SandboxMount } from "./types.ts";
import { pathInside } from "../resources.ts";
import { promptFileNames } from "../../../shared/prompt-settings.ts";

/** File scope governs global configuration; installed system resources are always read-only. */
export function planAgentConfigMounts(backend: RunnerBackend, constraints: ExecutionConstraints, projectDir?: string, projectTarget = "/workspace") {
  const readOnlyMounts: SandboxMount[] = [], writableMounts: SandboxMount[] = [];
  if (!constraints.globalAccess || constraints.globalAccess === "deny")
    return { readOnlyMounts, writableMounts };
  const mapped = sandboxLayout(backend).filesystem === "mapped";
  const projectPaths = mapped && projectDir ? ExecutionPathMapper.forProject(projectDir, "mapped", projectTarget) : undefined;
  const publicEntries = [...new Set([...Object.values(promptFileNames).flat(), "apps", "extensions", "skills", "prompts", "themes"])];
  const inputs: Array<readonly [string, string, boolean]> = [
    ...publicEntries.map(name => [resolve(agentDir, name), `/pinory/global-agent/${name}`, constraints.globalAccess === "write" && !["apps", "extensions"].includes(name)] as const),
    [resourcesDir, "/pinory/system", false]
  ];
  for (const [source, target, writable] of inputs) {
    if (!existsSync(source)) continue;
    if (lstatSync(source).isSymbolicLink()) throw new Error(`全局公共资源不能通过链接扩大执行视图：${source}`);
    (writable ? writableMounts : readOnlyMounts).push({ source, target: mapped ? target : source });
    if (mapped && projectDir && pathInside(resolve(projectDir), source)) {
      const path = projectPaths?.mapPath(resolve(source), "host", "execution");
      if (path && path !== projectTarget) readOnlyMounts.push({ source, target: path });
    }
  }
  for (const [source, target] of [
    [resolve(agentDir, "apps"), "/pinory/global-agent/apps"],
    [resolve(agentDir, "extensions"), "/pinory/global-agent/extensions"],
    [resourceAppsDir, "/pinory/system/apps"],
    [resourceExtensionsDir, "/pinory/system/extensions"]
  ]) {
    if (!existsSync(source)) continue;
    const stat = lstatSync(source);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`安装代码目录不能是链接或普通文件，隔离执行已阻止：${source}`);
    readOnlyMounts.push({ source, target: mapped ? target : source });
    if (constraints.globalAccess === "write" && projectDir && pathInside(resolve(projectDir), source)) {
      const path = projectPaths?.mapPath(resolve(source), "host", "execution");
      if (path && path !== projectTarget) readOnlyMounts.push({ source, target: path });
    }
  }
  return { readOnlyMounts, writableMounts };
}

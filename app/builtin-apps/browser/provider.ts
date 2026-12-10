import { createHash } from "node:crypto";
import { controlPlane } from "../../core/control-plane/index.ts";
import { findExtensionBinding, indexedExtensionResources } from "../../core/extension-index.ts";
import { agentDir } from "../../core/paths.ts";
import { pathKey } from "../../core/path-utils.ts";
import { resolveExtensionRuntimeEntry } from "../../core/extension-assets.ts";

export const builtinBrowserView = "pinory-browser:browser";
function selection(projectDir: string) {
  return controlPlane().database.sql.prepare(`SELECT package_id,binding,package_path FROM project_browser_providers b
    JOIN projects p ON p.id=b.project_id WHERE p.path_key=?`).get(pathKey(projectDir));
}
function candidate(projectDir: string, id: string) {
  const installed = findExtensionBinding({ cwd: projectDir, agentDir, kind: "app", id });
  const app = installed?.resource;
  const declaration = app?.kind === "app" && app.manifest.browserProvider;
  if (!installed || !app || !declaration || app.error || id === "pinory-browser") return;
  return { id, label: app.manifest.name, view: `${id}:${declaration.view}`, packagePath: app.path,
    entry: declaration.entry && resolveExtensionRuntimeEntry(app.path, declaration.entry).entryPath,
    binding: createHash("sha256").update(JSON.stringify([pathKey(app.path), installed.revision])).digest("hex") };
}
export function selectedBrowserProvider(projectDir: string) {
  const row = selection(projectDir);
  if (!row) return;
  const provider = candidate(projectDir, String(row.package_id));
  if (!provider || provider.binding !== row.binding) throw new Error("Selected browser App is unavailable or changed. Select it again or restore the built-in browser.");
  return provider;
}
export function browserProviderSettings(projectDir: string) {
  const row = selection(projectDir);
  const candidates = [...indexedExtensionResources(projectDir, agentDir, "app").values()]
    .filter(app => app.enabled && !app.error && app.manifest.browserProvider)
    .flatMap(app => { const p = candidate(projectDir, app.manifest.id); return p ? [{ id: p.id, label: p.label, binding: p.binding, backend: Boolean(p.entry) }] : []; });
  return { selected: row ? { id: String(row.package_id), binding: String(row.binding) } : null, candidates };
}
export type BrowserProviderChoice = { id: string; binding: string } | null;
export async function changeBrowserProvider(projectDir: string, choice: BrowserProviderChoice) {
  const { beginProjectTransition, isProjectTaskActive } = await import("../../core/project-execution-gate.ts");
  const { hasPendingBrowserCalls, stopBrowserServices } = await import("./service.ts");
  if (isProjectTaskActive(projectDir) || hasPendingBrowserCalls(projectDir)) throw new BrowserProviderConflict("项目有任务正在执行，结束后再切换浏览器 App。");
  const transition = beginProjectTransition(projectDir);
  try {
    await transition.ready;
    const previous = selection(projectDir);
    if (!previous && !choice || choice && choice.id === previous?.package_id && choice.binding === previous.binding
      && candidate(projectDir, choice.id)?.binding === choice.binding) return;
    const current = choice && candidate(projectDir, choice.id);
    if (choice && current?.binding !== choice.binding) throw new BrowserProviderConflict("浏览器 App 不可用或已变更，请重新选择。");
    const { invalidateBrowserViewers } = await import("./panel.ts");
    const { invalidateAppConnections } = await import("../../core/apps/service.ts");
    invalidateBrowserViewers(projectDir);
    invalidateAppConnections(String(previous?.package_id ?? "pinory-browser"), projectDir);
    await stopBrowserServices(projectDir);
    if (previous) {
      const { disposeExtensionModules } = await import("../../core/extension-module-host.ts");
      await disposeExtensionModules(String(previous.package_path), projectDir);
    }
    saveBrowserProvider(projectDir, choice);
  } finally { transition.release(); }
}
export class BrowserProviderConflict extends Error {}
function saveBrowserProvider(projectDir: string, choice: BrowserProviderChoice) {
  const { database, projects } = controlPlane(), project = projects.findByPath(projectDir);
  if (!project) throw new Error("Project not registered");
  if (choice === null) database.sql.prepare("DELETE FROM project_browser_providers WHERE project_id=?").run(project.id);
  else {
    const current = candidate(projectDir, choice.id);
    if (!current || current.binding !== choice.binding) throw new BrowserProviderConflict("浏览器 App 不可用或已变更，请重新选择。");
    database.sql.prepare("INSERT INTO project_browser_providers VALUES (?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET package_id=excluded.package_id,binding=excluded.binding,package_path=excluded.package_path")
      .run(project.id, current.id, current.binding, current.packagePath);
  }
  database.audit("browser.provider.select", project.id, choice?.id ?? "built-in");
}

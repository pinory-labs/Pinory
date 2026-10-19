import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { hostStateDir } from "../paths.ts";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { resolveApp } from "./registry.ts";
import { resolveExtensionPanelAsset } from "../extension-assets.ts";
import type { AppLaunch } from "../../../resources/extension-runtime/platform-contract.ts";
const file = join(hostStateDir, "app-launches.json");
const load = () => (readJsonFile(file) as Record<string, AppLaunch> | undefined) ?? {};
export function createAppLaunch(projectId: string, projectDir: string, key: string): AppLaunch {
  const { definition } = resolveApp(projectDir, key);
  const id = createHash("sha256").update(JSON.stringify([projectId, definition.packageId, definition.id])).digest("hex").slice(0, 32);
  const launch = { id, projectId, packageId: definition.packageId, viewId: definition.id, name: definition.label, url: `/launch/${id}/` };
  const launches = load(); launches[id] = launch; writeJsonAtomic(file, launches); return launch;
}
export function readAppLaunch(id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("应用入口无效");
  const launch = load()[id]; if (!launch) throw new Error("找不到这个应用入口"); return launch;
}
export function resolveAppLaunch(id: string, findProject: (id: string) => {id: string; path: string} | undefined) {
  const launch = readAppLaunch(id), project = findProject(launch.projectId);
  if (!project) throw new Error("这个入口所属的项目已不存在");
  const current = resolveApp(project.path, `${launch.packageId}:${launch.viewId}`);
  return { launch: { ...launch, name: current.definition.label }, project, ...current };
}
export function appLaunchIcon(id: string, findProject: (id: string) => {id: string; path: string} | undefined) {
  const current = resolveAppLaunch(id, findProject);
  if (!current.definition.iconAsset) return undefined;
  const asset = resolveExtensionPanelAsset(current.resource.path, current.definition.entry, current.definition.iconAsset);
  return { data: readFileSync(asset.filePath), contentType: asset.contentType };
}

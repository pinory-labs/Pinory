import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { hostStateDir } from "../paths.ts";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { resolveApp } from "./registry.ts";
import { resolveExtensionPanelAsset } from "../extension-assets.ts";
import type { AppLaunch } from "../../../resources/extension-runtime/platform-contract.ts";
import { reserveAppAgentSession } from "../extension-agent-sessions.ts";
import { appLaunchUrl, readAppLaunchOptions } from "../../shared/app-launch.ts";
const file = join(hostStateDir, "app-launches.json");
const load = () => (readJsonFile(file) as Record<string, AppLaunch> | undefined) ?? {};
export function createAppLaunch(projectId: string, projectDir: string, key: string, target?: { sessionId: string; sessionPending: boolean }): AppLaunch {
  const { definition } = resolveApp(projectDir, key);
  const binding = target ? undefined : reserveAppAgentSession({ projectDir, extensionKind: "app", extensionId: definition.packageId }, "default");
  const sessionId = target?.sessionId ?? binding!.sessionId;
  if (!/^[\w-]{1,128}$/.test(sessionId)) throw new Error("应用会话无效");
  const id = createHash("sha256").update(JSON.stringify([projectId, definition.packageId, definition.id, sessionId])).digest("hex").slice(0, 32);
  const launch = { id, projectId, packageId: definition.packageId, viewId: definition.id, name: definition.label, url: `/launch/${id}/`, sessionId, sessionPending: target?.sessionPending ?? !binding!.initialized };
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

/** Used by production HTML and Vite, including the page shown before login. */
export function decorateAppLaunchHtml(html: string, url: URL): string {
  const id = url.pathname.match(/^\/launch\/([a-f0-9]{32})\/$/)?.[1];
  if (!id) return html;
  const launch = readAppLaunch(id);
  const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
  const start = new URL(appLaunchUrl(launch.url, readAppLaunchOptions(url)), url.origin);
  const manifest = `${launch.url}manifest.webmanifest${start.search}`;
  return html.replace(/href="\/manifest.json"/g, () => `href="${escape(manifest)}"`)
    .replace(/<title>.*?<\/title>/s, () => `<title>${escape(launch.name)}</title>`)
    .replace(/(<meta[^>]+name="apple-mobile-web-app-title"[^>]+content=")[^"]+/, (_, prefix) => `${prefix}${escape(launch.name)}`)
    .replace(/(<link[^>]+rel="apple-touch-icon"[^>]+href=")[^"]+/, (_, prefix) => `${prefix}${launch.url}icon.png`)
    .replace(/(<link[^>]+rel="icon"[^>]*?)type="[^"]+"([^>]*?)href="[^"]+"/, (_, prefix, middle) => `${prefix}type="image/png"${middle}href="${launch.url}icon.png"`);
}

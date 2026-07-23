import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { discoverPluginResources, type PluginResource } from "./plugin-discovery.ts";
import { readPluginManifest } from "./plugin-manifest.ts";
import type { UiPluginManifest, UiPluginPanel } from "./types.ts";

export type ResolvedPluginUiPanel = {
  resource: PluginResource;
  manifest: UiPluginManifest;
  panel: UiPluginPanel;
  rootPath: string;
  entryPath: string;
};

const mediaTypes = new Map<string, string>([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".avif", "image/avif"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".pdf", "application/pdf"]
]);

const assetTypes = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"]
]);

export function findEnabledPluginUiPanel(options: {
  projectDir: string;
  agentDir: string;
  pluginId: string;
  panelId: string;
}): ResolvedPluginUiPanel | undefined {
  const matches = discoverPluginResources({ cwd: options.projectDir, agentDir: options.agentDir })
    .flatMap((resource): ResolvedPluginUiPanel[] => {
      const manifest = readPluginManifest(resource.path);
      if (manifest.id !== options.pluginId) return [];
      const panel = manifest.uiPanels.find((item) => item.placement === "right" && item.id === options.panelId);
      if (!panel) return [];
      const resolved = resolvePluginUiPanelEntry(resource.path, panel.entry);
      return [{ resource, manifest, panel, ...resolved }];
    });

  if (matches.length > 1) {
    throw new Error(`Plugin UI panel is ambiguous: ${options.pluginId}/${options.panelId}`);
  }
  return matches[0];
}

export function resolvePluginUiPanelEntry(extensionPath: string, entry: string): { rootPath: string; entryPath: string } {
  const rootPath = pluginRootPath(extensionPath);
  const entryPath = resolveExistingFileInside(rootPath, entry);
  const extension = extname(entryPath).toLowerCase();
  if (extension !== ".html" && extension !== ".htm") {
    throw new Error("Plugin UI panel entry must be an HTML file");
  }
  return { rootPath: realpathSync(rootPath), entryPath };
}

export function resolvePluginRuntimeEntry(extensionPath: string, entry: string): { rootPath: string; entryPath: string } {
  const rootPath = pluginRootPath(extensionPath);
  return { rootPath: realpathSync(rootPath), entryPath: resolveExistingFileInside(rootPath, entry) };
}

export function resolvePluginUiPanelAsset(extensionPath: string, panelEntry: string, assetPath: string): { filePath: string; contentType: string } {
  const rootPath = pluginRootPath(extensionPath);
  const entryPath = resolveExistingFileInside(rootPath, panelEntry);
  const filePath = resolveExistingFileInside(rootPath, join(relative(rootPath, dirname(entryPath)), assetPath));
  const contentType = assetTypes.get(extname(filePath).toLowerCase());
  if (!contentType) throw new Error("Unsupported plugin UI panel asset type");
  return { filePath, contentType };
}

export function resolvePluginUiPanelMedia(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  sessionId: string;
  mediaPath: string;
}): { filePath: string; contentType: string } {
  const mediaRoot = resolvePluginUiPanelMediaRoot(options);
  const filePath = resolveExistingFileInside(mediaRoot, options.mediaPath);
  return resolvePluginUiPanelMediaFile(mediaRoot, filePath);
}

export function resolvePluginUiPanelHostedMedia(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  sessionId: string;
  filePath: string;
}): { filePath: string; contentType: string } {
  const mediaRoot = resolvePluginUiPanelMediaRoot(options);
  if (!isAbsolute(options.filePath) || !existsSync(options.filePath)) {
    throw new Error("Plugin UI panel media not found");
  }
  return resolvePluginUiPanelMediaFile(mediaRoot, realpathSync(options.filePath));
}

function resolvePluginUiPanelMediaRoot(options: {
  projectDir: string;
  pluginId: string;
  panelId: string;
  sessionId: string;
}): string {
  assertPathSegment(options.pluginId, "pluginId");
  assertPathSegment(options.panelId, "panelId");
  assertPathSegment(options.sessionId, "sessionId");

  const projectRoot = realpathSync(options.projectDir);
  const mediaRootPath = join(
    projectRoot,
    ".pi",
    "data",
    options.pluginId,
    "ui-panels",
    options.panelId,
    options.sessionId
  );
  if (!existsSync(mediaRootPath)) throw new Error("Plugin UI panel media not found");
  const mediaRoot = realpathSync(mediaRootPath);
  if (!isInside(projectRoot, mediaRoot)) throw new Error("Invalid plugin UI panel media root");
  return mediaRoot;
}

function resolvePluginUiPanelMediaFile(mediaRoot: string, filePath: string): { filePath: string; contentType: string } {
  if (!isInside(mediaRoot, filePath) || !statSync(filePath).isFile()) {
    throw new Error("Invalid plugin UI panel media path");
  }
  const contentType = pluginUiPanelMediaType(filePath);
  if (!contentType) throw new Error("Unsupported plugin UI panel media type");
  return { filePath, contentType };
}

export function pluginUiPanelMediaType(filePath: string): string | undefined {
  return mediaTypes.get(extname(filePath).toLowerCase());
}

function resolveExistingFileInside(rootPath: string, relativePath: string): string {
  if (!relativePath.trim() || relativePath.includes("\0") || isAbsolute(relativePath)) {
    throw new Error("Invalid plugin UI panel path");
  }
  const root = realpathSync(rootPath);
  const candidate = resolve(root, relativePath);
  if (!isInside(root, candidate) || !existsSync(candidate)) throw new Error("Invalid plugin UI panel path");
  const resolvedPath = realpathSync(candidate);
  if (!isInside(root, resolvedPath) || !statSync(resolvedPath).isFile()) {
    throw new Error("Invalid plugin UI panel path");
  }
  return resolvedPath;
}

function pluginRootPath(extensionPath: string): string {
  if (!existsSync(extensionPath)) return extensionPath;
  return statSync(extensionPath).isDirectory() ? extensionPath : dirname(extensionPath);
}

function isInside(rootPath: string, targetPath: string): boolean {
  const childPath = relative(rootPath, targetPath);
  return childPath !== "" && !childPath.startsWith("..") && !isAbsolute(childPath);
}

function assertPathSegment(value: string, label: string): void {
  if (!value || value === "." || value === ".." || !/^[a-zA-Z0-9._-]+$/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
}

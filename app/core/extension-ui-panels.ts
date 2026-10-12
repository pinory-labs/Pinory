import { resolveExtensionPanelEntry } from "./extension-assets.ts";
import { existsSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { discoverExtensionResources, type ExtensionResource } from "./extension-discovery.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import type { UiExtensionManifest, UiPluginPanel } from "./types.ts";

export type ResolvedExtensionUiPanel = {
  resource: ExtensionResource;
  manifest: UiExtensionManifest;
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


export function findEnabledExtensionUiPanel(options: {
  projectDir: string;
  agentDir: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  panelId: string;
}): ResolvedExtensionUiPanel | undefined {
  const resource = discoverExtensionResources({ cwd: options.projectDir, agentDir: options.agentDir })
    .find(item => item.kind === options.extensionKind && item.manifest.id === options.extensionId);
  if (!resource || resource.error) return undefined;
  const panel = resource.manifest.uiPanels.find(item => item.placement === "right" && item.id === options.panelId);
  if (!panel) return undefined;
  return { resource, manifest: resource.manifest, panel, ...resolveExtensionPanelEntry(resource.path, panel.entry) };
}




export function resolveExtensionUiPanelMedia(options: {
  projectDir: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  panelId: string;
  sessionId: string;
  mediaPath: string;
}): { filePath: string; contentType: string } {
  const mediaRoot = resolveExtensionUiPanelMediaRoot(options);
  const filePath = resolveExistingFileInside(mediaRoot, options.mediaPath);
  return resolveExtensionUiPanelMediaFile(mediaRoot, filePath);
}

function resolveExtensionUiPanelMediaRoot(options: {
  projectDir: string;
  extensionId: string;
  extensionKind: ExtensionKind;
  panelId: string;
  sessionId: string;
}): string {
  assertPathSegment(options.extensionId, "extensionId");
  assertPathSegment(options.panelId, "panelId");
  assertPathSegment(options.sessionId, "sessionId");

  const projectRoot = realpathSync(options.projectDir);
  const extensionRoot = extensionDataPath(projectRoot, options.extensionId, options.extensionKind);
  const mediaRootPath = join(
    extensionRoot,
    "ui-panels",
    options.panelId,
    options.sessionId
  );
  if (!existsSync(mediaRootPath)) throw new Error("Extension UI panel media not found");
  const mediaRoot = realpathSync(mediaRootPath);
  if (!isInside(extensionRoot, mediaRoot)) {
    throw new Error("Invalid extension UI panel media root");
  }
  return mediaRoot;
}

function resolveExtensionUiPanelMediaFile(mediaRoot: string, filePath: string): { filePath: string; contentType: string } {
  if (!isInside(mediaRoot, filePath) || !statSync(filePath).isFile()) {
    throw new Error("Invalid extension UI panel media path");
  }
  const contentType = extensionUiPanelMediaType(filePath);
  if (!contentType) throw new Error("Unsupported extension UI panel media type");
  return { filePath, contentType };
}

export function extensionUiPanelMediaType(filePath: string): string | undefined {
  return mediaTypes.get(extname(filePath).toLowerCase());
}

function resolveExistingFileInside(rootPath: string, relativePath: string): string {
  if (!relativePath.trim() || relativePath.includes("\0") || isAbsolute(relativePath)) {
    throw new Error("Invalid extension UI panel path");
  }
  const root = realpathSync(rootPath);
  const candidate = resolve(root, relativePath);
  if (!isInside(root, candidate) || !existsSync(candidate)) throw new Error("Invalid extension UI panel path");
  const resolvedPath = realpathSync(candidate);
  if (!isInside(root, resolvedPath) || !statSync(resolvedPath).isFile()) {
    throw new Error("Invalid extension UI panel path");
  }
  return resolvedPath;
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

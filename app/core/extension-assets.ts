import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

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

export function resolveExtensionPanelEntry(extensionPath: string, entry: string): { rootPath: string; entryPath: string } {
  const rootPath = extensionRootPath(extensionPath);
  const entryPath = resolveExistingFileInside(rootPath, entry);
  const extension = extname(entryPath).toLowerCase();
  if (extension !== ".html" && extension !== ".htm") {
    throw new Error("Extension UI panel entry must be an HTML file");
  }
  return { rootPath: realpathSync(rootPath), entryPath };
}

export function resolveExtensionRuntimeEntry(extensionPath: string, entry: string): { rootPath: string; entryPath: string } {
  const rootPath = extensionRootPath(extensionPath);
  return { rootPath: realpathSync(rootPath), entryPath: resolveExistingFileInside(rootPath, entry) };
}

export function resolveExtensionPanelAsset(extensionPath: string, panelEntry: string, assetPath: string): { filePath: string; contentType: string } {
  const rootPath = extensionRootPath(extensionPath);
  const entryPath = resolveExistingFileInside(rootPath, panelEntry);
  const filePath = resolveExistingFileInside(rootPath, join(relative(rootPath, dirname(entryPath)), assetPath));
  const contentType = extensionAssetContentType(filePath);
  if (!contentType) throw new Error("Unsupported extension UI panel asset type");
  return { filePath, contentType };
}

export function extensionAssetContentType(filePath: string): string | undefined {
  return assetTypes.get(extname(filePath).toLowerCase());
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

function extensionRootPath(extensionPath: string): string {
  if (!existsSync(extensionPath)) return extensionPath;
  return statSync(extensionPath).isDirectory() ? extensionPath : dirname(extensionPath);
}

function isInside(rootPath: string, targetPath: string): boolean {
  const childPath = relative(rootPath, targetPath);
  return childPath !== "" && !childPath.startsWith("..") && !isAbsolute(childPath);
}


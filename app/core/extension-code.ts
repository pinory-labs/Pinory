import { existsSync, lstatSync } from "node:fs";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { extensionInstallations } from "./extension-installations.ts";
import { agentDir, resourceAppsDir, resourceExtensionsDir } from "./paths.ts";
import { canonicalPath, nativeCanonicalPath, pathInside, type CanonicalPathReader } from "./security/resources.ts";
import { pathKey } from "./path-utils.ts";

const packageIdentity = Symbol("verified-extension-package");
const packageRead = Symbol("installed-package-read");
type ReadGrant = { project: string; target: string; path: string; source: string };
type ReadRequest = {
  capability?: string; source?: string; projectDir?: string; principal?: { projectPath?: string };
  resource?: string | { kind: string; path?: string }; constraints?: { readOnly?: boolean };
};

/** Only the host's installation authorizer issues this identity, never worker RPC. */
export function markExtensionPackage<T extends object>(request: T, path: string): T {
  return { ...request, [packageIdentity]: path };
}
export function verifiedExtensionPackage(request: object): string | undefined {
  return (request as Record<symbol, string>)[packageIdentity];
}

const codeExtensions = new Set([".md", ".mdx", ".txt", ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx",
  ".vue", ".svelte", ".html", ".css", ".scss", ".py", ".sh", ".ps1", ".go", ".rs", ".c", ".h", ".cpp", ".hpp", ".java", ".kt", ".swift", ".rb", ".php", ".lua",
  ".svg", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico"]);

/** The same distributable-file boundary is used for inspection and editable exports. */
export function isPackageCodePath(path: string): boolean {
  const parts = path.replaceAll("\\", "/").split("/");
  if (parts.some((part, index) => !part || part.startsWith(".") || /^(?:auth|credentials|secrets)(?:\.|$)/i.test(part)
    || index < parts.length - 1 && /^(?:data|userdata|node_modules)$/i.test(part))) return false;
  const name = parts.at(-1)!.toLowerCase();
  return codeExtensions.has(extname(name)) || parts.length === 1 && ["app.json", "plugin.json", "package.json", "package-lock.json", "pnpm-lock.yaml",
    "yarn.lock", "go.mod", "go.sum", "cargo.toml", "cargo.lock", "requirements.txt", "pyproject.toml", "uv.lock", "license", "notice"].includes(name);
}

/** Installed App/plugin code changes go through the resource transaction API. */
export function installedExtensionPackagePath(projectDir: string, path: string, readPath?: CanonicalPathReader): string | undefined {
  const target = resolve(path);
  const roots = [resourceAppsDir, resourceExtensionsDir, resolve(agentDir, "apps"), resolve(agentDir, "extensions"),
    resolve(projectDir, ".pi", "apps"), resolve(projectDir, ".pi", "extensions")];
  for (const root of roots) {
    const resolvedRoot = resolve(root);
    const rest = relative(resolvedRoot, target);
    const lexicalMatch = rest === "" || !isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`);
    if (lexicalMatch || pathInside(resolvedRoot, target, undefined, readPath)) return resolvedRoot;
  }
}

/** Read source/docs/assets of actual installed packages, never their data or secrets. */
export function markInstalledPackageRead<T extends ReadRequest>(request: T, readPath?: CanonicalPathReader): T {
  request = { ...request };
  delete (request as unknown as Record<symbol, unknown>)[packageRead];
  if (request.capability !== "file-read" || !request.projectDir || typeof request.resource !== "string" || !request.source) return request;
  const target = resolve(request.projectDir, request.resource);
  if (pathInside(request.projectDir, target, undefined, readPath)) return request;
  const candidates = [resourceAppsDir, resourceExtensionsDir, resolve(agentDir, "apps"), resolve(agentDir, "extensions"),
    resolve(request.projectDir, ".pi/apps"), resolve(request.projectDir, ".pi/extensions")];
  if (!candidates.some(root => pathInside(root, target, undefined, readPath))) return request;
  for (const kind of ["app", "plugin"] as const) {
    let installations;
    try { installations = extensionInstallations(request.projectDir, agentDir, kind); } catch { continue; }
    for (const installation of installations) {
      if (!pathInside(installation.path, target)) continue;
      const parts = relative(installation.path, target).replaceAll("\\", "/").split("/");
      if (!isPackageCodePath(parts.join("/"))) return request;
      const manifest = resolve(installation.path, kind === "app" ? "app.json" : "plugin.json");
      if (!existsSync(manifest) || lstatSync(manifest).isSymbolicLink() || !lstatSync(manifest).isFile()) return request;
      // No descendant links: package contents cannot redirect a read to private data.
      if (canonicalPath(target) !== pathKey(resolve(canonicalPath(installation.path), ...parts))) return request;
      if (!existsSync(target) || !lstatSync(target).isFile()) return request;
      return { ...request, [packageRead]: { project: canonicalPath(request.projectDir), target: canonicalPath(target), path: nativeCanonicalPath(target), source: request.source } };
    }
  }
  return request;
}

export function installedPackageReadPath(request: ReadRequest): string | undefined {
  const grant = (request as unknown as Record<symbol, ReadGrant>)[packageRead];
  const project = request.projectDir ?? request.principal?.projectPath;
  const target = typeof request.resource === "string" ? request.resource : request.resource?.kind === "path" ? request.resource.path : undefined;
  if (grant && request.source === grant.source && ["file-read", "fs.read"].includes(request.capability ?? "") && project && target
    && canonicalPath(project) === grant.project && canonicalPath(target, project) === grant.target) return grant.path;
}
export function copyInstalledPackageRead<T extends object>(source: object, target: T): T {
  const grant = (source as Record<symbol, ReadGrant>)[packageRead];
  return grant ? { ...target, [packageRead]: grant } : target;
}

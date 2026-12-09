import type { ProjectDirectoryPage, ProjectFile, ProjectSearchResult } from "./types";
import { fileUrl } from "./client.ts";
import { normalizeProjectPath as projectReference, isNativeAbsolutePath, parseSharedFileReference, createSharedFileReference,
  parseExtensionDataReference, createExtensionDataReference } from "../../../extension-runtime/file-references.mjs";

const directoryRequests = new Map<string, Promise<ProjectDirectoryPage>>();
const directoryCache = new Map<string, { expiresAt: number; value: ProjectDirectoryPage }>();
const directoryCacheTtlMs = 750;
const directoryCacheLimit = 64;
let directoryRevision = 0;
export const fileListPageSize = 120;

export function invalidateDirectoryCache() {
  directoryRevision++;
  directoryCache.clear();
  directoryRequests.clear();
}

export async function fetchProjectDirectory(options: {
  projectId: string;
  path?: string;
  cursor?: string;
  limit?: number;
  showHidden?: boolean;
  foldersOnly?: boolean;
}): Promise<ProjectDirectoryPage> {
  const path = normalizeProjectPath(options.path ?? ".");
  const params = new URLSearchParams({
    projectId: options.projectId,
    path,
    limit: String(options.limit ?? 200)
  });
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.showHidden) params.set("showHidden", "1");
  if (options.foldersOnly) params.set("foldersOnly", "1");
  params.set("operation", "directory");
  const url = fileUrl(params.get("operation" )!, Object.fromEntries(params));
  // External locations must use live authority. A continuation belongs to
  // one reader, so it cannot be reused even by an identical request.
  if (options.cursor || isNativeAbsolutePath(path) || parseSharedFileReference(path) || parseExtensionDataReference(path))
    return requestJson<ProjectDirectoryPage>(url);
  const cached = directoryCache.get(url);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
  if (cached) directoryCache.delete(url);
  const existing = directoryRequests.get(url);
  const revision = directoryRevision;
  if (existing) {
    const page = await existing;
    // A paginated first response owns a single-use server cursor. A different
    // reader must start its own enumeration, even when the URL is identical.
    if (revision !== directoryRevision) return fetchProjectDirectory(options);
    return page.nextCursor ? requestJson<ProjectDirectoryPage>(url) : page;
  }
  const request = requestJson<ProjectDirectoryPage>(url);
  directoryRequests.set(url, request);
  void request.then(value => {
    if (revision === directoryRevision && !value.nextCursor) {
      directoryCache.delete(url);
      directoryCache.set(url, { expiresAt: Date.now() + directoryCacheTtlMs, value });
      if (directoryCache.size > directoryCacheLimit) directoryCache.delete(directoryCache.keys().next().value!);
    }
    if (directoryRequests.get(url) === request) directoryRequests.delete(url);
  }, () => {
    if (directoryRequests.get(url) === request) directoryRequests.delete(url);
  });
  return request;
}

export async function searchProjectDirectory(options: {
  projectId: string;
  query: string;
  path?: string;
  showHidden?: boolean;
}): Promise<ProjectSearchResult> {
  const params = new URLSearchParams({
    projectId: options.projectId,
    query: options.query,
    path: normalizeProjectPath(options.path ?? ".")
  });
  if (options.showHidden) params.set("showHidden", "1");
  params.set("operation", "search");
  return requestJson<ProjectSearchResult>(fileUrl(params.get("operation" )!, Object.fromEntries(params)));
}

export async function createProjectEntry(options: {
  projectId: string;
  parentPath: string;
  name: string;
  type: "file" | "folder";
}): Promise<ProjectFile> {
  const payload = await requestJson<{ entry: ProjectFile }>(fileUrl("entry"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options)
  });
  invalidateDirectoryCache();
  return payload.entry;
}

export async function moveProjectEntry(options: {
  projectId: string;
  sourcePath: string;
  targetDirectoryPath: string;
  name?: string;
}): Promise<ProjectFile> {
  const payload = await requestJson<{ entry: ProjectFile }>(fileUrl("move"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options)
  });
  invalidateDirectoryCache();
  return payload.entry;
}

export async function deleteProjectEntry(projectId: string, path: string): Promise<void> {
  await requestJson(fileUrl("delete"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, path })
  });
  invalidateDirectoryCache();
}

export async function deleteProjectEntries(projectId: string, paths: string[]): Promise<void> {
  await requestJson(fileUrl("batch"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, action: "delete", paths })
  });
  invalidateDirectoryCache();
}

export async function moveProjectEntries(options: {
  projectId: string;
  sourcePaths: string[];
  targetDirectoryPath: string;
}): Promise<ProjectFile[]> {
  const payload = await requestJson<{ entries: ProjectFile[] }>(fileUrl("batch"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: options.projectId,
      action: "move",
      paths: options.sourcePaths,
      targetDirectoryPath: options.targetDirectoryPath
    })
  });
  invalidateDirectoryCache();
  return payload.entries;
}

export async function uploadProjectFile(projectId: string, directory: string, file: File): Promise<ProjectFile> {
  const params = new URLSearchParams({
    projectId,
    directory,
    name: file.name,
    mimeType: file.type || "application/octet-stream"
  });
  params.set("operation", "upload");
  const payload = await requestJson<{ relativePath: string; name: string }>(fileUrl(params.get("operation" )!, Object.fromEntries(params)), {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file
  });
  invalidateDirectoryCache();
  return {
    name: payload.name,
    type: "file",
    depth: 0,
    path: payload.relativePath,
    canDelete: true,
    canWrite: true
  };
}

export function projectParentPath(path: string): string {
  const share = parseSharedFileReference(path);
  if (share) return createSharedFileReference(share.id, share.relativePath.split("/").slice(0, -1).join("/"));
  const data = parseExtensionDataReference(path);
  if (data) return createExtensionDataReference(data.kind, data.id, data.scope, data.relativePath.split("/").slice(0, -1).join("/"));
  const normalized = normalizeProjectPath(path), prefix = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(normalized)?.[0] ?? "";
  const parts = normalized.slice(prefix.length).split("/").filter(Boolean); parts.pop();
  return prefix + parts.join("/") || ".";
}

export function projectJoinPath(parent: string, name: string): string {
  const share = parseSharedFileReference(parent);
  if (share) return createSharedFileReference(share.id, [share.relativePath, name].filter(Boolean).join("/"));
  const data = parseExtensionDataReference(parent);
  if (data) return createExtensionDataReference(data.kind, data.id, data.scope, [data.relativePath, name].filter(Boolean).join("/"));
  const path = normalizeProjectPath(parent);
  return normalizeProjectPath((path === "." ? "" : path.replace(/\/$/, "") + "/") + name);
}

export function normalizeProjectPath(path: string): string {
  const share = parseSharedFileReference(path);
  if (share) return createSharedFileReference(share.id, share.relativePath);
  const data = parseExtensionDataReference(path);
  if (data) return createExtensionDataReference(data.kind, data.id, data.scope, data.relativePath);
  if (!isNativeAbsolutePath(path)) return projectReference(path);
  const value = path.replace(/\\/g, "/");
  return /^(?:\/|[a-z]:\/)$/i.test(value) ? value : value.replace(/\/+$/, "");
}

async function requestJson<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok || payload.error) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

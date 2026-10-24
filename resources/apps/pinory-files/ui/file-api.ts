import type { ProjectDirectoryPage, ProjectFile, ProjectSearchResult } from "./types";
import { fileUrl } from "./client";

const directoryRequests = new Map<string, Promise<ProjectDirectoryPage>>();
const directoryCache = new Map<string, { expiresAt: number; value: ProjectDirectoryPage }>();
const directoryCacheTtlMs = 750;

export function invalidateDirectoryCache() {
  directoryCache.clear();
}

export async function fetchProjectDirectory(options: {
  projectId: string;
  path?: string;
  cursor?: string;
  limit?: number;
  showHidden?: boolean;
}): Promise<ProjectDirectoryPage> {
  const params = new URLSearchParams({
    projectId: options.projectId,
    path: options.path ?? "",
    limit: String(options.limit ?? 200)
  });
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.showHidden) params.set("showHidden", "1");
  params.set("operation", "directory");
  const url = fileUrl(params.get("operation" )!, Object.fromEntries(params));
  const cached = directoryCache.get(url);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
  if (cached) directoryCache.delete(url);
  const existing = directoryRequests.get(url);
  if (existing) return existing;
  const request = requestJson<ProjectDirectoryPage>(url);
  directoryRequests.set(url, request);
  void request.then(value => {
    directoryCache.set(url, { expiresAt: Date.now() + directoryCacheTtlMs, value });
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
    path: options.path ?? ""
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
    headers: { "Content-Type": file.type || "application/octet-stream" },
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
  const normalized = normalizeProjectPath(path), prefix = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(normalized)?.[0] ?? "";
  const parts = normalized.slice(prefix.length).split("/").filter(Boolean); parts.pop();
  return prefix + parts.join("/");
}

export function projectJoinPath(parent: string, name: string): string {
  return normalizeProjectPath(parent).replace(/\/$/, "") + (parent ? "/" : "") + name;
}

export function normalizeProjectPath(path: string): string {
  const value = path.replace(/\\/g, "/");
  return /^(?:\/|[a-z]:\/)$/i.test(value) ? value : value.replace(/\/+$/, "");
}

async function requestJson<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok || payload.error) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

import type { ProjectDirectoryPage, ProjectFile, ProjectSearchResult } from "./types";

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
  return requestJson<ProjectDirectoryPage>(`/api/project-directory?${params.toString()}`);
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
  return requestJson<ProjectSearchResult>(`/api/project-search?${params.toString()}`);
}

export async function createProjectEntry(options: {
  projectId: string;
  parentPath: string;
  name: string;
  type: "file" | "folder";
}): Promise<ProjectFile> {
  const payload = await requestJson<{ entry: ProjectFile }>("/api/project-entry", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options)
  });
  return payload.entry;
}

export async function moveProjectEntry(options: {
  projectId: string;
  sourcePath: string;
  targetDirectoryPath: string;
  name?: string;
}): Promise<ProjectFile> {
  const payload = await requestJson<{ entry: ProjectFile }>("/api/project-move", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options)
  });
  return payload.entry;
}

export async function deleteProjectEntry(projectId: string, path: string): Promise<void> {
  await requestJson("/api/file-delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, path })
  });
}

export async function deleteProjectEntries(projectId: string, paths: string[]): Promise<void> {
  await requestJson("/api/project-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, action: "delete", paths })
  });
}

export async function moveProjectEntries(options: {
  projectId: string;
  sourcePaths: string[];
  targetDirectoryPath: string;
}): Promise<ProjectFile[]> {
  const payload = await requestJson<{ entries: ProjectFile[] }>("/api/project-batch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: options.projectId,
      action: "move",
      paths: options.sourcePaths,
      targetDirectoryPath: options.targetDirectoryPath
    })
  });
  return payload.entries;
}

export async function uploadProjectFile(projectId: string, directory: string, file: File): Promise<ProjectFile> {
  const params = new URLSearchParams({
    projectId,
    directory,
    name: file.name,
    mimeType: file.type || "application/octet-stream"
  });
  const payload = await requestJson<{ relativePath: string; name: string }>(`/api/upload?${params.toString()}`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file
  });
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
  const parts = normalizeProjectPath(path).split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

export function projectJoinPath(parent: string, name: string): string {
  return [normalizeProjectPath(parent), name].filter(Boolean).join("/");
}

export function normalizeProjectPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

async function requestJson<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok || payload.error) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

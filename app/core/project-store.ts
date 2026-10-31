import { defaultExecutionMode, isExecutionMode } from "../shared/execution-mode.ts";
import { createHash } from "node:crypto";
import { cacheStatus } from "../shared/cache-usage.ts";
import { forgetSessionMetadata, sessionListMetadata } from "./session-metadata.ts";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from "node:fs";
import { writeJsonAtomic } from "./json-file.ts";
import { basename, join, parse, resolve } from "node:path";
import { isAbortMessage } from "../shared/abort-message.ts";
import { parseMediaTaskSummary } from "../shared/media-task-summary.ts";
import { mediaTaskCustomType } from "./media-task-registry.ts";
import { appHomeDir, defaultProjectDir, projectRoot, projectsFile, projectSessionDir } from "./paths.ts";
import { isPathInsideDirectory, isSameOrInsideDirectory, normalizePathInput, pathKey, pathsEqual } from "./path-utils.ts";
import type { JsonValue, UiMessage, UiMessageBlock, UiMessageContent, UiMessageContentBlock, UiMessageImageContent, UiProject, UiProjectFile, UiSession } from "./types.ts";

type StoredProjects = {
  schemaVersion?: number;
  projects: UiProject[];
};

export type ProjectSecuritySettings = Required<Pick<UiProject, "executionMode">>;

export type DeleteProjectMode = "keepData" | "deleteData";

export type SessionFileInfo = {
  id?: string;
  name?: string;
  cwd?: string;
  firstMessage?: string;
  parentSessionPath?: string;
};

type SessionListItem = UiSession & {
  parentSessionId?: string;
  parentSessionPath?: string;
  modifiedMs: number;
};

type ProjectsCache = {
  exists: boolean;
  mtimeMs: number;
  size: number;
  projects: UiProject[];
};

type SessionListCache = {
  projectId: string;
  projectPathKey: string;
  signature: string;
  sessions: UiSession[];
};

type SessionInfoLineCache = {
  size: number;
  mtimeMs: number;
  line?: string;
};

const uiProjectionTextLimit = 64 * 1024;
const uiProjectionToolInputStringLimit = 8 * 1024;

export type SessionCompactionMarker = {
  parentId?: string;
  message: UiMessage;
};

const sessionInfoPrefixBytes = 256 * 1024;
const sessionInfoTailBytes = 64 * 1024;
const sessionInfoScanChunkBytes = 64 * 1024;
const sessionInfoLineLookbehindBytes = 8 * 1024;
const sessionInfoLineMaxBytes = 256 * 1024;
const sessionInfoMarker = Buffer.from('"session_info"');
let projectsCache: ProjectsCache | undefined;
const sessionsCache = new Map<string, SessionListCache>();
const sessionInfoLineCache = new Map<string, SessionInfoLineCache>();
const transientProjectSecuritySettings = new Map<string, ProjectSecuritySettings>();
const projectsSchemaVersion = 4;
const defaultProjectSecuritySettings: ProjectSecuritySettings = {
  executionMode: defaultExecutionMode
};

export function listProjects(): UiProject[] {
  ensureUserdata();
  if (!existsSync(projectsFile)) {
    const projects = [createDefaultProject()];
    writeProjects(projects);
    return projects;
  }

  const stats = statSync(projectsFile);
  if (projectsCache && projectsCache.exists && projectsCache.mtimeMs === stats.mtimeMs && projectsCache.size === stats.size) {
    return projectsCache.projects;
  }

  const raw = stripJsonBom(readFileSync(projectsFile, "utf8"));
  const parsed = JSON.parse(raw) as StoredProjects;
  const normalized = normalizeStoredProjects(parsed.projects);
  const projects = normalized.map((project) => ({ ...project, ...withDefaultProjectSecuritySettings(project) }));
  const projectMetadataChanged = parsed.projects.length !== projects.length || parsed.projects.some((project, index) => {
    const normalizedProject = projects[index];
    return !normalizedProject
      || project.id !== normalizedProject.id
      || project.name !== normalizedProject.name
      || project.path !== normalizedProject.path
      || project.summary !== normalizedProject.summary;
  });
  if (projectMetadataChanged) {
    writeProjects(projects);
  } else {
    projectsCache = readProjectsCacheEntry(projects);
  }
  return projects;
}

export function addProject(path: string, name?: string): UiProject {
  const projectPath = normalizeProjectPath(path);
  const projects = listProjects();
  const existing = projects.find((project) => pathsEqual(project.path, projectPath));
  const projectName = normalizeAssistantName(name);
  if (existing) {
    if (projectName && existing.name !== projectName) {
      const updatedProject = { ...existing, name: projectName };
      writeProjects(projects.map((project) => (project.id === existing.id ? updatedProject : project)));
      return updatedProject;
    }
    return existing;
  }

  const transientSettings = transientProjectSecuritySettings.get(pathKey(projectPath));
  const project: UiProject = {
    id: createProjectId(projectPath),
    ...defaultProjectSecuritySettings,
    ...(transientSettings ?? {}),
    name: projectName || basename(projectPath) || "项目助手",
    path: projectPath,
    summary: "项目助手"
  };
  transientProjectSecuritySettings.delete(pathKey(projectPath));
  writeProjects([project, ...projects]);
  return project;
}

export function readProjectSecuritySettings(projectPath: string): ProjectSecuritySettings {
  const normalizedPath = normalizeProjectPath(projectPath);
  const project = existsSync(projectsFile)
    ? listProjects().find((item) => pathsEqual(item.path, normalizedPath))
    : undefined;
  if (project) return withDefaultProjectSecuritySettings(project);
  return transientProjectSecuritySettings.get(pathKey(normalizedPath)) ?? { ...defaultProjectSecuritySettings };
}

export function writeProjectSecuritySettings(
  projectPath: string,
  patch: Partial<ProjectSecuritySettings>
): ProjectSecuritySettings {
  const normalizedPath = normalizeProjectPath(projectPath);
  const current = readProjectSecuritySettings(normalizedPath);
  if (patch.executionMode !== undefined && !isExecutionMode(patch.executionMode)) throw new Error("执行模式无效");
  const next: ProjectSecuritySettings = { executionMode: patch.executionMode ?? current.executionMode };
  const projects = existsSync(projectsFile) ? listProjects() : [];
  const index = projects.findIndex((item) => pathsEqual(item.path, normalizedPath));
  if (index < 0) {
    // Unregistered transient contexts must not create or rewrite host project registrations.
    transientProjectSecuritySettings.set(pathKey(normalizedPath), next);
    return next;
  }

  transientProjectSecuritySettings.delete(pathKey(normalizedPath));
  writeProjects(projects.map((project, projectIndex) => projectIndex === index ? { ...project, ...next } : project));
  return next;
}

export function findProject(projectId: string): UiProject | undefined {
  return listProjects().find((project) => project.id === projectId);
}

/** Only an omitted project ID selects a default; unknown IDs must fail. */
export function findProjectOrDefault(projectId?: string | null): UiProject | undefined {
  return projectId ? findProject(projectId) : listProjects()[0];
}

export function findProjectNameByPath(projectPath: string): string | undefined {
  return listProjects().find((project) => pathsEqual(project.path, projectPath))?.name;
}

export function renameProject(projectId: string, name: string): UiProject[] {
  const projectName = normalizeAssistantName(name);
  const nextProjects = listProjects().map((project) =>
    project.id === projectId && projectName ? { ...project, name: projectName } : project
  );
  writeProjects(nextProjects);
  return nextProjects;
}

export function deleteProject(projectId: string, mode: DeleteProjectMode): UiProject[] {
  const projects = listProjects();
  const target = projects.find((project) => project.id === projectId);
  if (!target) throw new Error("项目不存在");

  if (mode === "deleteData") {
    deleteProjectData(target.path);
  }

  const nextProjects = projects.filter((project) => project.id !== projectId);
  const finalProjects = nextProjects.length > 0 ? nextProjects : [createDefaultProject()];
  writeProjects(finalProjects);
  return finalProjects;
}

function normalizeAssistantName(name: string | undefined): string {
  return name?.replace(/\s+/g, " ").trim() ?? "";
}

export function listProjectFiles(projectId: string): UiProjectFile[] {
  const project = listProjects().find((item) => item.id === projectId);
  if (!project || !existsSync(project.path)) return [];
  // Root names used by the chat reference picker; file management belongs to Apps.
  return readdirSync(project.path, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith(".") && !entry.isSymbolicLink() && (entry.isFile() || entry.isDirectory()))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    .slice(0, 300).map(entry => ({ name: entry.name, path: entry.name, type: entry.isDirectory() ? "folder" : "file", depth: 0, canDelete: false }));
}

export function listSessions(projectId: string): UiSession[] {
  const project = listProjects().find((item) => item.id === projectId);
  if (!project) return [];

  const projectPath = pathKey(project.path);
  const directory = projectSessionDir(project.path);
  const sessionFiles = existsSync(directory) ? readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => join(directory, entry.name)) : [];
  if (!sessionFiles.length) return [];
  const signature = sessionFilesSignature(sessionFiles);
  const cacheKey = `${project.id}|${projectPath}`;
  const cached = sessionsCache.get(cacheKey);
  if (cached && cached.signature === signature && cached.projectPathKey === projectPath) {
    return cached.sessions;
  }

  const records = sessionFiles
    .map((filePath) => ({
      filePath,
      sessionInfo: sessionListMetadata(filePath, () => readSessionFileInfo(filePath, false), () => sessionsCache.clear()),
      stats: statSync(filePath)
    }))
    .sort((a, b) => b.stats.mtimeMs - a.stats.mtimeMs)
    .map((record) => ({
      filePath: record.filePath,
      sessionInfo: record.sessionInfo,
      modifiedMs: record.stats.mtimeMs,
      id: record.sessionInfo.id || basename(record.filePath, ".jsonl"),
      projectId: project.id,
      title: getSessionTitle(record.sessionInfo, record.sessionInfo.id || basename(record.filePath, ".jsonl")),
      time: formatTime(record.stats.mtime),
      branch: "主线",
      depth: 0,
      path: record.filePath
    }));
  const idByPath = new Map(records.map((record) => [pathKey(record.filePath), record.id]));
  const sessions = records.map((record): SessionListItem => {
    const parentSessionPath = record.sessionInfo.parentSessionPath ? resolve(record.sessionInfo.parentSessionPath) : undefined;
    const parentSessionId = parentSessionPath ? idByPath.get(pathKey(parentSessionPath)) : undefined;
    return {
      id: record.id,
      projectId: record.projectId,
      title: record.title,
      time: record.time,
      branch: parentSessionId ? "子会话" : "主线",
      depth: 0,
      path: record.path,
      parentSessionId,
      parentSessionPath,
      modifiedMs: record.modifiedMs
    };
  });
  const result = flattenSessionTree(sessions);
  sessionsCache.set(cacheKey, {
    projectId: project.id,
    projectPathKey: projectPath,
    signature,
    sessions: result
  });
  return result;
}

export function readSessionMessages(sessionPath?: string): UiMessage[] {
  if (!sessionPath || !existsSync(sessionPath)) return [];
  const lines = readFileSync(sessionPath, "utf8").split(/\r?\n/).filter(Boolean);
  const messages: UiMessage[] = [];

  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      continue;
    }
    const message = extractMessage(parsed);
    if (message && shouldKeepUiMessage(message)) messages.push(message);
    const compaction = extractCompactionMarker(parsed);
    if (compaction) messages.push(compaction.message);
  }
  return messages.map((message, index) => ({ ...message, seq: index + 1 }));
}

export function readSessionCompactionMarkers(sessionPath?: string): SessionCompactionMarker[] {
  if (!sessionPath || !existsSync(sessionPath)) return [];
  const lines = readFileSync(sessionPath, "utf8").split(/\r?\n/).filter(Boolean);
  const markers: SessionCompactionMarker[] = [];
  for (const line of lines) {
    try {
      const marker = extractCompactionMarker(JSON.parse(line) as unknown);
      if (marker) markers.push(marker);
    } catch {
      continue;
    }
  }
  return markers;
}

export function normalizeRpcMessages(value: JsonValue | undefined): UiMessage[] {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("messages" in value)) return [];
  const rawMessages = value.messages;
  if (!Array.isArray(rawMessages)) return [];
  const messages: UiMessage[] = [];
  rawMessages.forEach((message, index) => {
    const normalized = normalizeMessage(message, `rpc-${index}`);
    if (normalized && shouldKeepUiMessage(normalized)) messages.push(normalized);
  });
  return messages;
}

function ensureUserdata(): void {
  mkdirSync(appHomeDir, { recursive: true });
  mkdirSync(defaultProjectDir, { recursive: true });
}

function writeProjects(projects: UiProject[]): void {
  ensureUserdata();
  const normalizedProjects = projects.map(normalizeStoredProject);
  writeJsonAtomic(projectsFile, { schemaVersion: projectsSchemaVersion, projects: normalizedProjects });
  projectsCache = readProjectsCacheEntry(normalizedProjects);
  sessionsCache.clear();
}

function readProjectsCacheEntry(projects: UiProject[]): ProjectsCache {
  if (!existsSync(projectsFile)) {
    return { exists: false, mtimeMs: 0, size: 0, projects };
  }
  const stats = statSync(projectsFile);
  return {
    exists: true,
    mtimeMs: stats.mtimeMs,
    size: stats.size,
    projects
  };
}

function sessionFilesSignature(filePaths: string[]): string {
  return filePaths
    .map((filePath) => {
      const stats = statSync(filePath);
      return `${basename(filePath)}:${stats.mtimeMs}:${stats.size}`;
    })
    .sort()
    .join("|");
}

function normalizeStoredProjects(rawProjects: UiProject[]): UiProject[] {
  const projects: UiProject[] = [];
  const seenPaths = new Set<string>();
  for (const rawProject of rawProjects) {
    const project = normalizeStoredProject(rawProject);
    const currentPathKey = pathKey(project.path);
    if (seenPaths.has(currentPathKey)) continue;
    seenPaths.add(currentPathKey);
    projects.push(project);
  }
  return projects.length > 0 ? projects : [createDefaultProject()];
}

function normalizeStoredProject(project: UiProject): UiProject {
  const projectPath = normalizeProjectPath(project.path);
  const isDefault = isDefaultProjectPath(projectPath);
  return {
    ...withDefaultProjectSecuritySettings(project),
    id: createProjectId(projectPath),
    name: normalizeAssistantName(project.name) || (isDefault ? "默认项目" : basename(projectPath) || "项目助手"),
    path: projectPath,
    summary: project.summary || (isDefault ? "默认工作目录" : "项目助手")
  };
}

function withDefaultProjectSecuritySettings(project: UiProject): ProjectSecuritySettings {
  return { executionMode: isExecutionMode(project.executionMode) ? project.executionMode : defaultExecutionMode };
}

function normalizeProjectPath(projectPath: string): string {
  return resolve(normalizePathInput(projectPath));
}

export function deleteProjectData(projectPath: string): void {
  const resolvedPath = resolve(projectPath);
  assertDeletableProjectPath(resolvedPath);
  deleteProjectSessions(resolvedPath);
  if (existsSync(resolvedPath)) {
    rmSync(resolvedPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  if (existsSync(resolvedPath)) {
    throw new Error(`项目目录删除失败，目录仍然存在：${resolvedPath}`);
  }
}

function deleteProjectSessions(projectPath: string): void {
  const directory = projectSessionDir(projectPath);
  if (!existsSync(directory)) return;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
    const filePath = join(directory, entry.name);
    sessionInfoLineCache.delete(filePath);
    void forgetSessionMetadata(filePath).catch(error => console.warn("Could not remove session metadata", error));
  }
}

function assertDeletableProjectPath(projectPath: string): void {
  if (isFilesystemRoot(projectPath)) {
    throw new Error("不能删除磁盘根目录");
  }

  if (isSameOrParent(projectPath, projectRoot)) {
    throw new Error("不能删除 Pinory 安装目录或它的上级目录");
  }

  if (isPathInsideDirectory(projectRoot, projectPath) && !isPathInsideDirectory(appHomeDir, projectPath)) {
    throw new Error("不能删除 Pinory 程序目录内的非 userdata 路径");
  }

  if (isSameOrParent(projectPath, appHomeDir)) {
    throw new Error("不能删除 userdata 根目录或它的上级目录");
  }

  if (isPathInsideDirectory(join(appHomeDir, ".pi"), projectPath)) {
    throw new Error("不能删除 Pinory 全局配置目录");
  }
}

function isFilesystemRoot(filePath: string): boolean {
  const normalizedPath = pathKey(filePath);
  const root = pathKey(parse(filePath).root);
  return normalizedPath === root;
}

function isSameOrParent(candidatePath: string, targetPath: string): boolean {
  return isSameOrInsideDirectory(candidatePath, targetPath);
}

function isDefaultProjectPath(projectPath: string): boolean {
  return pathsEqual(projectPath, defaultProjectDir);
}

function stripJsonBom(value: string): string {
  return value.charCodeAt(0) === 0xfeff ? value.slice(1) : value;
}

function createDefaultProject(): UiProject {
  return {
    id: "default",
    ...defaultProjectSecuritySettings,
    name: "默认项目",
    path: defaultProjectDir,
    summary: "默认工作目录"
  };
}

export function readSessionFileInfo(filePath: string, exactName = true): SessionFileInfo {
  const lines = readSessionInfoLines(filePath, exactName);
  let id: string | undefined;
  let name: string | undefined;
  let cwd: string | undefined;
  let firstMessage: string | undefined;
  let parentSessionPath: string | undefined;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (typeof parsed !== "object" || parsed === null) continue;
      const record = parsed as Record<string, unknown>;
      if (record.type === "session" && typeof record.id === "string") {
        id = record.id;
      }
      if (record.type === "session" && typeof record.cwd === "string") {
        cwd = record.cwd;
      }
      if (record.type === "session" && typeof record.parentSession === "string") {
        parentSessionPath = record.parentSession;
      }
      if (record.type === "session_info" && typeof record.name === "string") {
        name = record.name;
      }
      if (!firstMessage && record.type === "message") {
        const message = normalizeMessage(record.message, readId(record) ?? createTemporaryId());
        const text = message?.text.trim();
        if (text) firstMessage = text;
      }
      if (typeof record.sessionId === "string") {
        id = record.sessionId;
      }
      if (typeof record.sessionName === "string") {
        name = record.sessionName;
      }
    } catch {
      continue;
    }
  }
  return { id, name, cwd, firstMessage, parentSessionPath };
}

function readSessionInfoLines(filePath: string, exactName: boolean): string[] {
  const stats = statSync(filePath);
  const readLimit = sessionInfoPrefixBytes + sessionInfoTailBytes;
  if (stats.size <= readLimit) {
    return readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
  }

  const prefix = readFileChunk(filePath, 0, sessionInfoPrefixBytes);
  const tailOffset = Math.max(0, stats.size - sessionInfoTailBytes);
  const tail = readFileChunk(filePath, tailOffset, sessionInfoTailBytes);
  const lines = `${prefix}\n${tail}`.split(/\r?\n/).filter(Boolean);
  const latestSessionInfoLine = exactName ? readLatestSessionInfoLine(filePath, stats.size, stats.mtimeMs) : undefined;
  if (latestSessionInfoLine) lines.push(latestSessionInfoLine);
  return lines;
}

function readLatestSessionInfoLine(filePath: string, fileSize: number, mtimeMs: number): string | undefined {
  const cached = sessionInfoLineCache.get(filePath);
  if (cached && cached.size === fileSize && cached.mtimeMs === mtimeMs) {
    return cached.line;
  }

  const canScanIncrementally = cached !== undefined && fileSize > cached.size;
  const stopOffset = canScanIncrementally ? cached.size : 0;
  const line = scanBackwardForSessionInfoLine(filePath, fileSize, stopOffset)
    ?? (canScanIncrementally ? cached.line : undefined);
  sessionInfoLineCache.set(filePath, { size: fileSize, mtimeMs, line });
  return line;
}

function scanBackwardForSessionInfoLine(filePath: string, fileSize: number, stopOffset: number): string | undefined {
  let position = fileSize;
  let laterChunkPrefix: Buffer = Buffer.alloc(0);

  while (position > stopOffset) {
    const start = Math.max(stopOffset, position - sessionInfoScanChunkBytes);
    const chunk = readFileBufferChunk(filePath, start, position - start);
    const searchable = laterChunkPrefix.length > 0 ? Buffer.concat([chunk, laterChunkPrefix]) : chunk;
    let markerOffset = searchable.lastIndexOf(sessionInfoMarker, chunk.length - 1);

    while (markerOffset >= 0) {
      const line = readSessionInfoLineAt(filePath, fileSize, start + markerOffset);
      if (line) return line;
      markerOffset = searchable.lastIndexOf(sessionInfoMarker, markerOffset - 1);
    }

    laterChunkPrefix = chunk.subarray(0, Math.min(sessionInfoMarker.length - 1, chunk.length));
    position = start;
  }

  return undefined;
}

function readSessionInfoLineAt(filePath: string, fileSize: number, markerPosition: number): string | undefined {
  const start = Math.max(0, markerPosition - sessionInfoLineLookbehindBytes);
  const end = Math.min(fileSize, markerPosition + sessionInfoMarker.length + sessionInfoLineMaxBytes);
  const buffer = readFileBufferChunk(filePath, start, end - start);
  const localMarkerPosition = markerPosition - start;
  const previousNewline = buffer.lastIndexOf(0x0a, localMarkerPosition - 1);
  if (previousNewline < 0 && start > 0) return undefined;

  const nextNewline = buffer.indexOf(0x0a, localMarkerPosition + sessionInfoMarker.length);
  if (nextNewline < 0 && end < fileSize) return undefined;

  const lineStart = previousNewline + 1;
  const lineEnd = nextNewline >= 0 ? nextNewline : buffer.length;
  const line = buffer.subarray(lineStart, lineEnd).toString("utf8").trim();
  try {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    return parsed.type === "session_info" && typeof parsed.name === "string" ? line : undefined;
  } catch {
    return undefined;
  }
}

function readFileChunk(filePath: string, position: number, length: number): string {
  return readFileBufferChunk(filePath, position, length).toString("utf8");
}

function readFileBufferChunk(filePath: string, position: number, length: number): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(length);
    const bytesRead = readSync(fd, buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function getSessionTitle(sessionInfo: SessionFileInfo, fallbackId: string): string {
  const name = sessionInfo.name?.trim();
  if (name) return name;

  const firstMessage = sessionInfo.firstMessage?.replace(/\s+/g, " ").trim();
  if (firstMessage) return firstMessage.length > 50 ? `${firstMessage.slice(0, 50)}...` : firstMessage;

  return fallbackId.slice(0, 12);
}

function flattenSessionTree(sessions: SessionListItem[]): UiSession[] {
  const byId = new Map<string, SessionListItem>();
  const parentOf = new Map<string, string>();
  for (const session of sessions) {
    byId.set(session.id, session);
    if (session.parentSessionId) parentOf.set(session.id, session.parentSessionId);
  }

  function resolveAncestor(id: string): string | null {
    let current = parentOf.get(id);
    const visited = new Set<string>();
    while (current) {
      if (visited.has(current)) return null;
      visited.add(current);
      if (byId.has(current)) return current;
      current = parentOf.get(current);
    }
    return null;
  }

  const childrenByParent = new Map<string, SessionListItem[]>();
  const roots: SessionListItem[] = [];
  for (const session of sessions) {
    const parentId = resolveAncestor(session.id);
    if (!parentId) {
      roots.push(session);
      continue;
    }
    const children = childrenByParent.get(parentId) ?? [];
    children.push(session);
    childrenByParent.set(parentId, children);
  }

  const sortByModified = (items: SessionListItem[]) => items.sort((a, b) => b.modifiedMs - a.modifiedMs);
  const result: UiSession[] = [];
  const append = (session: SessionListItem, depth: number) => {
    const { modifiedMs: _modifiedMs, ...item } = session;
    result.push({
      ...item,
      depth,
      branch: depth > 0 ? "子会话" : "主线"
    });
    for (const child of sortByModified(childrenByParent.get(session.id) ?? [])) {
      append(child, depth + 1);
    }
  };

  for (const root of sortByModified(roots)) {
    append(root, 0);
  }
  return result;
}

function extractMessage(value: unknown): UiMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const fallbackId = readId(record) ?? createTemporaryId();
  if ("message" in record) return normalizeMessage(record.message, fallbackId);
  return normalizeMessage(value, fallbackId);
}

function extractCompactionMarker(value: unknown): SessionCompactionMarker | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.type !== "compaction") return null;
  const id = readId(record) ?? createTemporaryId();
  const tokensBefore = readNumber(record.tokensBefore);
  const timestamp = readTimestamp(record.timestamp);
  const action = record.fromHook === true ? "自动总结" : "总结";
  const tokenText = tokensBefore === undefined ? "" : `，总结前约 ${formatTokenCount(tokensBefore)} tokens`;
  const text = `已在这里${action}上下文${tokenText}。`;
  return {
    parentId: typeof record.parentId === "string" ? record.parentId : undefined,
    message: {
      id: `compaction-${id}`,
      role: "system",
      text,
      blocks: [{ type: "text", text }],
      time: timestamp ? formatTime(timestamp) : undefined
    }
  };
}

function normalizeMessage(value: unknown, fallbackId: string): UiMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const role = normalizeRole(record);
  if (!role) return null;
  const mediaTask = parseMediaTaskSummary(record.details);
  const blocks = projectUiMessageBlocks(contentToBlocks(record.content), role);
  const content = projectUiMessageContent(normalizeMessageContent(record.content), role);
  const rawStopReason = typeof record.stopReason === "string" ? record.stopReason : undefined;
  const rawErrorMessage = typeof record.errorMessage === "string" ? record.errorMessage : undefined;
  const aborted = isAbortMessage(rawStopReason, rawErrorMessage);
  const timestamp = readTimestamp(record.timestamp);
  return {
    id: readId(record) ?? fallbackId,
    entryId: typeof record.entryId === "string" ? record.entryId : fallbackId,
    role,
    content,
    text: blocksToText(blocks),
    blocks: blocks.length > 0 ? blocks : undefined,
    time: timestamp ? formatTime(timestamp) : undefined,
    timestamp: timestamp?.toISOString(),
    provider: typeof record.provider === "string" ? record.provider : undefined,
    model: typeof record.model === "string"
      ? record.model
      : mediaTask?.model
        ? mediaTask.model
        : undefined,
    api: typeof record.api === "string" ? record.api : undefined,
    stopReason: aborted ? "aborted" : rawStopReason,
    errorMessage: aborted ? undefined : rawErrorMessage,
    toolName: typeof record.toolName === "string"
      ? record.toolName
      : mediaTask?.kind === "image"
        ? "image_generate"
        : mediaTask?.kind === "video"
          ? "video_generate"
          : undefined,
    toolCallId: typeof record.toolCallId === "string" ? record.toolCallId : undefined,
    clientTurnId: typeof record.clientTurnId === "string" ? record.clientTurnId : undefined,
    clientMessageId: typeof record.clientMessageId === "string" ? record.clientMessageId : undefined,
    isError: aborted ? false : typeof record.isError === "boolean" ? record.isError : undefined,
    usage: readUsage(record.usage),
    mediaTask
  };
}

function normalizeRole(record: Record<string, unknown>): UiMessage["role"] | null {
  const role = record.role;
  if (role === "user" || role === "assistant") return role;
  if (role === "toolResult") return "tool";
  if (role === "custom" && record.customType === mediaTaskCustomType && record.display !== false) return "assistant";
  return null;
}

function shouldKeepUiMessage(message: UiMessage): boolean {
  if (message.role !== "assistant") return true;
  if (!isAbortMessage(message.stopReason, message.errorMessage) && (message.stopReason === "error" || message.errorMessage)) return true;
  if ((message.blocks ?? []).some((block) => block.type === "thinking" || block.type === "toolCall")) return true;
  return message.text.trim().length > 0;
}

function projectUiMessageBlocks(blocks: UiMessageBlock[], role: UiMessage["role"]): UiMessageBlock[] {
  if (role !== "tool") return blocks;
  return blocks.map((block) => block.type === "text" ? { ...block, text: limitUiProjectionText(block.text) } : block);
}

function projectUiMessageContent(content: UiMessageContent | undefined, role: UiMessage["role"]): UiMessageContent | undefined {
  if (role !== "tool" || content === undefined) return content;
  if (typeof content === "string") return limitUiProjectionText(content);
  return content.map((block) => block.type === "text" ? { ...block, text: limitUiProjectionText(block.text) } : block);
}

function limitUiProjectionText(value: string): string {
  if (value.length <= uiProjectionTextLimit) return value;
  return `${value.slice(0, uiProjectionTextLimit)}\n\n... UI 展示已截断，原始会话记录保留完整文本（共 ${value.length.toLocaleString()} 字符）。`;
}

function contentToBlocks(content: unknown): UiMessageBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks: UiMessageBlock[] = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part });
      continue;
    }
    if (typeof part !== "object" || part === null) continue;
    const record = part as Record<string, unknown>;
    if (record.type === "toolCall") {
      blocks.push({
        type: "toolCall",
        toolCallId: readToolCallId(record),
        toolName: readToolName(record),
        input: readToolInput(record)
      });
      continue;
    }
    if (record.type === "thinking") {
      const thinkingText = readBlockText(record, "thinking");
      if (thinkingText) blocks.push({ type: "thinking", thinking: thinkingText });
      continue;
    }
    if (record.type === "image") {
      const image = normalizeImageContent(record);
      if (image) blocks.push(image);
      continue;
    }
    const text = readBlockText(record, "text");
    const phase = readTextPhase(record.textSignature ?? record.phase);
    if (text) blocks.push({ type: "text", text, ...(phase ? { phase } : {}) });
  }
  return blocks;
}

function normalizeMessageContent(content: unknown): UiMessageContent | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const blocks = content
    .map((item) => normalizeMessageContentBlock(item))
    .filter((item): item is UiMessageContentBlock => item !== null);
  return blocks.length > 0 ? blocks : undefined;
}

function normalizeMessageContentBlock(value: unknown): UiMessageContentBlock | null {
  if (typeof value === "string") return value ? { type: "text", text: value } : null;
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;

  if (record.type === "text") {
    const text = readBlockText(record, "text");
    const phase = readTextPhase(record.textSignature ?? record.phase);
    return text ? { type: "text", text, ...(phase ? { phase } : {}) } : null;
  }
  if (record.type === "thinking") {
    const thinking = readBlockText(record, "thinking");
    return thinking ? { type: "thinking", thinking } : null;
  }
  if (record.type === "toolCall") {
    return {
      type: "toolCall",
      toolCallId: readToolCallId(record),
      toolName: readToolName(record),
      input: readToolInput(record)
    };
  }
  if (record.type === "image") return normalizeImageContent(record);

  const text = readBlockText(record, "text");
  return text ? { type: "text", text } : null;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeImageContent(record: Record<string, unknown>): UiMessageImageContent | null {
  if (isJsonRecord(record.source)) {
    const type = record.source.type === "url" ? "url" : record.source.type === "base64" ? "base64" : null;
    if (!type) return null;
    return {
      type: "image",
      source: {
        type,
        media_type: typeof record.source.media_type === "string" ? record.source.media_type : undefined,
        data: typeof record.source.data === "string" ? record.source.data : undefined,
        url: typeof record.source.url === "string" ? record.source.url : undefined
      }
    };
  }

  const data = typeof record.data === "string" ? record.data : undefined;
  const mimeType = typeof record.mimeType === "string" ? record.mimeType : undefined;
  return data || mimeType ? { type: "image", data, mimeType } : null;
}

function blocksToText(blocks: UiMessageBlock[]): string {
  return blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .filter(Boolean)
    .join("\n");
}

function readBlockText(record: Record<string, unknown>, primaryKey: string): string {
  const primary = record[primaryKey];
  if (typeof primary === "string") return primary;
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  return "";
}

function readTextPhase(value: unknown): "commentary" | "final_answer" | undefined {
  if (value === "commentary" || value === "final_answer") return value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const phase = (value as Record<string, unknown>).phase;
    return phase === "commentary" || phase === "final_answer" ? phase : undefined;
  }
  if (typeof value !== "string") return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const phase = (parsed as Record<string, unknown>).phase;
      return phase === "commentary" || phase === "final_answer" ? phase : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function readToolCallId(record: Record<string, unknown>): string {
  if (typeof record.toolCallId === "string") return record.toolCallId;
  if (typeof record.id === "string") return record.id;
  return "";
}

function readToolName(record: Record<string, unknown>): string {
  if (typeof record.toolName === "string") return record.toolName;
  if (typeof record.name === "string") return record.name;
  return "";
}

function readToolInput(record: Record<string, unknown>): Record<string, JsonValue> {
  const input = readJsonRecord(record.input);
  if (input) return limitToolInputRecordForUi(input);
  return limitToolInputRecordForUi(readJsonRecord(record.arguments) ?? {});
}

function limitToolInputRecordForUi(record: Record<string, JsonValue>): Record<string, JsonValue> {
  const result: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = limitToolInputValueForUi(value);
  }
  return result;
}

function limitToolInputValueForUi(value: JsonValue): JsonValue {
  if (typeof value === "string") return limitToolInputStringForUi(value);
  if (Array.isArray(value)) return value.map((item) => limitToolInputValueForUi(item));
  if (isJsonRecord(value)) return limitToolInputRecordForUi(value);
  return value;
}

function limitToolInputStringForUi(value: string): string {
  if (value.length <= uiProjectionToolInputStringLimit) return value;
  return `${value.slice(0, uiProjectionToolInputStringLimit)}... [UI 展示已截断，原始长度 ${value.length.toLocaleString()} 字符]`;
}

function readUsage(value: unknown): UiMessage["usage"] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const input = readNumber(record.input);
  const output = readNumber(record.output);
  const cacheRead = readNumber(record.cacheRead);
  const cacheWrite = readNumber(record.cacheWrite);
  const cost = typeof record.cost === "object" && record.cost !== null && !Array.isArray(record.cost)
    ? readNumber((record.cost as Record<string, unknown>).total)
    : 0;
  if (input + output + cacheRead + cacheWrite + cost <= 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheStatus: cacheStatus(record),
    ...(cost > 0 ? { cost: { total: cost } } : {})
  };
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readJsonRecord(value: unknown): Record<string, JsonValue> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = readJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function readJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const items: JsonValue[] = [];
    for (const item of value) {
      const jsonValue = readJsonValue(item);
      if (jsonValue !== undefined) items.push(jsonValue);
    }
    return items;
  }
  if (typeof value !== "object") return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = readJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function readId(record: Record<string, unknown>): string | undefined {
  if (typeof record.id === "string") return record.id;
  if (typeof record.entryId === "string") return record.entryId;
  return undefined;
}

function readTimestamp(value: unknown): Date | undefined {
  const date = typeof value === "number"
    ? new Date(value)
    : typeof value === "string"
      ? new Date(value)
      : undefined;
  return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

function createTemporaryId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createProjectId(projectPath: string): string {
  const normalizedPath = normalizeProjectPath(projectPath);
  if (isDefaultProjectPath(normalizedPath)) return "default";
  return `project-${createHash("sha256").update(pathKey(normalizedPath)).digest("hex")}`;
}

function formatTime(date: Date): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}m`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}k`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

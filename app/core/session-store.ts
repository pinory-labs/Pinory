import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { currentProjectAgent } from "./agent-context.ts";
import { projectAgentState } from "./agent-state.ts";
import { reconcileTranscripts } from "./transcript-index.ts";
import { cacheSessionPath } from "./session-reader.ts";
import { controlPlane } from "./control-plane/index.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { projectSessionDir } from "./paths.ts";
import { inProjectAgent } from "./project-agents.ts";
import { extractCompactionMarker, extractMessage, formatTime, shouldKeepUiMessage, type SessionCompactionMarker } from "./session-message-projection.ts";
import { forgetProjectSessionMetadata, sessionListMetadata, type SessionMetadataStats } from "./session-metadata.ts";
import type { UiMessage, UiSession } from "./types.ts";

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

const sessionInfoPrefixBytes = 256 * 1024;

const sessionInfoTailBytes = 64 * 1024;

const sessionInfoScanChunkBytes = 64 * 1024;

const sessionInfoLineLookbehindBytes = 8 * 1024;

const sessionInfoLineMaxBytes = 256 * 1024;

const sessionInfoMarker = Buffer.from('"session_info"');

const sessionsCache = new Map<string, SessionListCache>();

const sessionInfoLineCache = new Map<string, SessionInfoLineCache>();
let sessionInfoLineBytes = 0;

function forgetSessionInfoLine(file: string): void {
  sessionInfoLineBytes -= (sessionInfoLineCache.get(file)?.line?.length ?? 0) * 2;
  sessionInfoLineCache.delete(file);
}

export function listSessions(projectId: string): UiSession[] {
  const project = controlPlane().projects.find(projectId);
  if (!project) return [];
  if (!currentProjectAgent(project.path)) return inProjectAgent(project.path, undefined, () => listSessions(projectId));

  const projectPath = pathKey(project.path);
  const directory = projectSessionDir(project.path);
  const sessionFiles = existsSync(directory) ? readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => {
      const filePath = join(directory, entry.name);
      return { filePath, stats: statSync(filePath) };
    }) : [];
  const owner = currentProjectAgent(project.path)!;
  if (!sessionFiles.length) {
    reconcileTranscripts(project.path, owner.agentId, sessionFiles);
    return [];
  }
  const workSessions = new Set(projectAgentState(project.path).prepare("SELECT session_id FROM session_index WHERE agent_id=? AND kind='collaboration'").all(owner.agentId).map(row => String(row.session_id)));
  const signature = sessionFilesSignature(sessionFiles) + JSON.stringify([...workSessions].sort());
  const cacheKey = `${project.id}|${currentProjectAgent(project.path)!.agentId}|${projectPath}`;
  const cached = sessionsCache.get(cacheKey);
  if (cached && cached.signature === signature && cached.projectPathKey === projectPath) {
    return cached.sessions;
  }

  reconcileTranscripts(project.path, owner.agentId, sessionFiles);
  const records = sessionFiles
    .map(({ filePath, stats }) => ({
      filePath,
      sessionInfo: sessionListMetadata(filePath, () => readSessionFileInfo(filePath, false, stats), () => sessionsCache.delete(cacheKey), stats, true),
      stats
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
    cacheSessionPath(record.id, record.path);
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
  const result = flattenSessionTree(sessions.filter(session => !workSessions.has(session.id))).map(session => ({ ...session, agentId: owner.agentId }));
  sessionsCache.set(cacheKey, {
    projectId: project.id,
    projectPathKey: projectPath,
    signature,
    sessions: result
  });
  while (sessionsCache.size > 512) sessionsCache.delete(sessionsCache.keys().next().value!);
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

function sessionFilesSignature(files: Array<{ filePath: string; stats: SessionMetadataStats }>): string {
  return files
    .map(({ filePath, stats }) => `${basename(filePath)}:${stats.mtimeMs}:${stats.size}`)
    .sort()
    .join("|");
}

export function readSessionFileInfo(filePath: string, exactName = true, knownStats?: SessionMetadataStats): SessionFileInfo {
  const lines = readSessionInfoLines(filePath, exactName, knownStats);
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
        const message = extractMessage(record);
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

function readSessionInfoLines(filePath: string, exactName: boolean, knownStats?: SessionMetadataStats): string[] {
  const stats = knownStats ?? statSync(filePath);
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
  forgetSessionInfoLine(filePath);
  sessionInfoLineCache.set(filePath, { size: fileSize, mtimeMs, line });
  sessionInfoLineBytes += (line?.length ?? 0) * 2;
  // Bound retained transcript snippets to 8 MiB as well as 256 histories.
  while (sessionInfoLineCache.size > 256 || sessionInfoLineBytes > 8 * 1024 * 1024) {
    const first = sessionInfoLineCache.keys().next().value!;
    forgetSessionInfoLine(first);
  }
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

/** Drop only the affected list and exact-title snippet, without rescanning histories. */
export function invalidateSessionFile(file: string): void {
  forgetSessionInfoLine(file);
  for (const [key, value] of sessionsCache) if (value.sessions.some(session => session.path === file)) sessionsCache.delete(key);
}

/** Project deletion also cancels pending disposable-index writes. */
export function forgetProjectSessions(projectDir: string): void {
  const key = pathKey(projectDir);
  for (const [id, value] of sessionsCache) if (value.projectPathKey === key) sessionsCache.delete(id);
  for (const file of sessionInfoLineCache.keys()) if (isSameOrInsideDirectory(projectDir, file)) forgetSessionInfoLine(file);
  forgetProjectSessionMetadata(projectDir);
}

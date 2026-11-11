import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import { projectSessionDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";
import { pathKey } from "./path-utils.ts";
import { currentProjectAgent } from "./agent-context.ts";
import { inProjectAgent } from "./project-agents.ts";
import { sessionLocation } from "./session-location.ts";

declare global {
  var __piSessionPathCache: Map<string, string> | undefined;
}

type SessionManager = PiCodingAgentModule.SessionManager;
type SessionEntry = ReturnType<SessionManager["getEntries"]>[number];
type ProjectSessions = Awaited<ReturnType<typeof PiCodingAgentModule.SessionManager.listAll>>;
const sessionScans = new Map<string, Promise<ProjectSessions>>();
const maxCachedSessionPaths = 4096;

let piCodingAgentPromise: Promise<typeof PiCodingAgentModule> | undefined;

function getPathCache(): Map<string, string> {
  if (!globalThis.__piSessionPathCache) globalThis.__piSessionPathCache = new Map();
  return globalThis.__piSessionPathCache;
}

function loadPiCodingAgent(): Promise<typeof PiCodingAgentModule> {
  if (!piCodingAgentPromise) {
    piCodingAgentPromise = import("@earendil-works/pi-coding-agent").catch((error: unknown) => {
      piCodingAgentPromise = undefined;
      throw error;
    });
  }
  return piCodingAgentPromise;
}

export function listProjectSessions(projectDir: string): Promise<ProjectSessions> {
  if (!currentProjectAgent(projectDir)) return inProjectAgent(projectDir, undefined, () => listProjectSessions(projectDir));
  const key = pathKey(projectSessionDir(projectDir));
  const existing = sessionScans.get(key);
  if (existing) return existing;
  const scanning = readProjectSessions(projectDir).finally(() => {
    if (sessionScans.get(key) === scanning) sessionScans.delete(key);
  });
  sessionScans.set(key, scanning);
  return scanning;
}

function rememberSessionPath(key: string, file: string): void {
  const cache = getPathCache();
  cache.delete(key); cache.set(key, file);
  while (cache.size > maxCachedSessionPaths) cache.delete(cache.keys().next().value!);
}

async function readProjectSessions(projectDir: string): Promise<ProjectSessions> {
  const { SessionManager } = await loadPiCodingAgent();
  const directory = projectSessionDir(projectDir);
  if (!existsSync(directory)) return [];
  const piSessions = await SessionManager.listAll(directory);
  for (const session of piSessions) {
    rememberSessionPath(cacheKey(projectDir, session.id), session.path);
  }
  return piSessions;
}

export async function resolveSessionPath(sessionId: string, projectDir: string): Promise<string | null> {
  if (!currentProjectAgent(projectDir)) return inProjectAgent(projectDir, undefined, () => resolveSessionPath(sessionId, projectDir));
  if (!sessionId || isAbsolute(sessionId) || /[\\/]/.test(sessionId) || sessionId === "." || sessionId === "..") return null;
  const directory = projectSessionDir(projectDir);
  const key = cacheKey(projectDir, sessionId);
  const cached = getPathCache().get(key);
  if (cached && isSessionPath(cached, projectDir) && existsSync(cached)) return cached;
  if (cached) getPathCache().delete(key);

  // An explicit filename needs no expensive scan of every session transcript.
  const name = sessionId.endsWith(".jsonl") ? sessionId : `${sessionId}.jsonl`;
  const fallback = join(directory, name);
  if (isSessionPath(fallback, projectDir) && existsSync(fallback)) {
    rememberSessionPath(key, fallback);
    return fallback;
  }

  const sessions = await listProjectSessions(projectDir);
  // A large project may have more sessions than the bounded path cache.
  const matched = sessions.find(session => session.id === sessionId || basename(session.path) === name);
  const scanned = matched?.path ?? getPathCache().get(key);
  if (matched) rememberSessionPath(key, matched.path);
  if (scanned && isSessionPath(scanned, projectDir) && existsSync(scanned)) return scanned;

  return null;
}

export function cacheSessionPath(sessionId: string, filePath: string): void {
  if (!isSessionPath(filePath)) throw new Error("Session path is outside the session directory");
  const owner = sessionLocation(filePath)!;
  const key = (id: string) => `${pathKey(owner.projectDir)}\0${owner.agentId}\0${id}`;
  rememberSessionPath(key(sessionId), filePath);
  rememberSessionPath(key(basename(filePath, ".jsonl")), filePath);
}

export function invalidateSessionPathCache(sessionId: string, projectDir: string): void {
  getPathCache().delete(cacheKey(projectDir, sessionId));
}

export async function getSessionEntries(filePath: string): Promise<SessionEntry[]> {
  const { SessionManager } = await loadPiCodingAgent();
  return SessionManager.open(filePath, dirname(filePath)).getEntries();
}

export async function buildSessionContext(entries: SessionEntry[], leafId?: string | null) {
  const { buildSessionContext: piBuildSessionContext } = await loadPiCodingAgent();
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);
  return piBuildSessionContext(entries, leafId, byId);
}

export function getLeafId(entries: SessionEntry[]): string | null {
  if (entries.length === 0) return null;
  return entries[entries.length - 1]?.id ?? null;
}

function cacheKey(projectDir: string, sessionId: string): string {
  return `${pathKey(resolve(projectDir))}\0${currentProjectAgent(projectDir)?.agentId ?? "default"}\0${sessionId}`;
}

function isSessionPath(filePath: string, projectDir?: string): boolean {
  if (!filePath.toLowerCase().endsWith(".jsonl")) return false;
  if (projectDir) return pathInside(projectSessionDir(projectDir), filePath);
  return Boolean(sessionLocation(filePath));
}

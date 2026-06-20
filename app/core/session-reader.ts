import { existsSync } from "node:fs";
import { basename } from "node:path";
import { SessionManager, buildSessionContext as piBuildSessionContext } from "@earendil-works/pi-coding-agent";
import { sessionDir } from "./paths.ts";

declare global {
  var __piSessionPathCache: Map<string, string> | undefined;
}

type SessionEntry = ReturnType<SessionManager["getEntries"]>[number];

function getPathCache(): Map<string, string> {
  if (!globalThis.__piSessionPathCache) globalThis.__piSessionPathCache = new Map();
  return globalThis.__piSessionPathCache;
}

export async function listAllSessions() {
  const piSessions = await SessionManager.listAll(sessionDir);
  const cache = getPathCache();
  for (const session of piSessions) {
    cache.set(session.id, session.path);
  }
  return piSessions;
}

export async function resolveSessionPath(sessionId: string): Promise<string | null> {
  const cached = getPathCache().get(sessionId);
  if (cached && existsSync(cached)) return cached;

  await listAllSessions();
  const scanned = getPathCache().get(sessionId);
  if (scanned && existsSync(scanned)) return scanned;

  const fallback = `${sessionDir}\\${sessionId.endsWith(".jsonl") ? sessionId : `${sessionId}.jsonl`}`;
  return existsSync(fallback) ? fallback : null;
}

export function cacheSessionPath(sessionId: string, filePath: string): void {
  getPathCache().set(sessionId, filePath);
  getPathCache().set(basename(filePath, ".jsonl"), filePath);
}

export function invalidateSessionPathCache(sessionId: string): void {
  getPathCache().delete(sessionId);
}

export function getSessionEntries(filePath: string): SessionEntry[] {
  return SessionManager.open(filePath, sessionDir).getEntries();
}

export function buildSessionContext(entries: SessionEntry[], leafId?: string | null) {
  const byId = new Map<string, SessionEntry>();
  for (const entry of entries) byId.set(entry.id, entry);
  return piBuildSessionContext(entries, leafId, byId);
}

export function getLeafId(entries: SessionEntry[]): string | null {
  if (entries.length === 0) return null;
  return entries[entries.length - 1]?.id ?? null;
}

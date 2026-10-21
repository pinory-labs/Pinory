import { existsSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type * as PiCodingAgentModule from "@earendil-works/pi-coding-agent";
import { sessionDir } from "./paths.ts";
import { pathInside } from "./security/resources.ts";

declare global {
  var __piSessionPathCache: Map<string, string> | undefined;
}

type SessionManager = PiCodingAgentModule.SessionManager;
type SessionEntry = ReturnType<SessionManager["getEntries"]>[number];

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

export async function listAllSessions() {
  const { SessionManager } = await loadPiCodingAgent();
  const piSessions = await SessionManager.listAll(sessionDir);
  const cache = getPathCache();
  for (const session of piSessions) {
    cache.set(session.id, session.path);
  }
  return piSessions;
}

export async function resolveSessionPath(sessionId: string): Promise<string | null> {
  if (!sessionId || isAbsolute(sessionId) || /[\\/]/.test(sessionId) || sessionId === "." || sessionId === "..") return null;
  const cached = getPathCache().get(sessionId);
  if (cached && isSessionPath(cached) && existsSync(cached)) return cached;

  await listAllSessions();
  const scanned = getPathCache().get(sessionId);
  if (scanned && isSessionPath(scanned) && existsSync(scanned)) return scanned;

  const fallback = join(sessionDir, sessionId.endsWith(".jsonl") ? sessionId : `${sessionId}.jsonl`);
  return isSessionPath(fallback) && existsSync(fallback) ? fallback : null;
}

export function cacheSessionPath(sessionId: string, filePath: string): void {
  if (!isSessionPath(filePath)) throw new Error("Session path is outside the session directory");
  getPathCache().set(sessionId, filePath);
  getPathCache().set(basename(filePath, ".jsonl"), filePath);
}

export function invalidateSessionPathCache(sessionId: string): void {
  getPathCache().delete(sessionId);
}

export async function getSessionEntries(filePath: string): Promise<SessionEntry[]> {
  const { SessionManager } = await loadPiCodingAgent();
  return SessionManager.open(filePath, sessionDir).getEntries();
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

function isSessionPath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(".jsonl") && pathInside(sessionDir, filePath);
}

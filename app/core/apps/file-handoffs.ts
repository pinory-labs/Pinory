import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { serverFilePath } from "../../../resources/extension-runtime/server-files.ts";
import { discoverApps } from "./registry.ts";
import type { AppDefinition } from "../../shared/apps.ts";
import { contentType } from "../../../resources/extension-runtime/http.ts";
import { createExtensionAuthorizer } from "../extension-authorization.ts";
import { agentDir } from "../paths.ts";
import { enforceExecutionAsync } from "../execution-policy.ts";

export const fileHandoffMaxBytes = 15 * 1024 * 1024;
const fileHandoffTtlMs = 5 * 60_000;
const fileHandoffMaxCount = 64;
const fileHandoffMaxTotalBytes = 64 * 1024 * 1024;

type FileHandoff = {
  projectDir: string;
  sourceInstanceId: string;
  targetKey: string;
  origin: "project" | "outside";
  name: string;
  mimeType: string;
  bytes: Buffer;
  expiresAt: number;
};

const handoffs = new Map<string, FileHandoff>();

export type FileHandoffTarget = Pick<AppDefinition, "key" | "label" | "icon" | "fileOpenMode">;
export type FileHandoffContent = { name: string; mimeType: string; size: number; contentBase64: string };

export function fileHandoffTargets(options: {
  projectDir: string;
  source?: AppDefinition;
  origin: "project" | "outside";
}): FileHandoffTarget[] {
  cleanupExpired();
  return discoverApps(options.projectDir).filter(target => target.enabled && target.available
    && target.acceptsFiles && target.key !== options.source?.key)
    .map(({ key, label, icon, fileOpenMode }) => ({ key, label, icon, fileOpenMode }));
}

export async function createFileHandoff(options: {
  projectDir: string;
  source?: AppDefinition;
  sourceInstanceId: string;
  targetKey: string;
  origin: "project" | "outside";
  name: string;
  mimeType?: string;
  path?: string;
  contentBase64?: string;
  signal?: AbortSignal;
}): Promise<{ id: string; name: string; mimeType: string; size: number; expiresAt: number }> {
  const name = normalizeName(options.name);
  const mimeType = normalizeMimeType(options.mimeType || contentType(options.path || name).split(";")[0]);
  const target = fileHandoffTargets(options).find(item => item.key === options.targetKey);
  if (!target) throw new Error("The selected App cannot open this file or lacks access permission");
  const approvedPath = options.origin === "project" ? resolveProjectFilePath(options.projectDir, options.path) : undefined;
  if (approvedPath) {
    const request = { projectDir: options.projectDir, capability: "file-read" as const, resourceKind: "path" as const, resource: approvedPath,
      operation: "app.fileHandoff.read", summary: `Share project file ${name} with another App`, signal: options.signal };
    if (options.source) {
      const authorize = createExtensionAuthorizer({ cwd: options.projectDir, agentDir, extensionKind: "app", extensionId: options.source.packageId });
      await authorize({ ...request, source: "app" });
    } else await enforceExecutionAsync({ ...request, source: "system" });
  }
  options.signal?.throwIfAborted();
  const bytes = options.origin === "project"
    ? readProjectFile(options.projectDir, options.path, approvedPath)
    : decodeOutsideFile(options.contentBase64);
  if (bytes.length > fileHandoffMaxBytes) throw new Error("The file exceeds the 15 MB handoff limit");
  cleanupExpired();
  const retainedBytes = [...handoffs.values()].reduce((total, item) => total + item.bytes.length, 0);
  if (handoffs.size >= fileHandoffMaxCount || retainedBytes + bytes.length > fileHandoffMaxTotalBytes) {
    throw new Error("File handoff is temporarily busy; try again shortly");
  }
  const id = randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + fileHandoffTtlMs;
  handoffs.set(id, { projectDir: resolve(options.projectDir), sourceInstanceId: options.sourceInstanceId,
    targetKey: target.key, origin: options.origin, name, mimeType, bytes, expiresAt });
  return { id, name, mimeType, size: bytes.length, expiresAt };
}

export function openFileHandoff(id: string, sourceInstanceId: string, projectDir: string): { targetKey: string; handoffId: string } {
  const handoff = liveHandoff(id);
  if (handoff.sourceInstanceId !== sourceInstanceId || handoff.projectDir !== resolve(projectDir)) throw new Error("File handoff is unavailable");
  return { targetKey: handoff.targetKey, handoffId: id };
}

export function consumeFileHandoff(id: string, target: AppDefinition, projectDir: string): FileHandoffContent {
  const handoff = liveHandoff(id);
  if (handoff.projectDir !== resolve(projectDir) || handoff.targetKey !== target.key
    || !target.enabled || !target.available || !target.acceptsFiles) throw new Error("File handoff is unavailable");
  // Retain until delivery is acknowledged, so a failed import can retry safely.
  return { name: handoff.name, mimeType: handoff.mimeType, size: handoff.bytes.length, contentBase64: handoff.bytes.toString("base64") };
}

export function releaseFileHandoff(id: string, sourceInstanceId: string, projectDir: string): void {
  const handoff = handoffs.get(id);
  if (!handoff) return;
  if (handoff.sourceInstanceId !== sourceInstanceId || handoff.projectDir !== resolve(projectDir)) throw new Error("File handoff is unavailable");
  handoffs.delete(id);
}

/** Drop all in-memory file grants when a project's execution boundary changes. */
export function clearFileHandoffs(projectDir: string): void {
  const normalized = resolve(projectDir);
  for (const [id, handoff] of handoffs) if (handoff.projectDir === normalized) handoffs.delete(id);
}

function resolveProjectFilePath(projectDir: string, value?: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Invalid project file path");
  }
  const actual = serverFilePath(projectDir, value);
  const stats = statSync(actual);
  if (!stats.isFile() || stats.size > fileHandoffMaxBytes) throw new Error("Not a regular file or file exceeds 15 MB");
  return actual;
}

function readProjectFile(projectDir: string, value: string | undefined, approvedPath?: string): Buffer {
  const actual = resolveProjectFilePath(projectDir, value);
  if (approvedPath && actual !== approvedPath) throw new Error("Project file changed while waiting for permission");
  return readFileSync(actual);
}

function decodeOutsideFile(value?: string): Buffer {
  if (typeof value !== "string" || value.length > Math.ceil(fileHandoffMaxBytes / 3) * 4
    || value.length % 4 !== 0) {
    throw new Error("Invalid outside file contents or file exceeds 15 MB");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error("Invalid outside file contents");
  return bytes;
}

function normalizeName(value: string): string {
  if (typeof value !== "string") throw new Error("Invalid file name");
  const name = value.replace(/[\\/\0-\x1f]/g, "_").trim();
  if (!name || name.length > 255) throw new Error("Invalid file name");
  return name;
}

function normalizeMimeType(value: string | undefined): string {
  if (value === undefined || value === "") return "application/octet-stream";
  if (typeof value !== "string" || value.length > 255) throw new Error("Invalid MIME type");
  const essence = value.split(";", 1)[0]!.trim();
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(essence)) {
    throw new Error("Invalid MIME type");
  }
  return essence.toLowerCase();
}

function liveHandoff(id: string): FileHandoff {
  cleanupExpired();
  const handoff = handoffs.get(id);
  if (!handoff || handoff.expiresAt <= Date.now()) throw new Error("File handoff has expired");
  return handoff;
}

function cleanupExpired(): void {
  const now = Date.now();
  for (const [id, handoff] of handoffs) if (handoff.expiresAt <= now) handoffs.delete(id);
}

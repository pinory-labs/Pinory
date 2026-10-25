import { appendFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { ResourceSelector, SecurityAuditEvent, SecurityAuditSink } from "./types.ts";

export const securityRedaction = "[REDACTED]";

type AuditWriter = { lines: string[]; bytes: number; done: Promise<void> };
const writers = new Map<string, AuditWriter>();
let queuedBytes = 0;
const maxQueuedBytes = 4 * 1024 * 1024;

/** Serial per file, bounded globally; errors are reported in server logs. */
export function createJsonlAuditSink(filePath: string, options: { maxBytes?: number; archives?: number; retentionMs?: number } = {}): SecurityAuditSink {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const archives = options.archives ?? 3;
  const retentionMs = options.retentionMs ?? 30 * 24 * 60 * 60_000;
  return event => {
    const safe = redactAuditEvent(event);
    let line = JSON.stringify(safe) + "\n";
    if (Buffer.byteLength(line) > 256 * 1024) line = JSON.stringify({ ...safe, resource: undefined, reason: safe.reason?.slice(0, 4096),
      metadata: { truncated: true, originalBytes: Buffer.byteLength(line), sha256: createHash("sha256").update(line).digest("hex") } }) + "\n";
    const bytes = Buffer.byteLength(line);
    if (queuedBytes + bytes > maxQueuedBytes) {
      console.error("[Pinory] Security audit queue full; record could not be persisted", { id: event.id, filePath });
      return;
    }
    let writer = writers.get(filePath);
    if (!writer) {
      writer = { lines: [], bytes: 0, done: Promise.resolve() };
      writers.set(filePath, writer);
      const current = writer;
      // Start after enqueue, and share this queue across replacement runtimes.
      current.done = Promise.resolve().then(async () => {
        await mkdir(dirname(filePath), { recursive: true });
        for (let i = 1; i <= archives; i++) {
          const file = `${filePath}.${i}`;
          try { if ((await stat(file)).mtimeMs < Date.now() - retentionMs) await rm(file, { force: true }); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        }
        while (current.lines.length) {
          const lines: string[] = [];
          let batchBytes = 0;
          while (current.lines.length && (!lines.length || batchBytes + Buffer.byteLength(current.lines[0]!) <= Math.min(maxBytes, 64 * 1024))) {
            const next = current.lines.shift()!; lines.push(next); batchBytes += Buffer.byteLength(next);
          }
          const chunk = lines.join(""), length = batchBytes;
          current.bytes -= length; queuedBytes -= length;
          let size = 0;
          try { size = (await stat(filePath)).size; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
          if (size && size + length > maxBytes) {
            await rm(`${filePath}.${archives}`, { force: true });
            for (let i = archives - 1; i >= 1; i--) {
              try { await rename(`${filePath}.${i}`, `${filePath}.${i + 1}`); }
              catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            }
            await rename(filePath, `${filePath}.1`);
          }
          try { await appendFile(filePath, chunk, { encoding: "utf8", mode: 0o600 }); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            await mkdir(dirname(filePath), { recursive: true });
            await appendFile(filePath, chunk, { encoding: "utf8", mode: 0o600 });
          }
        }
        if (writers.get(filePath) === current) writers.delete(filePath);
      }).catch(error => { console.error("[Pinory] Security audit write failed", { filePath, error: String(error) }); })
        .finally(() => { queuedBytes -= current.bytes; if (writers.get(filePath) === current) writers.delete(filePath); });
    }
    writer.lines.push(line); writer.bytes += bytes; queuedBytes += bytes;
  };
}

export async function flushSecurityAuditLogs(): Promise<void> {
  await Promise.all([...writers.values()].map(writer => writer.done));
}

export function redactAuditEvent(event: SecurityAuditEvent): SecurityAuditEvent {
  const resource = redactSecurityResource(event.resource);
  return {
    ...event,
    principal: {
      ...event.principal,
      chain: event.principal.chain.map((principal) => ({ ...principal, fingerprint: principal.fingerprint ? fingerprint(principal.fingerprint) : undefined }))
    },
    resource,
    metadata: event.metadata ? { ...event.metadata } : undefined
  };
}

/** Redact values before they can be shown in an approval card or persisted in an audit sink. */
export function redactSecurityText(value: string, sensitiveValues: readonly string[] = []): string {
  let result = value
    .replace(/pinory-secret:\/\/[A-Za-z0-9-]+/g, securityRedaction)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${securityRedaction}`);
  for (const secret of sensitiveValues) {
    if (secret.length > 0) result = result.split(secret).join(securityRedaction);
  }
  // Keep the option name while removing values passed through common CLI/config forms.
  return result.replace(
    /((?:^|[\s"'&|;])(?:--?|\/)?(?:authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|password|passwd|secret|cookie|credential|private[-_]?key)(?:=|\s+))("[^"]*"|'[^']*'|[^\s,;&|]+)/gi,
    `$1${securityRedaction}`
  );
}

export function redactSecurityResource(
  resource: ResourceSelector | undefined,
  sensitiveValues: readonly string[] = []
): ResourceSelector | undefined {
  if (!resource) return undefined;
  if (resource.kind === "secret") {
    return { ...resource, reference: resource.reference ? fingerprint(resource.reference) : undefined };
  }
  if (resource.kind === "command") {
    return {
      ...resource,
      executable: redactSecurityText(resource.executable, sensitiveValues),
      arguments: resource.arguments?.map((arg) => redactSecurityText(arg, sensitiveValues))
    };
  }
  if (resource.kind === "network") {
    return { ...resource, host: redactSecurityText(resource.host, sensitiveValues) };
  }
  if (resource.kind === "generic") return { ...resource, value: redactSecurityText(resource.value, sensitiveValues) };
  return resource;
}

function fingerprint(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex").slice(0, 16)}`;
}

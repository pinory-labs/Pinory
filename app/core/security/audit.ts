import { appendFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import type { ResourceSelector, SecurityAuditEvent, SecurityAuditSink } from "./types.ts";

export const securityRedaction = "[REDACTED]";

export function createJsonlAuditSink(filePath: string): SecurityAuditSink {
  let directoryReady = false;
  return (event) => {
    if (!directoryReady) {
      mkdirSync(dirname(filePath), { recursive: true });
      directoryReady = true;
    }
    const safeEvent = redactAuditEvent(event);
    const line = `${JSON.stringify(safeEvent)}\n`;
    try {
      appendFileSync(filePath, line, { encoding: "utf8", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Recover if an external cleanup removed the directory while running.
      mkdirSync(dirname(filePath), { recursive: true });
      appendFileSync(filePath, line, { encoding: "utf8", mode: 0o600 });
    }
  };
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
    .replace(/piagentui-secret:\/\/[A-Za-z0-9-]+/g, securityRedaction)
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

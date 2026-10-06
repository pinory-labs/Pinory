import { appendFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { hostStateDir } from "./paths.ts";
import type { ExecutionDecision, ExecutionRequest } from "./execution-policy.ts";
import { redactSecurityText } from "./security/audit.ts";

export type ExecutionAuditEntry = {
  request: ExecutionRequest;
  decision: ExecutionDecision;
};

const auditDir = join(hostStateDir, "audit");
const auditFile = join(auditDir, "execution.jsonl");

export function recordExecutionAudit(entry: ExecutionAuditEntry): void {
  try {
    mkdirSync(auditDir, { recursive: true });
    const request = entry.request;
    const safeEntry = {
      at: new Date().toISOString(),
      projectDir: request.projectDir,
      source: request.source,
      capability: request.capability,
      operation: request.operation,
      resource: request.resource ? redactSecurityText(request.resource) : undefined,
      networkHost: request.networkHost ? redactSecurityText(request.networkHost) : undefined,
      background: request.background === true,
      usesSecret: request.usesSecret === true,
      commandFingerprint: request.command
        ? createHash("sha256").update(request.command).digest("hex").slice(0, 16)
        : undefined,
      decision: entry.decision
    };
    appendFileSync(auditFile, `${JSON.stringify(safeEntry)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch {
    // Audit failures must never turn a permitted operation into an outage.
  }
}

export function executionAuditPath(): string {
  return auditFile;
}

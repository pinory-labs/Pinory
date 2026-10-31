import { appendFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { projectSecurityDir } from "./paths.ts";
import type { ExecutionDecision, ExecutionRequest } from "./execution-policy.ts";
import { redactSecurityText } from "./security/audit.ts";

export type ExecutionAuditEntry = {
  request: ExecutionRequest;
  decision: ExecutionDecision;
};

export function recordExecutionAudit(entry: ExecutionAuditEntry): void {
  try {
    const auditDir = projectSecurityDir(entry.request.projectDir);
    const auditFile = join(auditDir, "execution-audit.jsonl");
    mkdirSync(auditDir, { recursive: true });
    const request = entry.request;
    const safeEntry = {
      at: new Date().toISOString(),
      projectDir: request.projectDir,
      source: request.source,
      capability: request.capability,
      operation: request.operation,
      extension: request.extensionId ? { kind: request.extensionKind, id: request.extensionId } : undefined,
      cwd: request.constraints?.cwd ? redactSecurityText(request.constraints.cwd) : undefined,
      allowedRoots: entry.decision.effect === "deny" ? request.constraints?.roots?.slice(0, 8).map(root => redactSecurityText(root)) : undefined,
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

export function executionAuditPath(projectDir: string): string {
  return join(projectSecurityDir(projectDir), "execution-audit.jsonl");
}

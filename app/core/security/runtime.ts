import { createHash } from "node:crypto";
import { join } from "node:path";
import { hostStateDir } from "../paths.ts";
import { createJsonlAuditSink } from "./audit.ts";
import { ApprovalQueue } from "./approval.ts";
import { CapabilityBroker } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { createJsonGrantStore } from "./store.ts";
import type { ProjectRuntimeSettings } from "../project-settings.ts";

export type SecurityRuntime = {
  broker: CapabilityBroker;
  approvals: ApprovalQueue;
};

const runtimes = new Map<string, SecurityRuntime>();

export function getSecurityRuntime(projectDir: string, settings?: ProjectRuntimeSettings): SecurityRuntime {
  const key = process.platform === "win32" ? projectDir.toLowerCase() : projectDir;
  const existing = runtimes.get(key);
  // Looking up a queue (including UI polling) must not reset the policy used
  // to authorize its pending operations. Execution entrypoints install policy.
  if (existing) return existing;
  const policy = createDefaultSecurityPolicy(settings?.directoryRestriction === "project" ? [projectDir] : []);
  const fingerprint = createHash("sha256").update(projectDir).digest("hex").slice(0, 24);
  const securityDir = join(hostStateDir, "security", "projects");
  const broker = new CapabilityBroker({
    policy,
    grantStore: createJsonGrantStore(join(securityDir, `${fingerprint}.grants.json`)),
    audit: createJsonlAuditSink(join(securityDir, `${fingerprint}.audit.jsonl`))
  });
  const runtime = { broker, approvals: new ApprovalQueue(broker) };
  runtimes.set(key, runtime);
  return runtime;
}

export function clearSecurityRuntime(projectDir?: string): void {
  if (projectDir === undefined) runtimes.clear();
  else runtimes.delete(process.platform === "win32" ? projectDir.toLowerCase() : projectDir);
}

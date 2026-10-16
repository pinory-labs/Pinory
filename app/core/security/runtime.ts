import { createHash } from "node:crypto";
import { join } from "node:path";
import { hostStateDir } from "../paths.ts";
import { createJsonlAuditSink } from "./audit.ts";
import { ApprovalQueue } from "./approval.ts";
import { CapabilityBroker } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { createJsonGrantStore } from "./store.ts";
import type { ProjectRuntimeSettings } from "../project-settings.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";

export type SecurityRuntime = {
  broker: CapabilityBroker;
  approvals: ApprovalQueue;
};

const runtimes = new Map<string, SecurityRuntime>();

export function getSecurityRuntime(projectDir: string, settings?: ProjectRuntimeSettings): SecurityRuntime {
  const key = process.platform === "win32" ? projectDir.toLowerCase() : projectDir;
  const existing = runtimes.get(key);
  const runtimeSettings = settings ?? readProjectRuntimeSettings(projectDir);
  const policy = createProjectSecurityPolicy(projectDir, runtimeSettings);
  if (existing) {
    existing.approvals.setDefaultTimeout(runtimeSettings.approvalTimeoutMs);
    if (JSON.stringify(existing.broker.getPolicy()) !== JSON.stringify(policy)) {
      existing.broker.setPolicy(policy);
      existing.approvals.recheck(policy.approvalMode !== "off");
    }
    return existing;
  }
  const fingerprint = createHash("sha256").update(projectDir).digest("hex").slice(0, 24);
  const securityDir = join(hostStateDir, "security", "projects");
  const broker = new CapabilityBroker({
    policy,
    grantStore: createJsonGrantStore(join(securityDir, `${fingerprint}.grants.json`)),
    audit: createJsonlAuditSink(join(securityDir, `${fingerprint}.audit.jsonl`))
  });
  const runtime = { broker, approvals: new ApprovalQueue(broker, runtimeSettings.approvalTimeoutMs) };
  runtimes.set(key, runtime);
  return runtime;
}

export function createProjectSecurityPolicy(projectDir: string, settings: ProjectRuntimeSettings) {
  const policy = createDefaultSecurityPolicy(settings.directoryRestriction === "project" || settings.executionProfile === "isolated-strict" ? [projectDir] : []);
  policy.approvalMode = settings.approvalMode;
  for (const capability of ["process.exec", "fs.write", "mcp.connect", "mcp.invoke", "plugin.load", "app.load", "browser.control", "codemode.run"] as const) {
    policy.defaults[capability] = settings.approvalMode === "manual" ? "ask" : "allow";
  }
  if (settings.executionProfile === "isolated-strict") policy.runner = { ...policy.runner, defaultBackend: "isolated-strict" };
  return policy;
}

export function clearSecurityRuntime(projectDir?: string): void {
  if (projectDir === undefined) runtimes.clear();
  else runtimes.delete(process.platform === "win32" ? projectDir.toLowerCase() : projectDir);
}

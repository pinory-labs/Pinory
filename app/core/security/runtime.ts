import { join } from "node:path";
import { agentDir, projectSecurityDir, resourcesDir } from "../paths.ts";
import { createJsonlAuditSink } from "./audit.ts";
import { ApprovalQueue } from "./approval.ts";
import { CapabilityBroker } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { createJsonGrantStore } from "./store.ts";
import type { ProjectRuntimeSettings } from "../project-settings.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { projectBusinessRoots } from "../workspace-access.ts";
import { readSourcePermissions } from "./source-permissions.ts";
import { recordPermissionUsage } from "./permission-usage.ts";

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
  const securityDir = projectSecurityDir(projectDir);
  const audit=createJsonlAuditSink(join(securityDir, "security-audit.jsonl"));
  const broker = new CapabilityBroker({
    policy,
    grantStore: createJsonGrantStore(join(securityDir, "grants.json")),
    audit: event => { audit(event);recordPermissionUsage(projectDir,event); }
  });
  const runtime = { broker, approvals: new ApprovalQueue(broker, runtimeSettings.approvalTimeoutMs, join(securityDir, "deferred-approvals.json")) };
  runtimes.set(key, runtime);
  return runtime;
}

export function createProjectSecurityPolicy(projectDir: string, settings: ProjectRuntimeSettings) {
  const policy = createDefaultSecurityPolicy(settings.executionMode === "project-isolated" ? [...projectBusinessRoots(projectDir), agentDir, resourcesDir] : []);
  policy.approvalMode = settings.approvalMode;
  policy.sourcePermissions = readSourcePermissions(projectDir);
  for (const capability of ["process.exec", "fs.write", "mcp.connect", "mcp.invoke", "plugin.load", "app.load", "browser.control", "codemode.run"] as const) {
    policy.defaults[capability] = settings.approvalMode === "manual" ? "ask" : "allow";
  }
  if (settings.executionMode === "project-isolated") policy.runner = { ...policy.runner, defaultBackend: "isolated-strict" };
  return policy;
}

export function clearSecurityRuntime(projectDir?: string): void {
  if (projectDir === undefined) runtimes.clear();
  else runtimes.delete(process.platform === "win32" ? projectDir.toLowerCase() : projectDir);
}

import { join } from "node:path";
import { agentDir, hostStateDir, resourcesDir } from "../paths.ts";
import { createJsonlAuditSink } from "./audit.ts";
import { ApprovalDecisionError, ApprovalQueue } from "./approval.ts";
import { CapabilityBroker } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { controlPlane } from "../control-plane/index.ts";
import { projectGrantStore } from "../control-plane/grants.ts";
import type { SecurityGrant, SecurityGrantStore } from "./types.ts";
import type { ProjectRuntimeSettings } from "../project-settings.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { projectBusinessRoots } from "../workspace-access.ts";
import { readSourcePermissions } from "./source-permissions.ts";
import { recordPermissionUsage } from "./permission-usage.ts";
import { hostDeferredApprovalStore } from "../control-plane/security.ts";
import { pathKey } from "../path-utils.ts";
import { securityFingerprint } from "./resources.ts";
import { findExtensionBinding } from "../extension-index.ts";

export type SecurityRuntime = {
  broker: CapabilityBroker;
  approvals: ApprovalQueue;
};

const runtimes = new Map<string, SecurityRuntime>();
const transientGrants = new Map<string, SecurityGrant[]>();
let removeAutomaticCredential: ((id: string) => Promise<void>) | undefined;

export function configureAutomaticCredentialRevocation(remove: typeof removeAutomaticCredential) {
  removeAutomaticCredential = remove;
}

function grantStore(projectDir: string, key: string): SecurityGrantStore {
  const { projects, database } = controlPlane(), project = projects.findByPath(projectDir);
  if (project) return projectGrantStore(database, project.id);
  return { load: () => structuredClone(transientGrants.get(key) ?? []),
    save: grants => { transientGrants.set(key, structuredClone(grants)); } };
}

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
  const securityDir = join(hostStateDir, "security", securityFingerprint(pathKey(projectDir)).slice(0, 32));
  const audit=createJsonlAuditSink(join(securityDir, "security-audit.jsonl"));
  const broker = new CapabilityBroker({
    policy,
    grantStore: grantStore(projectDir, key),
    audit: event => { audit(event);recordPermissionUsage(projectDir,event); }
  });
  broker.onGrantRevoked(grant => {
    if (grant.automaticSecretAgentId) void removeAutomaticCredential?.(grant.id).catch(() => {});
  });
  const runtime = { broker, approvals: new ApprovalQueue(broker, runtimeSettings.approvalTimeoutMs, hostDeferredApprovalStore(projectDir), {
    capture: request => request.principal.chain.flatMap(ref => {
      if (ref.kind !== "app" && ref.kind !== "plugin") return [];
      const binding = findExtensionBinding({ cwd: projectDir, agentDir, kind: ref.kind, id: ref.id });
      if (!binding || binding.resource.error || ref.version && ref.version !== binding.resource.manifest.version)
        throw new Error("后台审批来源已停用、卸载或替换，请重新运行任务");
      return [{ kind: ref.kind, id: ref.id, path: pathKey(binding.resource.path), revision: binding.revision }];
    }),
    validate: row => {
      const project = controlPlane().projects.findByPath(projectDir);
      if (pathKey(row.request.principal.projectPath ?? "") !== pathKey(projectDir)
        || row.request.principal.projectId !== (project?.id ?? projectDir)) throw new ApprovalDecisionError("后台审批的项目身份已失效");
      // Reuse declared-file revisions at enqueue/approval, never on ordinary queue polling.
      for (const source of row.sources) {
        const binding = findExtensionBinding({ cwd: projectDir, agentDir, kind: source.kind, id: source.id });
        if (!binding || binding.resource.error || pathKey(binding.resource.path) !== source.path || binding.revision !== source.revision)
          throw new ApprovalDecisionError("后台审批来源已停用、卸载或替换，请重新运行任务");
      }
    }
  }) };
  runtimes.set(key, runtime);
  return runtime;
}

export function createProjectSecurityPolicy(projectDir: string, settings: ProjectRuntimeSettings) {
  const policy = createDefaultSecurityPolicy(settings.executionMode === "project-isolated" ? [...projectBusinessRoots(projectDir), agentDir, resourcesDir] : []);
  policy.approvalMode = settings.approvalMode;
  policy.sourcePermissions = readSourcePermissions(projectDir);
  for (const capability of ["process.exec", "process.signal", "fs.write", "mcp.connect", "mcp.invoke", "plugin.load", "app.load", "browser.control", "codemode.run"] as const) {
    policy.defaults[capability] = settings.approvalMode === "manual" ? "ask" : "allow";
  }
  if (settings.executionMode === "project-isolated") policy.runner = { ...policy.runner, defaultBackend: "isolated-strict" };
  return policy;
}

export function clearSecurityRuntime(projectDir?: string): void {
  if (projectDir === undefined) {
    for (const runtime of runtimes.values()) runtime.approvals.dispose();
    runtimes.clear();
  } else {
    const key = process.platform === "win32" ? projectDir.toLowerCase() : projectDir;
    runtimes.get(key)?.approvals.dispose();
    runtimes.delete(key);
  }
}

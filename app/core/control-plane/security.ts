import { controlPlane } from "./index.ts";
import { pathKey } from "../path-utils.ts";
import type { ApprovalMode } from "../../shared/permission-categories.ts";
import type { DeferredApproval, DeferredApprovalStore } from "../security/approval.ts";

type ApprovalPolicy = { approvalMode: ApprovalMode; approvalTimeoutMs: number };
// Unregistered test/execution contexts have no durable host project identity.
const transientPolicies = new Map<string, ApprovalPolicy>();
const transientDeferred = new Map<string, DeferredApproval[]>();

export function readHostApprovalPolicy(projectDir: string): ApprovalPolicy | undefined {
  const { projects, database } = controlPlane(), project = projects.findByPath(projectDir);
  if (!project) return transientPolicies.get(pathKey(projectDir));
  const row = database.sql.prepare("SELECT mode,timeout_ms FROM project_approval_policy WHERE project_id=?").get(project.id);
  return row ? { approvalMode: row.mode as ApprovalMode, approvalTimeoutMs: Number(row.timeout_ms) } : undefined;
}

export function writeHostApprovalPolicy(projectDir: string, policy: ApprovalPolicy): void {
  const { projects, database } = controlPlane(), project = projects.findByPath(projectDir);
  if (!project) { transientPolicies.set(pathKey(projectDir), { ...policy }); return; }
  database.sql.prepare("INSERT INTO project_approval_policy VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET mode=excluded.mode,timeout_ms=excluded.timeout_ms")
    .run(project.id, policy.approvalMode, policy.approvalTimeoutMs);
  database.audit("approval.policy.update", project.id);
}

/** Register an already configured transient project without consulting project files. */
export function adoptHostApprovalPolicy(projectDir: string): void {
  const key = pathKey(projectDir), policy = transientPolicies.get(key);
  if (policy) { writeHostApprovalPolicy(projectDir, policy); transientPolicies.delete(key); }
}

/** Loaded once per runtime. Listing/ordinary authorization never rereads a project file or SQLite queue. */
export function hostDeferredApprovalStore(projectDir: string): DeferredApprovalStore {
  const { projects, database } = controlPlane(), project = projects.findByPath(projectDir), key = pathKey(projectDir);
  if (!project) return {
    load: () => structuredClone(transientDeferred.get(key) ?? []),
    save: rows => { if (rows.length) transientDeferred.set(key, structuredClone(rows)); else transientDeferred.delete(key); }
  };
  const read = database.sql.prepare("SELECT value FROM deferred_approvals WHERE project_id=? ORDER BY id");
  const remove = database.sql.prepare("DELETE FROM deferred_approvals WHERE project_id=?");
  const insert = database.sql.prepare("INSERT INTO deferred_approvals VALUES (?,?,?)");
  return {
    load: () => read.all(project.id).map(row => JSON.parse(String(row.value)) as DeferredApproval),
    save: rows => database.transaction(() => {
      remove.run(project.id);
      for (const row of rows) insert.run(project.id, row.id, JSON.stringify(row));
    })
  };
}

import { evaluateExecutionRequest, resolveExecutionContext, type ExecutionRequest } from "../execution-policy.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import { evaluateCapabilityRequest } from "./policy.ts";
import type { AuthorizedExecution } from "./runner.ts";
import { getSecurityRuntime } from "./runtime.ts";

/** Recheck a granted operation without consuming a second approval or opening a new prompt. */
export function liveExecutionPermission(request: ExecutionRequest, approval: AuthorizedExecution): () => boolean {
  const once = approval.result.snapshot.grants.filter(grant => grant.scope === "once" && approval.result.matchedRuleIds.includes(grant.id));
  return () => {
    request.signal?.throwIfAborted();
    const settings = readProjectRuntimeSettings(request.projectDir);
    const current = evaluateExecutionRequest(resolveExecutionContext(request, settings), settings);
    if (current.effect === "deny") return false;
    const broker = getSecurityRuntime(request.projectDir, settings).broker;
    return evaluateCapabilityRequest(approval.request, {
      policy: broker.getPolicy(), grants: [...broker.listGrants(), ...once],
    }).effect === "allow";
  };
}

// Existing file-transfer callers use the same live authorization check.
export const fileTransferPermission = liveExecutionPermission;

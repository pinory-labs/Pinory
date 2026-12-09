import { CapabilityBroker } from "./broker.ts";
import { createProjectPrincipal } from "./project-principal.ts";
import { createApprovalGrant } from "./approval.ts";
import { getSecurityRuntime } from "./runtime.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import type { SecretAuthorization, SecretBrokerPendingRequest, SecretBrokerRuntime } from "../secret-broker.ts";
import type { CapabilityRequest } from "./types.ts";
import { extensionPermission } from "../../shared/permission-settings.ts";
import { setPermissionSetting } from "./permission-settings.ts";
import { securityFingerprint } from "./resources.ts";

function requestFor(runtime: SecretBrokerRuntime, pending: SecretBrokerPendingRequest): CapabilityRequest {
  return {
    capability: "secret.use",
    operation: pending.action,
    approvalRequired: true,
    resource: { kind: "secret", provider: pending.secretRef.provider, reference: pending.secretRef.id, field: pending.field, origin: pending.origin,
      ...(pending.credentialAction ? { operationBinding: securityFingerprint(pending.credentialAction) } : {}) },
    principal: createProjectPrincipal(runtime.projectPath, {
      requestId: pending.id,
      agentId: runtime.agentId,
      sessionId: runtime.sessionId,
      taskId: pending.taskId,
      chain: runtime.chain ?? [{ kind: "plugin", id: runtime.pluginId }]
    })
  };
}

/** Credential grants bind the account, action, field and optional destination. */
type SecretSecurity = { broker: CapabilityBroker; recheck?: () => void; promptAllowed?: boolean };

function createSecretAuthorization(securityFor: (runtime: SecretBrokerRuntime) => SecretSecurity): SecretAuthorization {
  function evaluate(runtime: SecretBrokerRuntime, pending: SecretBrokerPendingRequest) {
    const security = securityFor(runtime);
    const result = security.broker.authorize(requestFor(runtime, pending));
    const effect = result.effect === "ask" && security.promptAllowed === false ? "deny" : result.effect;
    return { result, effect } as const;
  }
  return {
    evaluate: (runtime, pending) => evaluate(runtime, pending).effect,
    approve(runtime, pending, scope, automaticId) {
      const request = requestFor(runtime, pending);
      const security = securityFor(runtime);
      if (automaticId && (scope !== "project" || !runtime.agentId))
        throw new Error("自动使用必须绑定来源 Agent 和长期审批");
      security.broker.addGrant({ ...createApprovalGrant(request, scope),
        ...(automaticId ? { id: automaticId, automaticSecretAgentId: runtime.agentId } : {}),
        ...(automaticId && pending.credentialAction ? { credentialAction: { definition: pending.credentialAction, secretRef: pending.secretRef } } : {}) });
      const result = security.broker.authorize(request);
      security.recheck?.();
      if (result.effect !== "allow") throw new Error(result.reason);
    },
    evaluateAutomatic(runtime, pending) {
      const { result, effect } = evaluate(runtime, pending);
      if (!runtime.agentId || effect !== "allow") return { effect, grants: [] };
      const matched = new Set(result.matchedRuleIds);
      const grants = result.snapshot.grants.filter(grant => grant.capability === "secret.use" && grant.effect === "allow" &&
        grant.scope === "project" && grant.automaticSecretAgentId === runtime.agentId &&
        grant.resourceFingerprint && grant.principalFingerprint && matched.has(grant.id)).map(grant => grant.id).reverse();
      return { effect, grants };
    },
    revokeAutomatic(runtime, id) {
      securityFor(runtime).broker.revokeGrant(id);
    },
    approvedActions(runtime, name) {
      return securityFor(runtime).broker.listGrants().filter(grant => !grant.revokedAt &&
        (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now()) && grant.automaticSecretAgentId === runtime.agentId &&
        grant.credentialAction && (!name || grant.credentialAction.definition.name === name))
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
        .flatMap(grant => grant.credentialAction ? [{ id: grant.id, ...grant.credentialAction }] : []);
    },
  };
}

/** Standalone brokers use the same category model, without project persistence. */
export function createMemorySecretAuthorization(): SecretAuthorization {
  const brokers = new Map<string, CapabilityBroker>();
  return createSecretAuthorization(runtime => {
    let broker = brokers.get(runtime.projectPath);
    if (!broker) {
      broker = new CapabilityBroker();
      brokers.set(runtime.projectPath, broker);
    }
    return { broker };
  });
}

/** Production credentials share the project's capability broker and saved grants. */
export const projectSecretAuthorization: SecretAuthorization = {...createSecretAuthorization(runtime => {
  const settings = readProjectRuntimeSettings(runtime.projectPath);
  const security = getSecurityRuntime(runtime.projectPath, settings);
  return {
    broker: security.broker,
    recheck: () => security.approvals.recheck(settings.approvalMode !== "off"),
    promptAllowed: settings.approvalMode !== "off"
  };
}),setPermission(runtime,pending,allowed){
  const permission=extensionPermission(requestFor(runtime,pending));
  if(!permission)throw new Error('此请求不支持应用权限开关');
  if (!allowed) { setPermissionSetting(runtime.projectPath,permission.source,permission.setting,false); return; }
  projectSecretAuthorization.approve(runtime,pending,"project");
}};

import { CapabilityBroker } from "./broker.ts";
import { createProjectPrincipal } from "./project-principal.ts";
import { createApprovalGrant } from "./approval.ts";
import { getSecurityRuntime } from "./runtime.ts";
import { readProjectRuntimeSettings } from "../project-settings.ts";
import type { SecretAuthorization, SecretBrokerPendingRequest, SecretBrokerRuntime } from "../secret-broker.ts";
import type { CapabilityRequest } from "./types.ts";
import { extensionPermission } from "../../shared/permission-settings.ts";
import { setPermissionSetting } from "./permission-settings.ts";

function requestFor(runtime: SecretBrokerRuntime, pending: SecretBrokerPendingRequest): CapabilityRequest {
  return {
    capability: "secret.use",
    operation: pending.action,
    approvalRequired: true,
    resource: { kind: "secret", provider: pending.secretRef.provider, reference: pending.secretRef.id, field: pending.field, origin: pending.origin },
    principal: createProjectPrincipal(runtime.projectPath, {
      requestId: pending.id,
      sessionId: runtime.sessionId,
      taskId: pending.taskId,
      chain: runtime.chain ?? [{ kind: "plugin", id: runtime.pluginId }]
    })
  };
}

/** Credential grants bind the account, action, field and optional destination. */
type SecretSecurity = { broker: CapabilityBroker; recheck?: () => void; promptAllowed?: boolean };

function createSecretAuthorization(securityFor: (runtime: SecretBrokerRuntime) => SecretSecurity): SecretAuthorization {
  return {
    evaluate(runtime, pending) {
      const security = securityFor(runtime);
      const result = security.broker.authorize(requestFor(runtime, pending));
      return result.effect === "ask" && security.promptAllowed === false ? "deny" : result.effect;
    },
    approve(runtime, pending, scope) {
      const request = requestFor(runtime, pending);
      const security = securityFor(runtime);
      security.broker.addGrant(createApprovalGrant(request, scope));
      const result = security.broker.authorize(request);
      security.recheck?.();
      if (result.effect !== "allow") throw new Error(result.reason);
    }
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

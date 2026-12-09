import { randomUUID } from "node:crypto";
import { currentRequestIdentity } from "../request-identity.ts";
import { evaluateCapabilityRequest, createDefaultSecurityPolicy } from "./policy.ts";
import { redactSecurityResource, redactSecurityText } from "./audit.ts";
import type {
  AuthorizationResult,
  CapabilityRequest,
  PrincipalContext,
  SecurityAuditEvent,
  SecurityAuditSink,
  SecurityGrant,
  SecurityPolicy,
  SecurityGrantStore
} from "./types.ts";

export class SecurityAuthorizationError extends Error {
  readonly result: AuthorizationResult;
  readonly request: CapabilityRequest;

  constructor(result: AuthorizationResult, request: CapabilityRequest) {
    super(result.effect === "ask" ? `需要用户审批：${result.reason}` : `权限被拒绝：${result.reason}`);
    this.name = result.effect === "ask" ? "SecurityApprovalRequiredError" : "SecurityDeniedError";
    this.result = result;
    this.request = request;
  }
}

export class CapabilityBroker {
  private readonly grants = new Map<string, SecurityGrant>();
  private policy: SecurityPolicy;
  private readonly audit?: SecurityAuditSink;
  private readonly grantStore?: SecurityGrantStore;
  private readonly revocationListeners = new Set<(grant: SecurityGrant) => void>();

  onGrantRevoked(listener: (grant: SecurityGrant) => void): () => void {
    this.revocationListeners.add(listener);
    return () => this.revocationListeners.delete(listener);
  }

  constructor(options: { policy?: SecurityPolicy; audit?: SecurityAuditSink; grants?: SecurityGrant[]; grantStore?: SecurityGrantStore } = {}) {
    this.policy = options.policy ?? createDefaultSecurityPolicy();
    this.audit = options.audit;
    this.grantStore = options.grantStore;
    const restored = options.grantStore?.load().filter(isPersistentGrant) ?? [];
    for (const grant of options.grants ?? restored) this.grants.set(grant.id, grant);
  }

  setPolicy(policy: SecurityPolicy): void {
    this.policy = structuredClone(policy);
  }

  getPolicy(): SecurityPolicy {
    return structuredClone(this.policy);
  }

  addGrant(grant: Omit<SecurityGrant, "id" | "createdAt"> & Partial<Pick<SecurityGrant, "id" | "createdAt">>): SecurityGrant {
    const stored: SecurityGrant = {
      ...grant,
      id: grant.id ?? randomUUID(),
      createdAt: grant.createdAt ?? new Date().toISOString()
    };
    if (isPersistentGrant(stored)) this.persistGrants([...this.grants.values()].filter(item => item.id !== stored.id).concat(stored));
    this.grants.set(stored.id, stored);
    return structuredClone(stored);
  }

  revokeGrant(id: string, reason = "用户撤销授权"): boolean {
    const grant = this.grants.get(id);
    if (!grant || grant.revokedAt) return false;
    const revoked = { ...grant, revokedAt: new Date().toISOString() };
    if (isPersistentGrant(grant)) this.persistGrants([...this.grants.values()].map(item => item.id === id ? revoked : item));
    this.grants.set(id, revoked);
    this.record({
      type: "revoked",
      requestId: randomUUID(),
      principal: grantPrincipal(grant),
      capability: grant.capability,
      operation: "grant.revoke",
      reason,
      grantId: id
    });
    for (const listener of this.revocationListeners) listener(structuredClone(revoked));
    return true;
  }

  authorize(request: CapabilityRequest): AuthorizationResult {
    return this.evaluate(request);
  }

  /** An interactive approval must not create a grant that survives its own decision. */
  approveOnce(request: CapabilityRequest, grant: Omit<SecurityGrant, "id" | "createdAt">): AuthorizationResult {
    if (grant.scope !== "once" || grant.requestId !== request.principal.requestId)
      throw new Error("本次审批与当前请求不一致");
    return this.evaluate(request, { ...grant, id: randomUUID(), createdAt: new Date().toISOString() });
  }

  private evaluate(request: CapabilityRequest, approval?: SecurityGrant): AuthorizationResult {
    this.record({
      type: "requested",
      requestId: request.principal.requestId,
      parentRequestId: request.parentRequestId,
      principal: request.principal,
      capability: request.capability,
      operation: request.operation,
      resource: redactSecurityResource(request.resource, request.sensitiveValues),
      reason: request.reason
    });
    const grants = [...this.grants.values()];
    if (approval) grants.push(approval);
    const result = evaluateCapabilityRequest(request, { policy: this.policy, grants });
    if (result.effect === "allow") {
      for (const grant of this.grants.values()) {
        if (grant.scope === "once" && result.matchedRuleIds.includes(grant.id)) this.grants.delete(grant.id);
      }
    }
    this.record({
      type: result.effect === "allow" ? "approved" : result.effect === "ask" ? "evaluated" : "denied",
      requestId: request.principal.requestId,
      parentRequestId: request.parentRequestId,
      principal: request.principal,
      capability: request.capability,
      operation: request.operation,
      resource: redactSecurityResource(request.resource, request.sensitiveValues),
      effect: result.effect,
      reason: result.reason,
      policyVersion: result.snapshot.policyVersion
    });
    return result;
  }

  assert(request: CapabilityRequest): AuthorizationResult {
    const result = this.authorize(request);
    if (result.effect !== "allow") throw new SecurityAuthorizationError(result, request);
    return result;
  }

  require(request: Omit<CapabilityRequest, "principal"> & { principal?: PrincipalContext }): AuthorizationResult {
    return this.assert({
      ...request,
      principal: request.principal ?? createSystemPrincipal()
    });
  }

  record(event: Omit<SecurityAuditEvent, "id" | "at">): void {
    if (!this.audit) return;
    try {
      const resource = redactSecurityResource(event.resource);
      this.audit?.({
        ...event,
        resource,
        reason: event.reason ? redactSecurityText(event.reason) : event.reason,
        id: randomUUID(),
        at: new Date().toISOString()
      });
    } catch {
      // Audit sinks must not turn a denied or approved decision into an outage.
    }
  }

  listGrants(): SecurityGrant[] {
    return [...this.grants.values()].map((grant) => structuredClone(grant));
  }

  private persistGrants(grants: SecurityGrant[]): void {
    this.grantStore?.save(grants.filter(isPersistentGrant).map(grant => structuredClone(grant)));
  }
}

function isPersistentGrant(grant: SecurityGrant): boolean {
  return grant.scope === "project" || grant.scope === "installation" || grant.scope === "permanent";
}

export function createSystemPrincipal(overrides: Partial<PrincipalContext> = {}): PrincipalContext {
  const now = new Date().toISOString();
  const identity = currentRequestIdentity();
  const runtime = { kind: "runtime" as const, id: "pinory-runtime", label: "Pinory Runtime" };
  return {
    requestId: randomUUID(),
    root: runtime,
    chain: [runtime],
    createdAt: now,
    ...overrides,
    ...(identity ? { instanceId: identity.instanceId, userId: identity.userId, ownerSessionId: identity.ownerSessionId } : {})
  };
}

function grantPrincipal(grant: SecurityGrant): PrincipalContext {
  return createSystemPrincipal({ chain: [{ kind: "user", id: grant.principalId }] });
}

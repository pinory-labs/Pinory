import { randomUUID } from "node:crypto";
import { CapabilityBroker } from "./broker.ts";
import { redactSecurityResource, redactSecurityText } from "./audit.ts";
import type { AuthorizationResult, CapabilityRequest, GrantScope, SecurityGrant } from "./types.ts";
import { grantResource, principalFingerprint, resourceFingerprint, securityFingerprint } from "./resources.ts";

export type ApprovalRequest = {
  id: string;
  request: CapabilityRequest;
  createdAt: string;
  expiresAt: string;
  decisionReason: string;
  resolve: (result: AuthorizationResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  key: string;
  abortCleanup?: () => void;
};

export class ApprovalQueue {
  private readonly pending = new Map<string, ApprovalRequest>();
  private readonly broker: CapabilityBroker;
  private readonly defaultTimeoutMs: number;
  private readonly byKey = new Map<string, string>();

  constructor(broker: CapabilityBroker, defaultTimeoutMs = 60_000) {
    this.broker = broker;
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  list(): Array<Pick<ApprovalRequest, "id" | "request" | "createdAt" | "expiresAt" | "decisionReason">> {
    return [...this.pending.values()].map(({ id, request, createdAt, expiresAt, decisionReason }) => ({
      id, request: sanitizeRequest(request), createdAt, expiresAt,
      decisionReason: redactSecurityText(decisionReason, request.sensitiveValues)
    }));
  }

  request(request: CapabilityRequest, timeoutMs = this.defaultTimeoutMs, signal?: AbortSignal, promptAllowed = true): Promise<AuthorizationResult> {
    const initial = this.broker.authorize(request);
    if (initial.effect !== "ask") return Promise.resolve(initial);
    if (!promptAllowed) {
      const reason = "已设置不等待确认：此操作需要授权，但没有匹配的已保存授权";
      this.broker.record({ type: "denied", requestId: request.principal.requestId,
        parentRequestId: request.parentRequestId, principal: request.principal,
        capability: request.capability, operation: request.operation, resource: redactSecurityResource(request.resource, request.sensitiveValues),
        effect: "deny", reason });
      return Promise.resolve({ ...initial, effect: "deny", reason });
    }
    if (signal?.aborted) return Promise.reject(new Error("权限审批已取消"));
    const key = approvalKey(request);
    const existingId = this.byKey.get(key);
    const existing = existingId ? this.pending.get(existingId) : undefined;
    if (existing) return attachWaiter(existing, signal);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + timeoutMs).toISOString();
    return new Promise<AuthorizationResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        this.byKey.delete(key);
        pending.abortCleanup?.();
        this.broker.record({
          type: "cancelled",
          requestId: pending.request.principal.requestId,
          parentRequestId: pending.request.parentRequestId,
          principal: pending.request.principal,
          capability: pending.request.capability,
          operation: pending.request.operation,
          resource: pending.request.resource,
          reason: "权限审批超时"
        });
        pending.reject(new Error("权限审批超时"));
      }, timeoutMs);
      const abortHandler = () => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        this.byKey.delete(key);
        clearTimeout(pending.timer);
        pending.abortCleanup?.();
        this.broker.record({
          type: "cancelled",
          requestId: pending.request.principal.requestId,
          parentRequestId: pending.request.parentRequestId,
          principal: pending.request.principal,
          capability: pending.request.capability,
          operation: pending.request.operation,
          resource: pending.request.resource,
          reason: "调用已取消"
        });
        pending.reject(new Error("权限审批已取消"));
      };
      if (signal) signal.addEventListener("abort", abortHandler, { once: true });
      this.pending.set(id, {
        id, request, createdAt, expiresAt, decisionReason: initial.reason, timer, resolve, reject, key,
        abortCleanup: signal ? () => signal.removeEventListener("abort", abortHandler) : undefined
      });
      this.byKey.set(key, id);
    });
  }

  approve(id: string, scope: GrantScope = "once", reason = "用户批准"): AuthorizationResult {
    const pending = this.take(id);
    const request = pending.request;
    const grant: Omit<SecurityGrant, "id" | "createdAt"> = {
      effect: "allow",
      sourcePluginId: request.principal.chain.find(p => p.kind === "plugin")?.id,
      scope,
      capability: request.capability,
      principalId: request.principal.chain[0]?.id ?? "*",
      requestId: scope === "once" ? request.principal.requestId : undefined,
      projectId: scope === "project" ? request.principal.projectId : undefined,
      sessionId: scope === "session" ? request.principal.sessionId : undefined,
      taskId: scope === "task" ? request.principal.taskId : undefined,
      resourceKind: request.resource?.kind,
      resourcePattern: request.resource ? resourcePattern(request, scope) : undefined,
      operation: request.operation,
      resourceFingerprint: resourceFingerprint(request, scope),
      principalFingerprint: principalFingerprint(request),
      reason
    };
    this.broker.addGrant(grant);
    const result = this.broker.authorize(request);
    pending.resolve(result);
    return result;
  }

  deny(id: string, reason = "用户拒绝"): void {
    const pending = this.take(id);
    this.broker.record({
      type: "denied",
      requestId: pending.request.principal.requestId,
      parentRequestId: pending.request.parentRequestId,
      principal: pending.request.principal,
      capability: pending.request.capability,
      operation: pending.request.operation,
      resource: pending.request.resource,
      effect: "deny",
      reason
    });
    const result = this.broker.authorize({ ...pending.request, reason });
    pending.resolve({ ...result, effect: "deny", reason });
  }

  private take(id: string): ApprovalRequest {
    const pending = this.pending.get(id);
    if (!pending) throw new Error("审批请求不存在或已过期");
    clearTimeout(pending.timer);
    pending.abortCleanup?.();
    this.pending.delete(id);
    this.byKey.delete(pending.key);
    return pending;
  }

  cancelWhere(matches: (request: CapabilityRequest) => boolean): void {
    for (const pending of [...this.pending.values()]) if (matches(pending.request)) {
      this.take(pending.id).reject(new Error("调用来源已停用，审批已取消"));
    }
  }
}

function attachWaiter(existing: ApprovalRequest, signal?: AbortSignal): Promise<AuthorizationResult> {
  if (signal?.aborted) return Promise.reject(new Error("权限审批已取消"));
  return new Promise((resolve, reject) => {
    let settled = false;
    let cleanup = () => {};
    const finishResolve = (value: AuthorizationResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const originalResolve = existing.resolve;
    const originalReject = existing.reject;
    existing.resolve = (result) => { originalResolve(result); finishResolve(result); };
    existing.reject = (error) => { originalReject(error); finishReject(error); };
    if (signal) {
      const onAbort = () => finishReject(new Error("权限审批已取消"));
      signal.addEventListener("abort", onAbort, { once: true });
      cleanup = () => signal.removeEventListener("abort", onAbort);
    }
  });
}

function approvalKey(request: CapabilityRequest): string {
  return securityFingerprint({ capability: request.capability, operation: request.operation,
    resource: resourceFingerprint(request), principal: principalFingerprint(request),
    projectId: request.principal.projectId, sessionId: request.principal.sessionId, taskId: request.principal.taskId });
}

function sanitizeRequest(request: CapabilityRequest): CapabilityRequest {
    const resource = redactSecurityResource(request.resource, request.sensitiveValues);
  return {
    ...request,
    resource,
    reason: request.reason ? redactSecurityText(request.reason, request.sensitiveValues) : request.reason,
    summary: request.summary ? redactSecurityText(request.summary, request.sensitiveValues) : request.summary,
    sensitiveValues: undefined
  };
}

function resourcePattern(request: CapabilityRequest, scope: GrantScope): string {
  const resource = grantResource(request, scope);
  if (!resource) return "*";
  switch (resource.kind) {
    case "path": return resource.path;
    case "command": return resource.executable;
    case "network": return resource.host;
    case "secret": return `${resource.provider}:${resource.reference ?? ""}`;
    case "mcp": return `${resource.server}:${resource.tool ?? ""}`;
    case "plugin": return resource.plugin;
    case "app": return resource.app;
    case "task": return resource.task;
    case "browser": return `${resource.instance ?? ""}:${resource.origin ?? ""}`;
    case "generic": return resource.value;
  }
}

import { randomUUID } from "node:crypto";
import { CapabilityBroker } from "./broker.ts";
import { redactSecurityResource, redactSecurityText } from "./audit.ts";
import type { AuthorizationResult, CapabilityRequest, GrantScope, SecurityGrant } from "./types.ts";
import { permissionOwner, principalFingerprint, resourceFingerprint, securityFingerprint } from "./resources.ts";
import { permissionCategory } from "../../shared/permission-categories.ts";
import { beginUserWait, DEFAULT_USER_WAIT_MS, userWaitDeadline, userWaitTimeout } from "../user-wait.ts";
import { currentRequestIdentity } from "../request-identity.ts";
export type DeferredApprovalSource = { kind: "app" | "plugin"; id: string; path: string; revision: string };
export type DeferredApproval = { id:string;request:CapabilityRequest;sources:DeferredApprovalSource[];createdAt:string;expiresAt:null;decisionReason:string;deferred:true };
export type DeferredApprovalStore = { load: () => DeferredApproval[]; save: (rows: DeferredApproval[]) => void };
type DeferredApprovalLifecycle = { capture: (request: CapabilityRequest) => DeferredApprovalSource[]; validate: (row: DeferredApproval) => void };

export class ApprovalDecisionError extends Error {}

export function createApprovalGrant(request: CapabilityRequest, scope: GrantScope, reason = "用户批准"): Omit<SecurityGrant, "id" | "createdAt"> {
  if ((scope === "session" && !request.principal.sessionId)
    || (scope === "task" && !request.principal.taskId)
    || (scope === "project" && !request.principal.projectId)) {
    throw new ApprovalDecisionError("当前请求没有此授权范围的上下文");
  }
  const owner = permissionOwner(request);
  const bindOperation = scope === "once" || request.capability === "secret.use" || request.capability === "resource.uninstall";
  return {
    effect: "allow", scope, capability: request.capability,
    category: scope === "once" ? undefined : permissionCategory(request.capability), owner,
    principalId: "*",
    requestId: scope === "once" ? request.principal.requestId : undefined,
    projectId: ["once", "session", "task", "project"].includes(scope) ? request.principal.projectId : undefined,
    sessionId: scope === "session" ? request.principal.sessionId : undefined,
    taskId: scope === "task" ? request.principal.taskId : undefined,
    operation: bindOperation ? request.operation : undefined,
    resourceFingerprint: scope === "once" || request.capability === "secret.use" ? resourceFingerprint(request) : undefined,
    principalFingerprint: scope === "once" || request.capability === "secret.use" ? principalFingerprint(request) : undefined, reason
  };
}

export type ApprovalRequest = {
  id: string;
  request: CapabilityRequest;
  createdAt: string;
  expiresAt: string | null;
  decisionReason: string;
  resolve: (result: AuthorizationResult) => void;
  reject: (error: Error) => void;
  timer: { dispose: () => void };
  abortCleanup?: () => void;
  confirmingUser?: string;
};

export class ApprovalQueue {
  private readonly pending = new Map<string, ApprovalRequest>();
  private readonly broker: CapabilityBroker;
  private defaultTimeoutMs: number;
  private readonly deferredStore?: DeferredApprovalStore;
  private deferredRows: DeferredApproval[];
  private readonly deferredLifecycle?: DeferredApprovalLifecycle;

  constructor(broker: CapabilityBroker, defaultTimeoutMs = DEFAULT_USER_WAIT_MS, deferredStore?: DeferredApprovalStore, deferredLifecycle?: DeferredApprovalLifecycle) {
    this.broker = broker;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.deferredStore = deferredStore;
    this.deferredRows = deferredStore?.load() ?? [];
    this.deferredLifecycle = deferredLifecycle;
  }
  deferred(): Array<Omit<DeferredApproval, "sources">> {
    return this.deferredRows.map(({ sources: _sources, ...row }) => ({ ...row, request: structuredClone(sanitizeRequest(row.request)) }));
  }
  private saveDeferred(rows:DeferredApproval[]) { this.deferredStore?.save(rows); this.deferredRows = rows; }

  assertCurrent(id: string): void {
    const row = this.deferredRows.find(item => item.id === id);
    if (row) this.deferredLifecycle?.validate(row);
  }

  dispose(): void {
    for (const id of [...this.pending.keys()]) this.take(id).reject(new Error("权限审批已取消：项目运行已关闭"));
  }

  setDefaultTimeout(timeoutMs: number): void {
    const normalized = userWaitTimeout(timeoutMs);
    if (normalized === null) throw new Error("Approval timeout must be finite");
    this.defaultTimeoutMs = normalized;
  }

  list(): Array<Pick<ApprovalRequest, "id" | "request" | "createdAt" | "expiresAt" | "decisionReason"> & { onceOnly?: true }> {
    return [...this.pending.values()].filter(item => this.canAnswer(item)).map(({ id, request, createdAt, expiresAt, decisionReason, confirmingUser }) => ({
      id, request: structuredClone(sanitizeRequest(request)), createdAt, expiresAt,
      decisionReason: redactSecurityText(decisionReason, request.sensitiveValues),
      ...(confirmingUser ? { onceOnly: true as const } : {}),
    }));
  }

  private canAnswer(item: ApprovalRequest) {
    return !item.confirmingUser || item.confirmingUser === currentRequestIdentity()?.userId;
  }

  /** Explicit outward sharing always requires the initiating user, even in trusted mode. */
  confirmOnce(request: CapabilityRequest, timeoutMs: number, signal?: AbortSignal): Promise<AuthorizationResult> {
    const user = currentRequestIdentity()?.userId;
    if (!user || request.interactive !== true) return Promise.reject(new Error("只有登录用户能确认这项操作"));
    const initial = this.broker.authorize(request);
    if (initial.effect === "deny") return Promise.resolve(initial);
    return this.wait(request, request.reason ?? initial.reason, timeoutMs, signal, user);
  }

  request(request: CapabilityRequest, timeoutMs: number | null = this.defaultTimeoutMs, signal?: AbortSignal,
    promptAllowed = true, deferWhenUnapproved = true): Promise<AuthorizationResult> {
    const initial = this.broker.authorize(request);
    if (initial.effect !== "ask") return Promise.resolve(initial);
    if (!promptAllowed) {
      const deferred=deferWhenUnapproved && request.interactive===false && Boolean(this.deferredStore);
      if (deferred) this.defer(request);
      const reason = deferred?"PERMISSION_REQUIRED: 后台任务已暂停，请在权限与文件中准备权限。":"已设置不等待确认：此操作需要授权，但没有匹配的已保存授权";
      this.broker.record({ type: "denied", requestId: request.principal.requestId,
        parentRequestId: request.parentRequestId, principal: request.principal,
        capability: request.capability, operation: request.operation, resource: redactSecurityResource(request.resource, request.sensitiveValues),
        effect: "deny", reason });
      return Promise.resolve({ ...initial, effect: "deny", reason });
    }
    return this.wait(request, initial.reason, timeoutMs, signal);
  }

  private wait(request: CapabilityRequest, decisionReason: string, timeoutMs: number | null, signal?: AbortSignal,
    confirmingUser?: string): Promise<AuthorizationResult> {
    if (signal?.aborted) return Promise.reject(new Error("权限审批已取消"));
    userWaitTimeout(timeoutMs);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    return new Promise<AuthorizationResult>((resolve, reject) => {
      const endWait = beginUserWait({ projectDir: request.principal.projectPath ?? request.principal.projectId ?? "", sessionId: request.principal.sessionId }, () => abortHandler());
      const timer = userWaitDeadline(timeoutMs, () => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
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
      });
      const abortHandler = () => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.timer.dispose();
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
        id, request, createdAt, expiresAt: timer.expiresAt, decisionReason, timer, resolve, reject, confirmingUser,
        abortCleanup: () => { endWait(); signal?.removeEventListener("abort", abortHandler); }
      });
      if (signal?.aborted) abortHandler();
    });
  }

  approve(id: string, scope: GrantScope = "once", reason = "用户批准"): AuthorizationResult {
    const deferred=this.deferredRows.find(r=>r.id===id);
    if (deferred) {
      if (scope === "once" || scope === "session") throw new ApprovalDecisionError("后台续跑请选择任务或项目范围");
      this.deferredLifecycle?.validate(deferred);
      const current = this.broker.authorize(deferred.request);
      if (current.effect === "deny") throw new ApprovalDecisionError(current.reason);
      if (current.effect === "ask") this.broker.addGrant(createApprovalGrant(deferred.request, scope, reason));
      this.saveDeferred(this.deferredRows.filter(row => row.id !== id));
      return this.broker.authorize(deferred.request);
    }
    const candidate = this.pending.get(id);
    if (!candidate || !this.canAnswer(candidate)) throw new ApprovalDecisionError("审批请求不存在或已过期");
    if (candidate.confirmingUser && scope !== "once") throw new ApprovalDecisionError("此操作只能允许本次");
    const grant = createApprovalGrant(candidate.request, scope, reason);
    const pending = this.take(id);
    const request = pending.request;
    if (scope === "once") {
      const result = this.broker.approveOnce(request, grant);
      pending.resolve(result);
      return result;
    }
    this.broker.addGrant(grant);
    const result = this.broker.authorize(request);
    pending.resolve(result);
    this.recheck();
    return result;
  }

  /** Each waiting operation gets its own decision and current execution constraints. */
  recheck(promptAllowed = true): void {
    for (const pending of [...this.pending.values()]) {
      const result = this.broker.authorize(pending.request);
      if (result.effect === "deny" || result.effect === "allow" && !pending.confirmingUser) this.take(pending.id).resolve(result);
      else if (!promptAllowed && !pending.confirmingUser) this.deny(pending.id, "已设置不等待确认：此操作没有已保存授权");
    }
    const deferred=this.deferredRows;
    const remaining=deferred.filter(row=>this.broker.authorize(row.request).effect==='ask');
    if(remaining.length!==deferred.length)this.saveDeferred(remaining);
  }

  deny(id: string, reason = "用户拒绝"): void {
    if(this.deferredRows.some(r=>r.id===id)){this.saveDeferred(this.deferredRows.filter(r=>r.id!==id));return;}
    const candidate = this.pending.get(id);
    if (!candidate || !this.canAnswer(candidate)) throw new ApprovalDecisionError("审批请求不存在或已过期");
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

  private defer(request: CapabilityRequest): void {
    const id = "deferred-" + securityFingerprint([request.principal.chain, request.principal.taskId, request.capability, request.operation, request.resource]).slice(0, 32);
    if (this.deferredRows.some(row => row.id === id)) return;
    if (this.deferredRows.length >= 256) throw new Error("待准备权限已满，请在前台处理");
    const saved = sanitizeRequest(request);
    // The host store needs the real binding; the UI/audit still receive redacted snapshots.
    if (request.resource?.kind === "secret") saved.resource = { ...request.resource };
    const sources = this.deferredLifecycle?.capture(request) ?? [];
    this.saveDeferred([...this.deferredRows, { id, request: structuredClone(saved), sources,
      createdAt: new Date().toISOString(), expiresAt: null, decisionReason: "后台任务已暂停，请在前台准备权限后继续。", deferred: true }]);
  }

  private take(id: string): ApprovalRequest {
    const pending = this.pending.get(id);
    if (!pending) throw new ApprovalDecisionError("审批请求不存在或已过期");
    pending.timer.dispose();
    pending.abortCleanup?.();
    this.pending.delete(id);
    return pending;
  }

  cancelWhere(matches: (request: CapabilityRequest) => boolean): void {
    const remaining = this.deferredRows.filter(r=>!matches(r.request));
    if (remaining.length !== this.deferredRows.length) this.saveDeferred(remaining);
    for (const pending of [...this.pending.values()]) if (matches(pending.request)) {
      this.take(pending.id).reject(new Error("调用来源已停用，审批已取消"));
    }
  }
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

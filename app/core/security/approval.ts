import { randomUUID } from "node:crypto";
import { CapabilityBroker } from "./broker.ts";
import { redactSecurityResource, redactSecurityText } from "./audit.ts";
import type { AuthorizationResult, CapabilityRequest, GrantScope, SecurityGrant } from "./types.ts";
import { permissionOwner, principalFingerprint, resourceFingerprint } from "./resources.ts";
import { permissionCategory } from "../../shared/permission-categories.ts";
import { beginUserWait, DEFAULT_USER_WAIT_MS, userWaitDeadline, userWaitTimeout } from "../user-wait.ts";
import { readJsonFile, writeJsonAtomic } from "../json-file.ts";
import { securityFingerprint } from "./resources.ts";
type DeferredApproval = { id:string;request:CapabilityRequest;createdAt:string;expiresAt:null;decisionReason:string;deferred:true };

export function createApprovalGrant(request: CapabilityRequest, scope: GrantScope, reason = "用户批准"): Omit<SecurityGrant, "id" | "createdAt"> {
  if ((scope === "session" && !request.principal.sessionId)
    || (scope === "task" && !request.principal.taskId)
    || (scope === "project" && !request.principal.projectId)) {
    throw new Error("当前请求没有此授权范围的上下文");
  }
  const owner = permissionOwner(request);
  return {
    effect: "allow", scope, capability: request.capability,
    category: scope === "once" ? undefined : permissionCategory(request.capability), owner,
    principalId: "*",
    requestId: scope === "once" ? request.principal.requestId : undefined,
    projectId: ["once", "session", "task", "project"].includes(scope) ? request.principal.projectId : undefined,
    sessionId: scope === "session" ? request.principal.sessionId : undefined,
    taskId: scope === "task" ? request.principal.taskId : undefined,
    operation: scope === "once" ? request.operation : undefined,
    resourceFingerprint: scope === "once" ? resourceFingerprint(request) : undefined,
    principalFingerprint: scope === "once" ? principalFingerprint(request) : undefined, reason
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
};

export class ApprovalQueue {
  private readonly pending = new Map<string, ApprovalRequest>();
  private readonly broker: CapabilityBroker;
  private defaultTimeoutMs: number;
  private deferredFile?: string;

  constructor(broker: CapabilityBroker, defaultTimeoutMs = DEFAULT_USER_WAIT_MS, deferredFile?: string) {
    this.broker = broker;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.deferredFile = deferredFile;
  }
  deferred(): DeferredApproval[] { return this.deferredFile ? (readJsonFile(this.deferredFile) as DeferredApproval[]|undefined)??[] : []; }
  private saveDeferred(rows:DeferredApproval[]) { if(this.deferredFile)writeJsonAtomic(this.deferredFile,rows); }

  setDefaultTimeout(timeoutMs: number): void {
    const normalized = userWaitTimeout(timeoutMs);
    if (normalized === null) throw new Error("Approval timeout must be finite");
    this.defaultTimeoutMs = normalized;
  }

  list(): Array<Pick<ApprovalRequest, "id" | "request" | "createdAt" | "expiresAt" | "decisionReason">> {
    return [...this.pending.values()].map(({ id, request, createdAt, expiresAt, decisionReason }) => ({
      id, request: sanitizeRequest(request), createdAt, expiresAt,
      decisionReason: redactSecurityText(decisionReason, request.sensitiveValues)
    }));
  }

  request(request: CapabilityRequest, timeoutMs: number | null = this.defaultTimeoutMs, signal?: AbortSignal, promptAllowed = true): Promise<AuthorizationResult> {
    const initial = this.broker.authorize(request);
    if (initial.effect !== "ask") return Promise.resolve(initial);
    if (!promptAllowed) {
      const deferred=request.interactive===false && Boolean(this.deferredFile);
      if(deferred){const rows=this.deferred();const id="deferred-"+securityFingerprint([request.principal.chain,request.principal.taskId,request.capability,request.operation,request.resource]).slice(0,32);if(!rows.some(r=>r.id===id)){if(rows.length>=256)throw new Error("待准备权限已满，请在前台处理");rows.push({id,request:sanitizeRequest(request),createdAt:new Date().toISOString(),expiresAt:null,decisionReason:"后台任务已暂停，请在前台准备权限后继续。",deferred:true});this.saveDeferred(rows);}}
      const reason = deferred?"PERMISSION_REQUIRED: 后台任务已暂停，请在权限与文件中准备权限。":"已设置不等待确认：此操作需要授权，但没有匹配的已保存授权";
      this.broker.record({ type: "denied", requestId: request.principal.requestId,
        parentRequestId: request.parentRequestId, principal: request.principal,
        capability: request.capability, operation: request.operation, resource: redactSecurityResource(request.resource, request.sensitiveValues),
        effect: "deny", reason });
      return Promise.resolve({ ...initial, effect: "deny", reason });
    }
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
        id, request, createdAt, expiresAt: timer.expiresAt, decisionReason: initial.reason, timer, resolve, reject,
        abortCleanup: () => { endWait(); signal?.removeEventListener("abort", abortHandler); }
      });
      if (signal?.aborted) abortHandler();
    });
  }

  approve(id: string, scope: GrantScope = "once", reason = "用户批准"): AuthorizationResult {
    const deferred=this.deferred().find(r=>r.id===id);
    if(deferred){if(scope==='once'||scope==='session')throw new Error("后台续跑请选择任务或项目范围");const current=this.broker.authorize(deferred.request);if(current.effect==='deny')throw new Error(current.reason);if(current.effect==='ask')this.broker.addGrant(createApprovalGrant(deferred.request,scope,reason));this.saveDeferred(this.deferred().filter(r=>r.id!==id));return this.broker.authorize(deferred.request);}
    const candidate = this.pending.get(id);
    if (!candidate) throw new Error("审批请求不存在或已过期");
    const grant = createApprovalGrant(candidate.request, scope, reason);
    const pending = this.take(id);
    const request = pending.request;
    this.broker.addGrant(grant);
    const result = this.broker.authorize(request);
    pending.resolve(result);
    if (scope !== "once") this.recheck();
    return result;
  }

  /** Each waiting operation gets its own decision and current execution constraints. */
  recheck(promptAllowed = true): void {
    for (const pending of [...this.pending.values()]) {
      const result = this.broker.authorize(pending.request);
      if (result.effect !== "ask") this.take(pending.id).resolve(result);
      else if (!promptAllowed) this.deny(pending.id, "已设置不等待确认：此操作没有已保存授权");
    }
    const deferred=this.deferred();
    const remaining=deferred.filter(row=>this.broker.authorize(row.request).effect==='ask');
    if(remaining.length!==deferred.length)this.saveDeferred(remaining);
  }

  deny(id: string, reason = "用户拒绝"): void {
    if(this.deferred().some(r=>r.id===id)){this.saveDeferred(this.deferred().filter(r=>r.id!==id));return;}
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
    pending.timer.dispose();
    pending.abortCleanup?.();
    this.pending.delete(id);
    return pending;
  }

  cancelWhere(matches: (request: CapabilityRequest) => boolean): void {
    this.saveDeferred(this.deferred().filter(r=>!matches(r.request)));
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

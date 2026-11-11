import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { AsyncResource } from "node:async_hooks";
import { registerMcpRuntimeSensitiveValues, removeMcpRuntimeSensitiveValues } from "./mcp-runtime-registry.ts";
import type { GrantScope, PermissionEffect, PrincipalRef } from "./security/types.ts";
import { createMemorySecretAuthorization } from "./security/secret-authorization.ts";
import { extensionPermission } from "../shared/permission-settings.ts";
import { beginUserWait, DEFAULT_USER_WAIT_MS, userWaitDeadline, userWaitTimeout } from "./user-wait.ts";
import {
  readSecretAction,
  readSecretField,
  readSecretRef,
  sameSecretRef,
  type SecretField,
  type SecretRef,
  type SecretResolveOptions
} from "./secret-ref.ts";

export type SecretPermission = {
  secretRef?: SecretRef;
  provider?: string;
  actions: string[];
};

export type SecretBrokerPendingRequest = {
  id: string;
  projectId: string;
  pluginId: string;
  runtimeId: string;
  secretRef: SecretRef;
  field: SecretField;
  action: string;
  taskId?: string;
  taskLabel?: string;
  origin?: string;
  approvalFields: SecretField[];
  permissionSource?: {kind:'app'|'plugin';id:string};
  createdAt: string;
  expiresAt: string | null;
  timeoutMs?: number | null;
};

export type SecretBrokerLease = {
  value: string;
  leaseId: string;
  expiresAt: string;
};

export type SecretBrokerRuntime = {
  chain?: PrincipalRef[];
  sessionId?: string;
  projectId: string;
  projectPath: string;
  pluginId: string;
  runtimeId: string;
  token: string;
  permissions: SecretPermission[];
};

type PendingSecretRequest = SecretBrokerPendingRequest & {
  nonce: string;
  confirmed: boolean;
  approvalScope?: GrantScope;
  cleanup: () => void;
};

export type SecretAuthorization = {
  evaluate(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest): PermissionEffect;
  approve(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest, scope: GrantScope): void;
  setPermission?(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest, allowed: boolean): void;
};

type SecretLease = {
  id: string;
  runtimeId: string;
  value: string;
  provider: string;
  expiresAt: string;
  timer: ReturnType<typeof setTimeout>;
  taskId?: string;
};

type SecretTask = {
  id: string;
  runtimeId: string;
  parentId?: string;
  label: string;
  expiresAt: number;
};

type SecretBrokerResolver = (
  projectPath: string,
  secretRef: SecretRef,
  options: SecretResolveOptions
) => Promise<string>;
type SecretReadiness = {
  ensure: (runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest) => Promise<boolean>;
  cancel: (requestId: string) => void;
};

const defaultPendingRequestTtlMs = DEFAULT_USER_WAIT_MS;
const defaultSecretLeaseTtlMs = 60_000;
const noncePattern = /^[A-Za-z0-9_-]{16,256}$/;
const taskIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const taskMaxLifetimeMs = 4 * 60 * 60_000;

export class SecretBroker {
  private readonly runtimes = new Map<string, SecretBrokerRuntime>();
  private readonly runtimeWaits = new Map<string, (cancel: () => void) => () => void>();
  private readonly pending = new Map<string, PendingSecretRequest>();
  private readonly usedNonces = new Map<string, Set<string>>();
  private readonly leases = new Map<string, SecretLease>();
  private readonly tasks = new Map<string, SecretTask>();
  private readonly closedTasks = new Map<string, number>();
  private readonly providerEpochs = new Map<string, number>();
  private readonly resolveSecret: SecretBrokerResolver;
  private readonly pendingRequestTtlMs: number;
  private readonly secretLeaseTtlMs: number;
  private readonly authorization: SecretAuthorization;
  private readonly readiness?: SecretReadiness;

  constructor(
    resolveSecret: SecretBrokerResolver,
    pendingRequestTtlMs = defaultPendingRequestTtlMs,
    secretLeaseTtlMs = defaultSecretLeaseTtlMs,
    authorization: SecretAuthorization = createMemorySecretAuthorization(),
    readiness?: SecretReadiness
  ) {
    this.resolveSecret = resolveSecret;
    this.pendingRequestTtlMs = pendingRequestTtlMs;
    this.secretLeaseTtlMs = secretLeaseTtlMs;
    this.authorization = authorization;
    this.readiness = readiness;
  }

  registerRuntime(options: Omit<SecretBrokerRuntime, "token">): string {
    this.cleanupExpired();
    this.revokeRuntime(options.runtimeId);
    const token = randomBytes(32).toString("base64url");
    this.runtimes.set(options.runtimeId, { ...options, token });
    // Requests arrive over HTTP, outside the invoking tool's async context.
    this.runtimeWaits.set(options.runtimeId, AsyncResource.bind((cancel: () => void) => beginUserWait({ projectDir: options.projectPath, sessionId: options.sessionId }, cancel)));
    return token;
  }

  revokeRuntime(runtimeId: string): void {
    for (const task of [...this.tasks.values()]) {
      if (task.runtimeId === runtimeId) this.revokeTask(task.id, runtimeId);
    }
    // Runtime tokens and task lifetimes are independent from remembered permissions.
    for (const key of this.closedTasks.keys()) {
      if (JSON.parse(key)[0] === runtimeId) this.closedTasks.delete(key);
    }
    this.runtimes.delete(runtimeId);
    this.runtimeWaits.delete(runtimeId);
    this.usedNonces.delete(runtimeId);
    for (const [id, request] of this.pending) {
      if (request.runtimeId === runtimeId) this.removePending(id);
    }
    for (const lease of this.leases.values()) {
      if (lease.runtimeId === runtimeId) this.releaseLease(lease);
    }
  }

  registerTask(runtimeId: string, taskId: string, label = "当前任务", parentId?: string): void {
    this.cleanupExpired();
    if (!this.runtimes.has(runtimeId) || !taskIdPattern.test(taskId)) throw new SecretBrokerError(401, "Secret task runtime is unavailable");
    const key = taskKey(runtimeId, taskId);
    if (this.closedTasks.has(key)) throw new SecretBrokerError(410, "Secret task has ended");
    const parent = parentId ? this.readTask(runtimeId, parentId) : undefined;
    if (!this.tasks.has(key)) this.tasks.set(key, {
      id: taskId, runtimeId, parentId, label, expiresAt: Math.min(parent?.expiresAt ?? Infinity, Date.now() + taskMaxLifetimeMs)
    });
  }

  startTask(token: string, input: unknown): { id: string } {
    if (!isRecord(input)) throw new SecretBrokerError(400, "Invalid secret task request");
    const runtimeId = readNonEmptyString(input.runtimeId);
    const parentId = input.parentTaskId === undefined ? undefined : readTaskId(input.parentTaskId);
    if (!runtimeId || (input.parentTaskId !== undefined && !parentId)) throw new SecretBrokerError(400, "Invalid secret task request");
    this.authorizeRuntime(token, runtimeId);
    const id = randomUUID();
    this.registerTask(runtimeId, id, "浏览器工作流", parentId);
    return { id };
  }

  finishTask(token: string, input: unknown): void {
    if (!isRecord(input)) throw new SecretBrokerError(400, "Invalid secret task request");
    const runtimeId = readNonEmptyString(input.runtimeId);
    const id = readTaskId(input.taskId);
    if (!runtimeId || !id) throw new SecretBrokerError(400, "Invalid secret task request");
    this.authorizeRuntime(token, runtimeId);
    this.revokeTask(id, runtimeId);
  }

  revokeTask(taskId: string, runtimeId?: string): void {
    const tasks = [...this.tasks.values()].filter((task) => task.id === taskId && (!runtimeId || task.runtimeId === runtimeId));
    for (const task of tasks) {
      this.tasks.delete(taskKey(task.runtimeId, task.id));
      this.closedTasks.set(taskKey(task.runtimeId, task.id), task.expiresAt);
      for (const child of [...this.tasks.values()]) {
        if (child.runtimeId === task.runtimeId && child.parentId === task.id) this.revokeTask(child.id, child.runtimeId);
      }
      for (const [id, request] of this.pending) {
        if (request.runtimeId === task.runtimeId && request.taskId === task.id) this.removePending(id);
      }
      for (const lease of this.leases.values()) {
        if (lease.runtimeId === task.runtimeId && lease.taskId === task.id) this.releaseLease(lease);
      }
    }
  }

  revokeProvider(provider: string): void {
    this.providerEpochs.set(provider, (this.providerEpochs.get(provider) ?? 0) + 1);
    for (const lease of this.leases.values()) {
      if (lease.provider === provider) this.releaseLease(lease);
    }
    for (const request of this.pending.values()) {
      if (request.secretRef.provider === provider) { request.confirmed = false; request.approvalScope = undefined; }
    }
  }

  getPending(projectId: string, requestId: string): SecretBrokerPendingRequest {
    const request = this.readPendingForProject(projectId, requestId);
    return { ...toPendingSnapshot(request), approvalFields: [...new Set(this.bindingRequests(request).map(row => row.field))] };
  }

  createPending(token: string, input: unknown): SecretBrokerPendingRequest {
    this.cleanupExpired();
    const request = readBrokerRequest(input);
    const runtime = this.authorizeRuntime(token, request.runtimeId);
    if (
      request.projectId !== runtime.projectId
      || request.pluginId !== runtime.pluginId
      || !this.isPermissionAllowed(runtime, request.secretRef, request.action)
    ) {
      throw new SecretBrokerError(403, "Secret request is not declared for this runtime");
    }
    const task = request.taskId ? this.readTask(runtime.runtimeId, request.taskId) : undefined;
    const runtimeNonces = this.usedNonces.get(runtime.runtimeId) ?? new Set<string>();
    if (runtimeNonces.has(request.nonce)) throw new SecretBrokerError(409, "Secret request nonce was already used");
    runtimeNonces.add(request.nonce);
    this.usedNonces.set(runtime.runtimeId, runtimeNonces);
    const now = Date.now();
    const timeoutMs = userWaitTimeout(request.timeoutMs === undefined ? this.pendingRequestTtlMs : request.timeoutMs);
    const pending: PendingSecretRequest = {
      id: randomUUID(),
      projectId: runtime.projectId,
      pluginId: runtime.pluginId,
      runtimeId: runtime.runtimeId,
      secretRef: request.secretRef,
      field: request.field,
      action: request.action,
      nonce: request.nonce,
      taskId: task?.id,
      taskLabel: task?.label,
      origin: request.origin,
      approvalFields: [request.field],
      permissionSource: extensionPermission({capability:'secret.use',principal:{chain:runtime.chain??[{kind:'plugin',id:runtime.pluginId}]}})?.source,
      confirmed: false,
      createdAt: new Date(now).toISOString(),
      expiresAt: timeoutMs === null ? null : new Date(now + timeoutMs).toISOString(), timeoutMs,
      cleanup: () => {}
    };
    const effect = this.authorization.evaluate(runtime, pending);
    if (effect === "deny") throw new SecretBrokerError(403, "Credential use is denied by the current permission mode");
    pending.confirmed = effect === "allow";
    const deadline = userWaitDeadline(timeoutMs, () => this.removePending(pending.id));
    const endWait = this.runtimeWaits.get(runtime.runtimeId)!(() => this.removePending(pending.id));
    pending.cleanup = () => { deadline.dispose(); endWait(); };
    this.pending.set(pending.id, pending);
    return toPendingSnapshot(pending);
  }

  listPending(projectId: string): SecretBrokerPendingRequest[] {
    this.cleanupExpired();
    for (const request of this.pending.values()) {
      if (request.projectId !== projectId) continue;
      const runtime = this.runtimes.get(request.runtimeId);
      if (runtime) {
        const effect = this.authorization.evaluate(runtime, request);
        if (effect === "deny") this.removePending(request.id);
        else request.confirmed = effect === "allow" || request.approvalScope === "once" && request.confirmed;
      }
    }
    const visible = [...this.pending.values()]
      .filter((request) => request.projectId === projectId && !request.confirmed)
      .map(toPendingSnapshot)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const groups = new Map<string, SecretBrokerPendingRequest>();
    for (const row of visible) {
      const key = credentialBindingKey(row), old = groups.get(key);
      if (old) { if (!old.approvalFields.includes(row.field)) old.approvalFields.push(row.field); }
      else groups.set(key, row);
    }
    return [...groups.values()];
  }

  private bindingRequests(request: PendingSecretRequest): PendingSecretRequest[] {
    const key = credentialBindingKey(request);
    return [...this.pending.values()].filter(row => credentialBindingKey(row) === key);
  }

  private selectBindingRequests(request: PendingSecretRequest, fields?: SecretField[]): PendingSecretRequest[] {
    const selected = fields ?? [request.field];
    if (!selected.includes(request.field) || selected.some(field => field !== "username" && field !== "secret"))
      throw new SecretBrokerError(400, "Invalid credential approval fields");
    const group = this.bindingRequests(request);
    return [...new Set(selected)].map(field => {
      const row = field === request.field ? request : group.find(item => item.field === field);
      if (!row) throw new SecretBrokerError(409, "Credential requests changed; refresh approval");
      return row;
    });
  }

  confirm(projectId: string, requestId: string, scope: GrantScope = "once", fields?: SecretField[]): SecretBrokerPendingRequest {
    const request = this.readPendingForProject(projectId, requestId);
    const runtime = this.runtimes.get(request.runtimeId);
    if (!runtime) throw new SecretBrokerError(401, "Secret runtime is unavailable");
    for (const row of this.selectBindingRequests(request, fields)) {
      this.authorization.approve(runtime, row, scope);
      row.approvalScope = scope; row.confirmed = true;
    }
    return toPendingSnapshot(request);
  }

  deny(projectId: string, requestId: string, fields?: SecretField[]): void {
    const request = this.readPendingForProject(projectId, requestId);
    const selected = this.selectBindingRequests(request, fields);
    const rejectedFields = new Set(selected.map(row => row.field));
    for (const row of this.bindingRequests(request)) {
      if (rejectedFields.has(row.field)) this.removePending(row.id);
    }
  }

  /** Foreground host permission decision, using the registered runtime's identity. */
  setPermission(projectId:string,requestId:string,allowed:boolean): SecretBrokerPendingRequest {
    const request=this.readPendingForProject(projectId,requestId),runtime=this.runtimes.get(request.runtimeId);
    if(!runtime)throw new SecretBrokerError(401,'Secret runtime is unavailable');
    if(!this.authorization.setPermission)throw new SecretBrokerError(400,'Persistent permission settings are unavailable');
    this.authorization.setPermission(runtime,request,allowed);
    if(allowed){
      if(this.authorization.evaluate(runtime,request)!=='allow')throw new SecretBrokerError(403,'Credential use is denied by the current permission mode');
      request.approvalScope='project';request.confirmed=true;
    }else this.removePending(requestId);
    return toPendingSnapshot(request);
  }

  async consume(token: string, input: unknown): Promise<SecretBrokerLease> {
    this.cleanupExpired();
    const request = readBrokerConsumeRequest(input);
    const runtime = this.authorizeRuntime(token, request.runtimeId);
    const pending = this.pending.get(request.requestId);
    if (!pending) throw new SecretBrokerError(404, "Secret request was not found or has ended");
    if (
      pending.runtimeId !== runtime.runtimeId
      || pending.projectId !== runtime.projectId
      || pending.pluginId !== runtime.pluginId
      || pending.nonce !== request.nonce
    ) {
      throw new SecretBrokerError(403, "Secret request does not belong to this runtime");
    }
    const effect = this.authorization.evaluate(runtime, pending);
    if (effect === "deny") throw new SecretBrokerError(403, "Credential authorization is no longer active");
    pending.confirmed = effect === "allow" || pending.approvalScope === "once" && pending.confirmed;
    if (!pending.confirmed) throw new SecretBrokerError(409, "Secret request is not confirmed");
    const task = pending.taskId ? this.readTask(runtime.runtimeId, pending.taskId) : undefined;
    const providerEpoch = this.providerEpochs.get(pending.secretRef.provider) ?? 0;
    let ready = true;
    try { if (this.readiness) ready = await this.readiness.ensure(runtime, pending); }
    catch (error) {
      if (error instanceof SecretBrokerError && error.statusCode === 410) this.removePending(pending.id);
      throw error;
    }
    if (!ready) {
      if (this.pending.get(pending.id) !== pending) {
        this.readiness?.cancel(pending.id);
        throw new SecretBrokerError(410, "Secret request has ended");
      }
      throw new SecretBrokerError(409, "Waiting for Provider unlock");
    }
    if (this.pending.get(pending.id) !== pending || !this.authorizationActive(runtime, pending)
      || (this.providerEpochs.get(pending.secretRef.provider) ?? 0) !== providerEpoch) {
      this.readiness?.cancel(pending.id);
      throw new SecretBrokerError(410, "Secret request has ended or authorization changed");
    }
    this.removePending(pending.id);
    try {
      const value = await this.resolveSecret(runtime.projectPath, pending.secretRef, { field: pending.field });
      if (typeof value !== "string" || value.length === 0) throw new Error("empty secret");
      if (this.runtimes.get(runtime.runtimeId) !== runtime || !tokensEqual(token, runtime.token)) {
        throw new SecretBrokerError(401, "Secret broker runtime is no longer active");
      }
      if ((this.providerEpochs.get(pending.secretRef.provider) ?? 0) !== providerEpoch
        || !this.authorizationActive(runtime, pending)
        || (task && (task.expiresAt <= Date.now() || this.tasks.get(taskKey(runtime.runtimeId, task.id)) !== task))) {
        throw new SecretBrokerError(403, "Secret authorization is no longer active");
      }
      registerMcpRuntimeSensitiveValues(runtime.runtimeId, [value]);
      const lease = this.createLease(runtime.runtimeId, value, pending.secretRef.provider, task?.id);
      return { value, leaseId: lease.id, expiresAt: lease.expiresAt };
    } catch (error) {
      if (error instanceof SecretBrokerError) throw error;
      throw new SecretBrokerError(503, "Approved secret could not be resolved");
    }
  }

  release(token: string, input: unknown): void {
    this.cleanupExpired();
    const request = readBrokerReleaseRequest(input);
    const runtime = this.authorizeRuntime(token, request.runtimeId);
    const lease = this.leases.get(request.leaseId);
    if (!lease || lease.runtimeId !== runtime.runtimeId) throw new SecretBrokerError(404, "Secret lease was not found");
    this.releaseLease(lease);
  }

  private readPendingForProject(projectId: string, requestId: string): PendingSecretRequest {
    this.cleanupExpired();
    const request = this.pending.get(requestId);
    if (!request || request.projectId !== projectId) throw new SecretBrokerError(404, "Secret request was not found");
    return request;
  }

  private removePending(id: string): void {
    this.pending.get(id)?.cleanup();
    this.pending.delete(id);
    this.readiness?.cancel(id);
  }

  private authorizationActive(runtime: SecretBrokerRuntime, pending: PendingSecretRequest): boolean {
    const effect = this.authorization.evaluate(runtime, pending);
    return effect === "allow" || effect === "ask" && pending.approvalScope === "once" && pending.confirmed;
  }

  private authorizeRuntime(token: string, runtimeId: string): SecretBrokerRuntime {
    const runtime = this.runtimes.get(runtimeId);
    if (!runtime || !tokensEqual(token, runtime.token)) throw new SecretBrokerError(401, "Secret broker credentials are invalid");
    return runtime;
  }

  private isPermissionAllowed(runtime: SecretBrokerRuntime, secretRef: SecretRef, action: string): boolean {
    return runtime.permissions.some((permission) => {
      if (!permission.actions.includes("*") && !permission.actions.includes(action)) return false;
      if (permission.secretRef) return sameSecretRef(permission.secretRef, secretRef);
      return permission.provider === "*" || permission.provider === secretRef.provider;
    });
  }

  private readTask(runtimeId: string, id: string): SecretTask {
    const task = this.tasks.get(taskKey(runtimeId, id));
    if (!task || task.expiresAt <= Date.now()) throw new SecretBrokerError(410, "Secret task has ended");
    return task;
  }

  private createLease(runtimeId: string, value: string, provider: string, taskId?: string): SecretLease {
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + this.secretLeaseTtlMs).toISOString();
    const timer = setTimeout(() => {
      const lease = this.leases.get(id);
      if (lease) this.releaseLease(lease);
    }, this.secretLeaseTtlMs);
    timer.unref?.();
    const lease = { id, runtimeId, value, provider, expiresAt, timer, taskId };
    this.leases.set(id, lease);
    return lease;
  }

  private releaseLease(lease: SecretLease): void {
    if (this.leases.get(lease.id) !== lease) return;
    this.leases.delete(lease.id);
    clearTimeout(lease.timer);
    removeMcpRuntimeSensitiveValues(lease.runtimeId, [lease.value]);
    lease.value = "";
  }

  private cleanupExpired(): void {
    const now = Date.now();
    for (const task of [...this.tasks.values()]) {
      if (task.expiresAt <= now) this.revokeTask(task.id, task.runtimeId);
    }
    for (const [key, expiresAt] of this.closedTasks) {
      if (expiresAt <= now) this.closedTasks.delete(key);
    }
    for (const [id, request] of this.pending) {
      if (request.expiresAt && Date.parse(request.expiresAt) <= now) this.removePending(id);
    }
    for (const lease of this.leases.values()) {
      if (Date.parse(lease.expiresAt) <= now) this.releaseLease(lease);
    }
  }
}

function credentialBindingKey(request: SecretBrokerPendingRequest): string {
  return JSON.stringify([request.runtimeId, request.projectId, request.taskId, request.secretRef.provider, request.secretRef.id, request.action, request.origin]);
}

export class SecretBrokerError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

declare global {
  var __pinorySecretBroker: SecretBroker | undefined;
}

export function configureSecretBroker(broker: SecretBroker): void {
  globalThis.__pinorySecretBroker = broker;
}

export function secretBroker(): SecretBroker {
  const broker = globalThis.__pinorySecretBroker;
  if (!broker) throw new Error("Secret broker is unavailable");
  return broker;
}

function readBrokerRequest(value: unknown): {
  projectId: string;
  pluginId: string;
  runtimeId: string;
  secretRef: SecretRef;
  field: SecretField;
  action: string;
  nonce: string;
  taskId?: string;
  origin?: string;
  timeoutMs?: number | null;
} {
  if (!isRecord(value)) throw new SecretBrokerError(400, "Invalid secret broker request");
  const projectId = readNonEmptyString(value.projectId);
  const pluginId = readNonEmptyString(value.pluginId);
  const runtimeId = readNonEmptyString(value.runtimeId);
  const secretRef = readSecretRef(value.secretRef);
  const field = value.field === undefined ? "secret" : readSecretField(value.field);
  const action = readSecretAction(value.action);
  const nonce = readNonce(value.nonce);
  const taskId = value.taskId === undefined ? undefined : readTaskId(value.taskId);
  const origin = value.origin === undefined ? undefined : readOrigin(value.origin);
  if (!projectId || !pluginId || !runtimeId || !secretRef || !field || !action || !nonce) {
    throw new SecretBrokerError(400, "Invalid secret broker request");
  }
  if ((value.taskId !== undefined && !taskId) || (value.origin !== undefined && !origin) || (taskId && action === "browser_type" && !origin)) {
    throw new SecretBrokerError(400, "Invalid secret task or website origin");
  }
  if (value.timeoutMs !== undefined) userWaitTimeout(value.timeoutMs as number | null);
  return { projectId, pluginId, runtimeId, secretRef, field, action, nonce, taskId, origin, timeoutMs: value.timeoutMs as number | null | undefined };
}

function readTaskId(value: unknown): string | undefined {
  return typeof value === "string" && taskIdPattern.test(value) ? value : undefined;
}

function readOrigin(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && url.origin === value ? value : undefined;
  } catch { return undefined; }
}

function taskKey(runtimeId: string, taskId: string): string {
  return JSON.stringify([runtimeId, taskId]);
}

function readBrokerConsumeRequest(value: unknown): { runtimeId: string; requestId: string; nonce: string } {
  if (!isRecord(value)) throw new SecretBrokerError(400, "Invalid secret broker consume request");
  const runtimeId = readNonEmptyString(value.runtimeId);
  const requestId = readNonEmptyString(value.requestId);
  const nonce = readNonce(value.nonce);
  if (!runtimeId || !requestId || !nonce) throw new SecretBrokerError(400, "Invalid secret broker consume request");
  return { runtimeId, requestId, nonce };
}

function readBrokerReleaseRequest(value: unknown): { runtimeId: string; leaseId: string } {
  if (!isRecord(value)) throw new SecretBrokerError(400, "Invalid secret broker release request");
  const runtimeId = readNonEmptyString(value.runtimeId);
  const leaseId = readNonEmptyString(value.leaseId);
  if (!runtimeId || !leaseId) throw new SecretBrokerError(400, "Invalid secret broker release request");
  return { runtimeId, leaseId };
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return normalized && normalized.length <= 512 ? normalized : undefined;
}

function readNonce(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return noncePattern.test(value) ? value : undefined;
}

function toPendingSnapshot(request: PendingSecretRequest): SecretBrokerPendingRequest {
  const { nonce: _nonce, confirmed: _confirmed, cleanup: _cleanup, approvalScope: _approvalScope, ...snapshot } = request;
  return structuredClone(snapshot);
}

function tokensEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

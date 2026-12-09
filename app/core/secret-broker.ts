import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { AsyncResource } from "node:async_hooks";
import { registerMcpRuntimeSensitiveValues, removeMcpRuntimeSensitiveValues } from "./mcp-runtime-registry.ts";
import type { GrantScope, PermissionEffect, PrincipalRef } from "./security/types.ts";
import { createMemorySecretAuthorization } from "./security/secret-authorization.ts";
import { extensionPermission } from "../shared/permission-settings.ts";
import { beginUserWait, DEFAULT_USER_WAIT_MS, userWaitDeadline, userWaitTimeout } from "./user-wait.ts";
import { credentialActionDefinition, credentialActionName, credentialActionOperation, type CredentialActionDefinition } from "../shared/credential-actions.ts";
import { securityFingerprint } from "./security/resources.ts";
import { executeHttpsCredentialAction, type CredentialActionExecutor } from "./security/credential-action-https.ts";
import { currentRequestIdentity } from "./request-identity.ts";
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
  credentialAction?: CredentialActionDefinition;
  approvalFields: SecretField[];
  permissionSource?: {kind:'app'|'plugin';id:string};
  sourceAgentId?: string;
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
  agentId?: string;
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
  approverId?: string;
  approvalScope?: GrantScope;
  cleanup: () => void;
};

export type SecretAuthorization = {
  evaluate(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest): PermissionEffect;
  approve(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest, scope: GrantScope, automaticId?: string): void;
  evaluateAutomatic?(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest): { effect: PermissionEffect; grants: string[] };
  revokeAutomatic?(runtime: SecretBrokerRuntime, id: string): void;
  setPermission?(runtime: SecretBrokerRuntime, request: SecretBrokerPendingRequest, allowed: boolean): void;
  approvedActions?(runtime: SecretBrokerRuntime, name?: string): ApprovedCredentialAction[];
};
type ApprovedCredentialAction = { id: string; definition: CredentialActionDefinition; secretRef: SecretRef };
export type CredentialActionSource = Pick<SecretBrokerRuntime, "projectId" | "projectPath"> & { agentId: string; sessionId?: string };
const credentialActionRuntime = "pinory-credential-actions";
const unavailableAction = () => new SecretBrokerError(403, "此操作没有来源 Agent 的有效凭据授权，或凭据已变更");

function actionRuntime(source: CredentialActionSource): SecretBrokerRuntime {
  return { ...source, pluginId: credentialActionRuntime, runtimeId: randomUUID(), token: "",
    chain: [{ kind: "runtime", id: credentialActionRuntime, label: "凭据授权操作" }],
    permissions: [{ provider: "*", actions: [credentialActionOperation] }] };
}

function actionBinding(runtime: SecretBrokerRuntime, { definition, secretRef }: ApprovedCredentialAction): SecretBrokerPendingRequest {
  return { id: randomUUID(), projectId: runtime.projectId, pluginId: runtime.pluginId,
    runtimeId: runtime.runtimeId, secretRef, field: "secret", action: credentialActionOperation, credentialAction: definition,
    origin: new URL(definition.url).origin, sourceAgentId: runtime.agentId, approvalFields: ["secret"],
    createdAt: new Date().toISOString(), expiresAt: null };
}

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
type SecretAutomation = {
  save(projectPath: string, id: string, request: SecretBrokerPendingRequest): Promise<void>;
  load(projectPath: string, id: string, request: SecretBrokerPendingRequest): Promise<string | undefined>;
  remove(id: string): Promise<void>;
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
  private readonly automaticConfirmations = new Set<string>();
  private readonly actionWaiters = new Map<string, () => void>();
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
  private readonly automation?: SecretAutomation;

  constructor(
    resolveSecret: SecretBrokerResolver,
    pendingRequestTtlMs = defaultPendingRequestTtlMs,
    secretLeaseTtlMs = defaultSecretLeaseTtlMs,
    authorization: SecretAuthorization = createMemorySecretAuthorization(),
    readiness?: SecretReadiness,
    automation?: SecretAutomation,
  ) {
    this.resolveSecret = resolveSecret;
    this.pendingRequestTtlMs = pendingRequestTtlMs;
    this.secretLeaseTtlMs = secretLeaseTtlMs;
    this.authorization = authorization;
    this.readiness = readiness;
    this.automation = automation;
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
    return this.createRequest(token, input);
  }

  private createRequest(token: string, input: unknown, credentialAction?: CredentialActionDefinition): SecretBrokerPendingRequest {
    this.cleanupExpired();
    const request = readBrokerRequest(input);
    const runtime = this.authorizeRuntime(token, request.runtimeId);
    if (
      request.projectId !== runtime.projectId
      || request.pluginId !== runtime.pluginId
      || !this.isPermissionAllowed(runtime, request.secretRef, request.action)
      || (request.action === credentialActionOperation) !== Boolean(credentialAction)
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
      ...(credentialAction ? { credentialAction, approverId: currentRequestIdentity()?.userId } : {}),
      approvalFields: [request.field],
      permissionSource: extensionPermission({capability:'secret.use',principal:{chain:runtime.chain??[{kind:'plugin',id:runtime.pluginId}]}})?.source,
      sourceAgentId: runtime.agentId,
      confirmed: false,
      createdAt: new Date(now).toISOString(),
      expiresAt: timeoutMs === null ? null : new Date(now + timeoutMs).toISOString(), timeoutMs,
      cleanup: () => {}
    };
    const effect = this.authorization.evaluate(runtime, pending);
    if (effect === "deny") throw new SecretBrokerError(403, "Credential use is denied by the current permission mode");
    pending.confirmed = !credentialAction && effect === "allow";
    const deadline = userWaitDeadline(timeoutMs, () => this.removePending(pending.id));
    const endWait = this.runtimeWaits.get(runtime.runtimeId)!(() => this.removePending(pending.id));
    pending.cleanup = () => { deadline.dispose(); endWait(); };
    this.pending.set(pending.id, pending);
    return toPendingSnapshot(pending);
  }

  listPending(projectId: string): SecretBrokerPendingRequest[] {
    this.cleanupExpired();
    const user = currentRequestIdentity()?.userId;
    for (const request of this.pending.values()) {
      if (request.projectId !== projectId || request.approverId && request.approverId !== user) continue;
      const runtime = this.runtimes.get(request.runtimeId);
      if (runtime) {
        const effect = this.authorization.evaluate(runtime, request);
        if (effect === "deny") this.removePending(request.id);
        else if (!request.credentialAction) request.confirmed = effect === "allow" || request.approvalScope === "once" && request.confirmed;
      }
    }
    const visible = [...this.pending.values()]
      .filter((request) => request.projectId === projectId && !request.confirmed && (!request.approverId || request.approverId === user))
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
    if (request.credentialAction) throw new SecretBrokerError(400, "请在审批中明确允许 Agent 自动执行这项操作");
    const runtime = this.runtimes.get(request.runtimeId);
    if (!runtime) throw new SecretBrokerError(401, "Secret runtime is unavailable");
    for (const row of this.selectBindingRequests(request, fields)) {
      this.authorization.approve(runtime, row, scope);
      row.approvalScope = scope; row.confirmed = true;
    }
    return toPendingSnapshot(request);
  }

  async confirmAutomatic(projectId: string, requestId: string, fields?: SecretField[]): Promise<SecretBrokerPendingRequest> {
    const request = this.readPendingForProject(projectId, requestId);
    const runtime = this.runtimes.get(request.runtimeId);
    const automation = this.automation;
    if (!runtime?.agentId || !request.origin || !automation)
      throw new SecretBrokerError(400, "自动使用凭据必须明确来源 Agent 和目标网站");
    const rows = this.selectBindingRequests(request, fields);
    if (rows.some(row => this.automaticConfirmations.has(row.id)))
      throw new SecretBrokerError(409, "这条凭据审批正在保存，请稍后重试");
    const epoch = this.providerEpochs.get(request.secretRef.provider) ?? 0;
    const staged = rows.map(row => ({ row, id: randomUUID() }));
    for (const { row } of staged) this.automaticConfirmations.add(row.id);
    try {
      for (const { row, id } of staged) await automation.save(runtime.projectPath, id, row);
      this.cleanupExpired();
      if ((this.providerEpochs.get(request.secretRef.provider) ?? 0) !== epoch ||
          this.runtimes.get(runtime.runtimeId) !== runtime || rows.some(row => this.pending.get(row.id) !== row))
        throw new SecretBrokerError(410, "凭据或审批已变更，请重新发起请求");
      for (const { row, id } of staged) {
        this.authorization.approve(runtime, row, "project", id);
        row.approvalScope = "project"; row.confirmed = true;
      }
      this.actionWaiters.get(request.id)?.();
      return toPendingSnapshot(request);
    } catch (error) {
      await Promise.allSettled(staged.map(({ id }) => automation.remove(id)));
      for (const { id } of staged) this.authorization.revokeAutomatic?.(runtime, id);
      throw error;
    } finally {
      for (const { row } of staged) this.automaticConfirmations.delete(row.id);
    }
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
    if (request.credentialAction) throw new SecretBrokerError(400, "请在审批中确认或拒绝这项具体操作");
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
      || pending.credentialAction
    ) {
      throw new SecretBrokerError(403, "Secret request does not belong to this runtime");
    }
    const automatic = this.automation && runtime.agentId ? this.authorization.evaluateAutomatic?.(runtime, pending) : undefined;
    const effect = automatic?.effect ?? this.authorization.evaluate(runtime, pending);
    if (effect === "deny") throw new SecretBrokerError(403, "Credential authorization is no longer active");
    pending.confirmed = effect === "allow" || pending.approvalScope === "once" && pending.confirmed;
    if (!pending.confirmed) throw new SecretBrokerError(409, "Secret request is not confirmed");
    const task = pending.taskId ? this.readTask(runtime.runtimeId, pending.taskId) : undefined;
    const providerEpoch = this.providerEpochs.get(pending.secretRef.provider) ?? 0;
    let ready = true, approvedValue: string | undefined, automaticGrantId: string | undefined;
    try {
      if (this.automation) for (const id of automatic?.grants ?? []) {
        approvedValue = await this.automation.load(runtime.projectPath, id, pending);
        if (approvedValue !== undefined) { automaticGrantId = id; break; }
      }
      if (approvedValue === undefined && this.readiness) ready = await this.readiness.ensure(runtime, pending);
    }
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
    if (this.pending.get(pending.id) !== pending ||
      (automaticGrantId ? !this.authorization.evaluateAutomatic?.(runtime, pending).grants.includes(automaticGrantId)
        : !this.authorizationActive(runtime, pending))
      || (this.providerEpochs.get(pending.secretRef.provider) ?? 0) !== providerEpoch) {
      this.readiness?.cancel(pending.id);
      throw new SecretBrokerError(410, "Secret request has ended or authorization changed");
    }
    this.removePending(pending.id);
    try {
      const value = approvedValue ?? await this.resolveSecret(runtime.projectPath, pending.secretRef, { field: pending.field });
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

  credentialActionNames(source: CredentialActionSource, provider?: string): string[] {
    const runtime = actionRuntime(source);
    return [...new Set(this.authorization.approvedActions?.(runtime)
      .filter(entry => (provider === undefined || entry.secretRef.provider === provider) &&
        this.authorization.evaluateAutomatic?.(runtime, actionBinding(runtime, entry)).grants.includes(entry.id))
      .map(entry => entry.definition.name) ?? [])].sort();
  }

  /** Trusted Core consumers only. Detached execution must not request approval or unlock. */
  async inheritedBrowserField(
    source: CredentialActionSource, chain: PrincipalRef[], secretRef: SecretRef, field: SecretField,
    origin: string, assertAllowed: () => void, signal: AbortSignal, checkOnly = false,
  ): Promise<string | undefined> {
    const runtime = { ...source, chain, pluginId: "pinory-browser", runtimeId: randomUUID(), token: "", permissions: [] };
    const pending: SecretBrokerPendingRequest = {
      id: randomUUID(), projectId: source.projectId, sourceAgentId: source.agentId,
      pluginId: runtime.pluginId, runtimeId: runtime.runtimeId, secretRef, field,
      action: "browser_type", origin, approvalFields: [field], createdAt: new Date().toISOString(), expiresAt: null,
    };
    const grants = () => this.authorization.evaluateAutomatic?.(runtime, pending).grants ?? [];
    signal.throwIfAborted();
    assertAllowed();
    const automation = this.automation;
    if (!automation || secretRef.provider !== "local" || !chain.some(ref => ref.kind === "skill" && ref.fingerprint))
      throw unavailableAction();
    const epoch = this.providerEpochs.get(secretRef.provider) ?? 0;
    for (const id of grants()) {
      const value = await automation.load(source.projectPath, id, pending);
      signal.throwIfAborted();
      assertAllowed();
      if ((this.providerEpochs.get(secretRef.provider) ?? 0) !== epoch || !grants().includes(id))
        throw unavailableAction();
      if (value) return checkOnly ? undefined : value;
    }
    throw unavailableAction();
  }

  /** Only an interactive source Agent may propose a new, exact operation. */
  async prepareCredentialAction(source: CredentialActionSource, input: unknown, reference: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!currentRequestIdentity()?.userId) throw new SecretBrokerError(403, "请登录后在来源 Agent 中准备凭据操作");
    if (!this.automation) throw new SecretBrokerError(503, "此宿主未配置凭据自动使用");
    const definition = credentialActionDefinition.parse(input), secretRef = readSecretRef(reference);
    if (!secretRef) throw new SecretBrokerError(400, "请选择一条保险库凭据");
    const runtime = actionRuntime(source);
    const existing = this.authorization.approvedActions?.(runtime, definition.name) ?? [];
    if (existing.some(item => securityFingerprint([item.definition, item.secretRef]) !== securityFingerprint([definition, secretRef])) ||
      [...this.pending.values()].some(item => item.projectId === source.projectId && item.sourceAgentId === source.agentId &&
        item.credentialAction?.name === definition.name))
      throw new SecretBrokerError(409, "这个操作名已在使用，请先撤销旧授权或换一个名称");
    const token = this.registerRuntime(runtime);
    try {
      const pending = this.createRequest(token, { ...runtime, secretRef, action: credentialActionOperation,
        nonce: randomUUID(), origin: new URL(definition.url).origin }, definition);
      const row = this.pending.get(pending.id)!;
      await new Promise<void>((resolve, reject) => {
        const dispose = row.cleanup;
        const abort = () => this.removePending(row.id);
        row.cleanup = () => {
          this.actionWaiters.delete(row.id);
          signal.removeEventListener("abort", abort);
          dispose();
          reject(new SecretBrokerError(410, "凭据操作没有获批，或请求已经结束"));
        };
        this.actionWaiters.set(row.id, resolve);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      });
      for (const item of existing) this.authorization.revokeAutomatic?.(runtime, item.id);
      return { name: definition.name };
    } finally { this.revokeRuntime(runtime.runtimeId); }
  }

  /** Host-only: executes the approved operation and never returns a credential lease. */
  async runCredentialAction(source: CredentialActionSource, name: string, assertSource: (provider: string) => void, signal: AbortSignal,
    execute: CredentialActionExecutor = executeHttpsCredentialAction) {
    const runtime = actionRuntime(source);
    const entry = this.authorization.approvedActions?.(runtime, credentialActionName.parse(name))[0];
    if (!entry || !this.automation) throw unavailableAction();
    const { id, definition, secretRef } = entry;
    const pending = actionBinding(runtime, entry);
    const epoch = this.providerEpochs.get(secretRef.provider) ?? 0;
    const assertAllowed = () => {
      signal.throwIfAborted();
      assertSource(secretRef.provider);
      if ((this.providerEpochs.get(secretRef.provider) ?? 0) !== epoch ||
        !this.authorization.evaluateAutomatic?.(runtime, pending).grants.includes(id)) throw unavailableAction();
    };
    assertAllowed();
    const value = await this.automation.load(runtime.projectPath, id, pending).catch(() => undefined);
    assertAllowed();
    if (!value) throw unavailableAction();
    const result = await execute(definition, value, assertAllowed, signal);
    assertAllowed();
    return result;
  }

  private readPendingForProject(projectId: string, requestId: string): PendingSecretRequest {
    this.cleanupExpired();
    const request = this.pending.get(requestId);
    if (!request || request.projectId !== projectId || request.approverId && request.approverId !== currentRequestIdentity()?.userId)
      throw new SecretBrokerError(404, "Secret request was not found");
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
  return JSON.stringify([request.runtimeId, request.projectId, request.taskId, request.secretRef.provider, request.secretRef.id, request.action, request.origin, request.credentialAction?.name]);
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
  const { nonce: _nonce, confirmed: _confirmed, cleanup: _cleanup, approvalScope: _approvalScope, approverId: _approverId, ...snapshot } = request;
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

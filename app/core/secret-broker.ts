import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { registerMcpRuntimeSensitiveValues, removeMcpRuntimeSensitiveValues } from "./mcp-runtime-registry.ts";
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
  createdAt: string;
  expiresAt: string;
};

export type SecretBrokerLease = {
  value: string;
  leaseId: string;
  expiresAt: string;
};

type SecretBrokerRuntime = {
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
};

type SecretLease = {
  id: string;
  runtimeId: string;
  value: string;
  expiresAt: string;
  timer: ReturnType<typeof setTimeout>;
};

type SecretBrokerResolver = (
  projectPath: string,
  secretRef: SecretRef,
  options: SecretResolveOptions
) => Promise<string>;

const defaultPendingRequestTtlMs = 2 * 60_000;
const defaultSecretLeaseTtlMs = 60_000;
const noncePattern = /^[A-Za-z0-9_-]{16,256}$/;

export class SecretBroker {
  private readonly runtimes = new Map<string, SecretBrokerRuntime>();
  private readonly pending = new Map<string, PendingSecretRequest>();
  private readonly usedNonces = new Map<string, Set<string>>();
  private readonly leases = new Map<string, SecretLease>();
  private readonly resolveSecret: SecretBrokerResolver;
  private readonly pendingRequestTtlMs: number;
  private readonly secretLeaseTtlMs: number;

  constructor(
    resolveSecret: SecretBrokerResolver,
    pendingRequestTtlMs = defaultPendingRequestTtlMs,
    secretLeaseTtlMs = defaultSecretLeaseTtlMs
  ) {
    this.resolveSecret = resolveSecret;
    this.pendingRequestTtlMs = pendingRequestTtlMs;
    this.secretLeaseTtlMs = secretLeaseTtlMs;
  }

  registerRuntime(options: {
    projectId: string;
    projectPath: string;
    pluginId: string;
    runtimeId: string;
    permissions: SecretPermission[];
  }): string {
    this.cleanupExpired();
    this.revokeRuntime(options.runtimeId);
    const token = randomBytes(32).toString("base64url");
    this.runtimes.set(options.runtimeId, { ...options, token });
    return token;
  }

  revokeRuntime(runtimeId: string): void {
    this.runtimes.delete(runtimeId);
    this.usedNonces.delete(runtimeId);
    for (const [id, request] of this.pending) {
      if (request.runtimeId === runtimeId) this.pending.delete(id);
    }
    for (const lease of this.leases.values()) {
      if (lease.runtimeId === runtimeId) this.releaseLease(lease);
    }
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
    const runtimeNonces = this.usedNonces.get(runtime.runtimeId) ?? new Set<string>();
    if (runtimeNonces.has(request.nonce)) throw new SecretBrokerError(409, "Secret request nonce was already used");
    runtimeNonces.add(request.nonce);
    this.usedNonces.set(runtime.runtimeId, runtimeNonces);
    const now = Date.now();
    const pending: PendingSecretRequest = {
      id: randomUUID(),
      projectId: runtime.projectId,
      pluginId: runtime.pluginId,
      runtimeId: runtime.runtimeId,
      secretRef: request.secretRef,
      field: request.field,
      action: request.action,
      nonce: request.nonce,
      confirmed: false,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.pendingRequestTtlMs).toISOString()
    };
    this.pending.set(pending.id, pending);
    return toPendingSnapshot(pending);
  }

  listPending(projectId: string): SecretBrokerPendingRequest[] {
    this.cleanupExpired();
    return [...this.pending.values()]
      .filter((request) => request.projectId === projectId && !request.confirmed)
      .map(toPendingSnapshot)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  confirm(projectId: string, requestId: string): SecretBrokerPendingRequest {
    const request = this.readPendingForProject(projectId, requestId);
    request.confirmed = true;
    return toPendingSnapshot(request);
  }

  deny(projectId: string, requestId: string): void {
    this.readPendingForProject(projectId, requestId);
    this.pending.delete(requestId);
  }

  async consume(token: string, input: unknown): Promise<SecretBrokerLease> {
    this.cleanupExpired();
    const request = readBrokerConsumeRequest(input);
    const runtime = this.authorizeRuntime(token, request.runtimeId);
    const pending = this.pending.get(request.requestId);
    if (!pending || !pending.confirmed) throw new SecretBrokerError(409, "Secret request is not confirmed");
    if (
      pending.runtimeId !== runtime.runtimeId
      || pending.projectId !== runtime.projectId
      || pending.pluginId !== runtime.pluginId
      || pending.nonce !== request.nonce
    ) {
      throw new SecretBrokerError(403, "Secret request does not belong to this runtime");
    }
    this.pending.delete(pending.id);
    try {
      const value = await this.resolveSecret(runtime.projectPath, pending.secretRef, { field: pending.field });
      if (typeof value !== "string" || value.length === 0) throw new Error("empty secret");
      if (this.runtimes.get(runtime.runtimeId) !== runtime || !tokensEqual(token, runtime.token)) {
        throw new SecretBrokerError(401, "Secret broker runtime is no longer active");
      }
      registerMcpRuntimeSensitiveValues(runtime.runtimeId, [value]);
      const lease = this.createLease(runtime.runtimeId, value);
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

  private authorizeRuntime(token: string, runtimeId: string): SecretBrokerRuntime {
    const runtime = this.runtimes.get(runtimeId);
    if (!runtime || !tokensEqual(token, runtime.token)) throw new SecretBrokerError(401, "Secret broker credentials are invalid");
    return runtime;
  }

  private isPermissionAllowed(runtime: SecretBrokerRuntime, secretRef: SecretRef, action: string): boolean {
    return runtime.permissions.some((permission) => {
      if (!permission.actions.includes(action)) return false;
      if (permission.secretRef) return sameSecretRef(permission.secretRef, secretRef);
      return permission.provider === "*" || permission.provider === secretRef.provider;
    });
  }

  private createLease(runtimeId: string, value: string): SecretLease {
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + this.secretLeaseTtlMs).toISOString();
    const timer = setTimeout(() => {
      const lease = this.leases.get(id);
      if (lease) this.releaseLease(lease);
    }, this.secretLeaseTtlMs);
    timer.unref?.();
    const lease = { id, runtimeId, value, expiresAt, timer };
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
    for (const [id, request] of this.pending) {
      if (Date.parse(request.expiresAt) <= now) this.pending.delete(id);
    }
    for (const lease of this.leases.values()) {
      if (Date.parse(lease.expiresAt) <= now) this.releaseLease(lease);
    }
  }
}

export class SecretBrokerError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

declare global {
  var __piAgentUiSecretBroker: SecretBroker | undefined;
}

export function configureSecretBroker(broker: SecretBroker): void {
  globalThis.__piAgentUiSecretBroker = broker;
}

export function secretBroker(): SecretBroker {
  const broker = globalThis.__piAgentUiSecretBroker;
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
} {
  if (!isRecord(value)) throw new SecretBrokerError(400, "Invalid secret broker request");
  const projectId = readNonEmptyString(value.projectId);
  const pluginId = readNonEmptyString(value.pluginId);
  const runtimeId = readNonEmptyString(value.runtimeId);
  const secretRef = readSecretRef(value.secretRef);
  const field = value.field === undefined ? "secret" : readSecretField(value.field);
  const action = readSecretAction(value.action);
  const nonce = readNonce(value.nonce);
  if (!projectId || !pluginId || !runtimeId || !secretRef || !field || !action || !nonce) {
    throw new SecretBrokerError(400, "Invalid secret broker request");
  }
  return { projectId, pluginId, runtimeId, secretRef, field, action, nonce };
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
  const { nonce: _nonce, confirmed: _confirmed, ...snapshot } = request;
  return snapshot;
}

function tokensEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

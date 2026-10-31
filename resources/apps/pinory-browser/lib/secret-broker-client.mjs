import { randomBytes } from "node:crypto";

const brokerEnvironmentNames = {
  url: "PINORY_SECRET_BROKER_URL",
  runtimeId: "PINORY_SECRET_BROKER_RUNTIME_ID",
  token: "PINORY_SECRET_BROKER_TOKEN",
  projectId: "PINORY_SECRET_BROKER_PROJECT_ID",
  pluginId: "PINORY_SECRET_BROKER_PLUGIN_ID"
};
const providerPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const defaultApprovalTimeoutMs = 30_000;
const consumePollMs = 400;
const secretFields = new Set(["secret", "username"]);
let hostTransport;
export function setSecretHostTransport(transport) { hostTransport = transport; }

export function normalizeSecretRef(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => !["source", "provider", "id"].includes(key))) return null;
  if (value.source !== "provider") return null;
  const provider = String(value.provider ?? "").trim().toLowerCase();
  const id = String(value.id ?? "").trim();
  if (!providerPattern.test(provider) || !id || id.length > 2048) return null;
  return { source: "provider", provider, id };
}

export function normalizeSecretField(value) {
  if (value === undefined) return "secret";
  const field = String(value).trim();
  return secretFields.has(field) ? field : null;
}

export function isSecretBinding(value) {
  return normalizeSecretBinding(value) !== null;
}

export function normalizeSecretBinding(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => !["secretRef", "field"].includes(key))) return null;
  const secretRef = normalizeSecretRef(value.secretRef);
  const field = normalizeSecretField(value.field);
  if (!secretRef || !field) return null;
  return { secretRef, ...(field === "secret" ? {} : { field }) };
}

export function redactSensitiveError(error, sensitiveValue) {
  const value = typeof sensitiveValue === "string" ? sensitiveValue : "";
  if (!value) return error;
  const redact = (text) => String(text).split(value).join("[REDACTED]");
  if (!error || typeof error !== "object") return new Error(redact(error));
  try {
    if (typeof error.message === "string") error.message = redact(error.message);
    if (typeof error.stack === "string") error.stack = redact(error.stack);
  } catch {
    return new Error(redact(error?.message ?? error));
  }
  redactStructuredStrings(error, redact, new Set(), 0);
  return error;
}

export function assertSecretBrokerAvailable(options = {}) {
  readBrokerEnvironment(options.env ?? process.env);
}

export async function acquireSecretLease(secretRefInput, action, options = {}) {
  const secretRef = normalizeSecretRef(secretRefInput);
  if (!secretRef) throw new Error("secretRef is invalid");
  const field = normalizeSecretField(options.field);
  if (!field) throw new Error("secret field must be secret or username");
  const broker = readBrokerEnvironment(options.env ?? process.env);
  const nonce = randomBytes(24).toString("base64url");
  const request = await brokerPost(broker, "/api/_secret-broker/request", {
    projectId: broker.projectId,
    pluginId: broker.pluginId,
    runtimeId: broker.runtimeId,
    secretRef,
    action,
    field,
    ...(options.taskId ? { taskId: options.taskId } : {}),
    ...(options.origin ? { origin: options.origin } : {}),
    nonce, timeoutMs: options.timeoutMs === null ? null : options.timeoutMs ?? defaultApprovalTimeoutMs
  }, options.signal);
  const requestId = String(request?.request?.id ?? "");
  if (!requestId) throw new Error("Secret Broker did not create an approval request");
  options.reportProgress?.({ progress: 0, total: 1, message: "Waiting for SecretRef approval in PiAgentUI" });
  const deadline = options.timeoutMs === null ? Infinity : Date.now() + Number(options.timeoutMs ?? defaultApprovalTimeoutMs);
  while (Date.now() < deadline) {
    assertNotAborted(options.signal);
    const response = await brokerFetch(broker, "/api/_secret-broker/consume", {
      runtimeId: broker.runtimeId,
      requestId,
      nonce
    }, options.signal);
    if (response.status === 200) {
      const lease = await response.json();
      const value = typeof lease?.value === "string" ? lease.value : "";
      const leaseId = String(lease?.leaseId ?? "");
      if (!value || !leaseId) throw new Error("Secret Broker returned an invalid lease");
      options.reportProgress?.({ progress: 1, total: 1, message: "SecretRef approved" });
      return createLeaseHandle(broker, leaseId, value);
    }
    if (response.status !== 409) throw await brokerError(response, "Secret Broker could not consume the approved reference");
    await sleepWithSignal(consumePollMs, options.signal);
  }
  throw new Error("SecretRef approval timed out");
}

// Each workflow owns a child scope. It is opened only if a secret is actually used.
export function createTaskSecretResolver(options = {}) {
  let taskPromise;
  let ended = false;
  const resolver = async (secretRef, action = "browser_type", resolveOptions = {}) => {
    if (ended) throw new Error("Secret task has ended");
    taskPromise ??= startSecretTask(options);
    const task = await taskPromise;
    if (ended) throw new Error("Secret task has ended");
    return await acquireSecretLease(secretRef, action, { ...options, ...resolveOptions, taskId: task.id });
  };
  resolver.endTask = async () => {
    if (ended) return;
    ended = true;
    if (!taskPromise) return;
    try {
      const task = await taskPromise;
      const broker = readBrokerEnvironment(options.env ?? process.env);
      await brokerPost(broker, "/api/_secret-broker/task/end", { runtimeId: broker.runtimeId, taskId: task.id });
    } catch {
      // Host task/runtime revocation and the scope lifetime also bound interrupted workers.
    }
  };
  return resolver;
}

async function startSecretTask(options) {
  const broker = readBrokerEnvironment(options.env ?? process.env);
  const response = await brokerPost(broker, "/api/_secret-broker/task/start", {
    runtimeId: broker.runtimeId,
    ...(options.taskId ? { parentTaskId: options.taskId } : {})
  }, options.signal);
  if (!response?.task?.id) throw new Error("Secret Broker did not create a task");
  return response.task;
}

function createLeaseHandle(broker, leaseId, value) {
  let released = false;
  const handle = {
    value,
    async release() {
      if (released) return;
      released = true;
      try {
        await brokerPost(broker, "/api/_secret-broker/release", { runtimeId: broker.runtimeId, leaseId });
      } catch {
        // Broker leases expire and are redacted even when worker shutdown interrupts release.
      }
      handle.value = "";
      value = "";
    }
  };
  return handle;
}

function readBrokerEnvironment(env) {
  const broker = Object.fromEntries(Object.entries(brokerEnvironmentNames).map(([key, name]) => [key, String(env[name] ?? "").trim()]));
  if (!broker.url || !broker.runtimeId || !broker.token || !broker.projectId || !broker.pluginId) {
    throw new Error("Secret Broker is unavailable for this browser runtime");
  }
  let url;
  try { url = new URL(broker.url); } catch { throw new Error("Secret Broker URL is invalid"); }
  if (url.protocol !== "http:" || !["127.0.0.1", "::1", "localhost"].includes(url.hostname)) {
    throw new Error("Secret Broker URL must use loopback HTTP");
  }
  broker.url = url.origin;
  return broker;
}

async function brokerPost(broker, path, body, signal) {
  const response = await brokerFetch(broker, path, body, signal);
  if (!response.ok) throw await brokerError(response, "Secret Broker request failed");
  return await response.json();
}

async function brokerFetch(broker, path, body, signal) {
  if (hostTransport) return await hostTransport(broker, path, body, signal);
  return await fetch(`${broker.url}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${broker.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000)
  });
}

async function brokerError(response, fallback) {
  let message = "";
  try { message = String((await response.json())?.error ?? ""); } catch { /* Ignore invalid error bodies. */ }
  return new Error(message && message.length <= 300 ? message : `${fallback}: HTTP ${response.status}`);
}

async function sleepWithSignal(milliseconds, signal) {
  assertNotAborted(signal);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(finish, milliseconds);
    const onAbort = () => finish(abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    function finish(error) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    }
  });
}

function assertNotAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function abortError() {
  const error = new Error("SecretRef request was cancelled");
  error.name = "AbortError";
  return error;
}

function redactStructuredStrings(value, redact, seen, depth) {
  if (!value || typeof value !== "object" || seen.has(value) || depth > 4 || seen.size >= 200) return;
  seen.add(value);
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (typeof item === "string") {
      try { value[key] = redact(item); } catch { /* Ignore read-only error metadata. */ }
    } else {
      redactStructuredStrings(item, redact, seen, depth + 1);
    }
  }
}

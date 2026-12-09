import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync } from "node:fs";
import { agentDir, projectBackgroundDb, projectBackgroundRepairsDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { listProjects } from "./project-store.ts";
import { findExtensionResource } from "./extension-index.ts";
import { readExtensionBackgroundState } from "./extension-settings.ts";
import { extensionRevision } from "./extension-diagnostics.ts";
import { ExtensionBackgroundScheduler } from "./extension-background-scheduler.ts";
import { BackgroundStorage, retireIdleBackgroundStorage } from "./extension-background-storage.ts";
import type { StoredBackgroundExecution, StoredBackgroundPlan } from "./extension-background-store.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import type { BackgroundPlanInput, BackgroundPlanResult, BackgroundScheduleResult, BackgroundAccountInput, BackgroundAccountBinding } from "../../resources/extension-runtime/background-contract.ts";
import type { ExtensionWork, ExtensionWorkOptions } from "./extension-ai.ts";
import { BackgroundRegistrationRepairs } from "./extension-background-repairs.ts";

type Owner = { projectDir: string; extensionId: string; extensionKind: ExtensionKind };
const schedulers = new Map<string, ExtensionBackgroundScheduler>();
const schedulerKey = (projectDir: string) => process.platform === "win32" ? resolve(projectDir).toLowerCase() : resolve(projectDir);
let hostStopping = false;
const registrationRepairs = new Map<string, BackgroundRegistrationRepairs>();
const receiverOwners = new Map<string, Owner>();
type OwnerSelector = { projectDir: string; extensionId?: string; extensionKind?: ExtensionKind };
const matchesOwner = (owner: Owner, selector: OwnerSelector) => pathKey(owner.projectDir) === pathKey(selector.projectDir)
  && (!selector.extensionId || owner.extensionId === selector.extensionId) && (!selector.extensionKind || owner.extensionKind === selector.extensionKind);
const registrations = new Set<{ owner: Owner; cancelled: boolean; done: Promise<void> }>();
const removingOwners = new Set<OwnerSelector>();
const globalExecutionCounts = new Map<string, number>();
let globalRunning = 0;
let globalRegistrations = 0;
const executionWaiters: Array<{ work: StoredBackgroundExecution; signal: AbortSignal; resolve: (release: () => void) => void; reject: (error: Error) => void; abort: () => void }> = [];
function acquireGlobalExecutionSlot(work: StoredBackgroundExecution, signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const waiter = { work, signal, resolve, reject, abort: () => {} };
    waiter.abort = () => { const index = executionWaiters.indexOf(waiter); if (index >= 0) executionWaiters.splice(index, 1); reject(signal.reason instanceof Error ? signal.reason : new Error("Background execution cancelled")); };
    signal.addEventListener("abort", waiter.abort, { once: true });
    executionWaiters.push(waiter); drainGlobalExecutionSlots();
  });
}
function drainGlobalExecutionSlots(): void {
  for (let index = 0; index < executionWaiters.length;) {
    const waiter = executionWaiters[index]!;
    if (waiter.signal.aborted) { executionWaiters.splice(index, 1); continue; }
    const projectKey = waiter.work.projectKey, projectRunning = globalExecutionCounts.get(projectKey) ?? 0;
    const canRun = waiter.work.registration ? globalRegistrations < 2 : globalRunning < 4 && projectRunning < 2;
    if (!canRun) { index++; continue; }
    executionWaiters.splice(index, 1); waiter.signal.removeEventListener("abort", waiter.abort);
    if (waiter.work.registration) globalRegistrations++; else { globalRunning++; globalExecutionCounts.set(projectKey, projectRunning + 1); }
    let released = false;
    waiter.resolve(() => {
      if (released) return; released = true;
      if (waiter.work.registration) globalRegistrations--;
      else { globalRunning--; const count = (globalExecutionCounts.get(projectKey) ?? 1) - 1; if (count) globalExecutionCounts.set(projectKey, count); else globalExecutionCounts.delete(projectKey); }
      drainGlobalExecutionSlots();
    });
  }
}
function repairs(projectDir: string) {
  const key = schedulerKey(projectDir);
  let value = registrationRepairs.get(key);
  if (!value) { value = new BackgroundRegistrationRepairs(projectBackgroundRepairsDir(projectDir), enqueueExtensionRegistration); registrationRepairs.set(key, value); }
  return value;
}
export function retainExtensionReceiver(key: string, owner?: Owner): void {
  if (owner) receiverOwners.set(key, owner); else receiverOwners.delete(key);
}
const identifier = (value: unknown): string => { if (typeof value !== "string" || !value.length || value.length > 160 || /[\u0000-\u001f]/.test(value)) throw new Error("Invalid background identifier"); return value; };
const planKey = (owner: Owner, serviceId: string, planId: string) => JSON.stringify([pathKey(owner.projectDir), owner.extensionKind, owner.extensionId, identifier(serviceId), identifier(planId)]);

export function extensionBackgroundEnabled(owner: Owner): boolean {
  const namespace = owner.extensionKind === "app" ? "apps" : "plugins";
  return readExtensionBackgroundState(owner.projectDir, agentDir, namespace, owner.extensionId).projectBackgroundEnabled;
}
function resourceFor(owner: Owner) {
  return findExtensionResource({ cwd: owner.projectDir, agentDir, kind: owner.extensionKind, id: owner.extensionId, includeDisabled: true });
}
async function valid(plan: StoredBackgroundPlan): Promise<boolean> {
  try {
    if (plan.account && !await currentAccount(plan, plan.account)) return false;
    const resource = resourceFor(plan);
    return Boolean(resource?.enabled && !resource.error && extensionBackgroundEnabled(plan) && pathKey(resource.path) === pathKey(plan.packagePath)
      && extensionRevision(resource.path) === plan.revision && resource.manifest.projectServices[plan.serviceId]?.mode === "scheduled");
  } catch { return false; }
}
async function execute(work: StoredBackgroundExecution, signal: AbortSignal): Promise<BackgroundPlanResult> {
  const resource = resourceFor(work)!, service = resource.manifest.projectServices[work.serviceId]!;
  const { callExtensionModuleJson, fetchExtensionModule } = await import("./extension-module-host.ts");
  const body = {
    planId: work.planId, executionId: work.executionId, scheduledAt: work.scheduledAt, attempt: work.attempt, payload: work.payload,
    ...(work.continuation ? { continuation: work.continuation } : {})
  };
  const context = { projectDir: work.projectDir, background: true, signal, taskId: work.executionId };
  // Registration only rebuilds the local schedule. Gate the actual network job
  // before handing it to a potentially already-running package process.
  if (!work.registration && service.network === "allow") {
    const { authorizeNonInteractiveExecution } = await import("./execution-policy.ts");
    await authorizeNonInteractiveExecution({ ...context, capability:"network-access",source:work.extensionKind,
      extensionId:work.extensionId,extensionKind:work.extensionKind,operation:`${work.extensionKind}.service.network`,
      chain:[{kind:"project",id:work.projectDir},{kind:work.extensionKind,id:work.extensionId,label:resource.manifest.name}],
      resourceKind:work.extensionKind,resource:`${work.extensionId}:${work.serviceId}` });
  }
  if (service.api) {
    const api = resource.manifest.serverApis[service.api]!;
    const response = await fetchExtensionModule({ ...work, entry: join(work.packagePath, api.entry), handler: api.handler, apiId: service.api,
      mode: "http", backend: Boolean(api.process), context }, new Request(new URL(work.registration ? service.start : service.run!, "http://pinory.business"),
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }));
    const { readServiceResponse } = await import("./security/extension-service-response.ts");
    return await readServiceResponse(response);
  }
  return await callExtensionModuleJson({ ...work, entry: join(work.packagePath, service.entry), handler: work.registration ? service.start : service.run!,
    mode: "json", context }, body);
}
/** Enqueue preparation before running extension code. Failure remains durable
 * and retries with bounded backoff, including across a host restart. */
export async function requestExtensionRegistration(owner: Owner): Promise<void> {
  const outbox = repairs(owner.projectDir);
  try { await enqueueExtensionRegistration(owner); outbox.clear(owner); }
  catch (error) { outbox.defer(owner, error); console.warn("[Pinory] registration queued in repair outbox", error); }
}
async function enqueueExtensionRegistration(owner: Owner): Promise<void> {
  if ([...removingOwners].some(selector => matchesOwner(owner, selector))) return;
  const operation = { owner, cancelled: false, done: Promise.resolve() };
  registrations.add(operation);
  operation.done = Promise.resolve().then(async () => {
  if (!existsSync(owner.projectDir)) return;
  const resource = resourceFor(owner);
  if (!resource?.enabled || resource.error || !extensionBackgroundEnabled(owner)) return;
  const revision = extensionRevision(resource.path);
  for (const [serviceId, service] of Object.entries(resource.manifest.projectServices)) {
    if (service.mode !== "scheduled") continue;
    const key = JSON.stringify(["registration", pathKey(owner.projectDir), owner.extensionKind, owner.extensionId, serviceId]);
    const previous = await current(owner.projectDir).storage.call("get", key);
    if (operation.cancelled) return;
    if (previous && previous.revision === revision && pathKey(previous.packagePath) === pathKey(resource.path)) continue;
    await current(owner.projectDir).upsert({ ...owner, key, projectKey: pathKey(owner.projectDir), packagePath: resource.path, revision,
      serviceId, planId: "registration", dueAt: Date.now(), payload: {}, retry: "safe", registration: true });
  }
  }).catch(error => { if (!operation.cancelled) throw error; }).finally(() => registrations.delete(operation));
  await operation.done;
}
function current(projectDir: string): ExtensionBackgroundScheduler {
  if (hostStopping) throw new Error("Background host is stopping");
  const key = schedulerKey(projectDir);
  let scheduler = schedulers.get(key);
  if (!scheduler) {
    const storage = new BackgroundStorage(projectBackgroundDb(projectDir));
    scheduler = new ExtensionBackgroundScheduler(storage, async (work, signal) => {
      const release = await acquireGlobalExecutionSlot(work, signal);
      try { return await execute(work, signal); } finally { release(); }
    }, valid, undefined, {
    read: async id => {
      const receipt = await storage.call("receipt", id); if (!receipt) return;
      try { return (await import("./extension-ai.ts")).readExtensionWork(receipt.projectKey, id); } catch { return receipt.work; }
    },
    cancel: async id => {
      const receipt = await storage.call("receipt", id); if (!receipt) return;
      const { cancelExtensionWork, readExtensionWork } = await import("./extension-ai.ts");
      try {
        // Cancellation acknowledgement can precede actual stream termination.
        const deadline = Date.now() + 5000;
        void cancelExtensionWork(receipt.projectKey, id).catch(error => console.warn("[Pinory] Agent cancellation failed", error));
        let work = readExtensionWork(receipt.projectKey, id);
        while (!["completed", "failed", "cancelled"].includes(work.status) && Date.now() < deadline) {
          await delay(25); work = readExtensionWork(receipt.projectKey, id);
        }
        return work;
      } catch { return receipt.work; }
    }
  });
    schedulers.set(key, scheduler);
  }
  return scheduler;
}
export async function readBackgroundAgentReceipt(owner: Owner, id: string): Promise<ExtensionWork | undefined> {
  const scheduler = schedulers.get(schedulerKey(owner.projectDir));
  if (!scheduler) return;
  const receipt = await scheduler.storage.call("receipt", id);
  if (!receipt || receipt.projectKey !== pathKey(owner.projectDir) || receipt.extensionId !== owner.extensionId || receipt.extensionKind !== owner.extensionKind) return;
  return { ...receipt.work, ...owner };
}
/** Persist acceptance before starting model work. A repeated logical step
 * reads the same receipt, including after a crash, instead of resubmitting. */
export async function startBackgroundAgent(owner: Owner, executionId: string, options: ExtensionWorkOptions,
  notify?: (work: ExtensionWork) => void): Promise<ExtensionWork> {
  const step = options.background!;
  const stepId = identifier(step.stepId), fingerprint = createHash("sha256").update(JSON.stringify({
    text: options.text, agentId: options.agentId, session: options.session, sessionId: options.sessionId, createSession: options.createSession,
    tools: options.tools, context: options.context, output: options.output, state: step.state
  })).digest("hex");
  const scheduler = current(owner.projectDir);
  const { captureExtensionOrigin, releaseExtensionOrigin, startExtensionWork } = await import("./extension-ai.ts");
  const origin = captureExtensionOrigin(options);
  try {
  const { receipt, created } = await scheduler.storage.call("reserveReceipt", { executionId, stepId, projectKey: pathKey(owner.projectDir),
    agentId: origin.agentId, extensionId: owner.extensionId, extensionKind: owner.extensionKind, fingerprint, state: step.state ?? {} });
  if (!created) return { ...receipt.work, ...owner };
  try {
    const work = startExtensionWork({ ...owner, installation: options.installation, originId: origin.id, text: options.text, workId: receipt.id }, value => {
      if (["completed", "failed", "cancelled"].includes(value.status)) {
        void scheduler.storage.call("updateReceipt", receipt.id, value).then(() => scheduler.pulse()).catch(error => console.warn("[Pinory] Agent receipt persistence failed", error));
      }
      notify?.(value);
    });
    await scheduler.storage.call("updateReceipt", receipt.id, work);
    return work;
  } catch (error) {
    await scheduler.storage.call("updateReceipt", receipt.id, { ...receipt.work, status: "failed", error: String(error) });
    throw error;
  }
  } finally { try { releaseExtensionOrigin(options, origin.id); } catch { /* Accepted work consumed the captured address. */ } }
}
export async function scheduleExtensionBackground(owner: Owner, input: BackgroundPlanInput): Promise<BackgroundScheduleResult> {
  if ([...removingOwners].some(selector => matchesOwner(owner, selector))) throw new Error("Extension background execution is stopping");
  const resource = resourceFor(owner), serviceId = identifier(input.serviceId), planId = identifier(input.planId);
  if (!resource?.enabled || resource.error) throw new Error("Extension is disabled");
  if (!extensionBackgroundEnabled(owner)) return { scheduled: false, reasonCode: "BACKGROUND_DISABLED" };
  if (input.account && !await currentAccount(owner, input.account)) throw new Error("Account binding expired or belongs to another project");
  if ([...removingOwners].some(selector => matchesOwner(owner, selector))) throw new Error("Extension background execution is stopping");
  if (resource.manifest.projectServices[serviceId]?.mode !== "scheduled") throw new Error("Background entry is not declared as scheduled");
  const dueAt = input.dueAt ?? Date.now() + 5000;
  if (!Number.isSafeInteger(dueAt) || dueAt < 0 || dueAt > Date.now() + 10 * 366 * 86400_000) throw new Error("Invalid background wake time");
  try { await current(owner.projectDir).upsert({ ...owner, key: planKey(owner, serviceId, planId), projectKey: pathKey(owner.projectDir), packagePath: resource.path,
    revision: extensionRevision(resource.path), serviceId, planId, dueAt, payload: input.payload ?? {}, retry: input.retry === "safe" ? "safe" : "never",
    ...(input.account ? { account: input.account } : {}),
    ...(input.resourceKey ? { resourceKey: JSON.stringify([pathKey(resource.path), identifier(input.resourceKey)]) } : {}) });
  } catch (error) {
    let repair = "repair pending";
    await requestExtensionRegistration(owner).catch(repairError => { repair = "repair could not be saved"; console.warn("[Pinory] background repair could not be persisted", repairError); });
    throw new Error(`Business data may be saved, but background scheduling is not synchronized; ${repair}`, { cause: error });
  }
  return { scheduled: true };
}
export async function cancelExtensionBackground(owner: Owner, input: { serviceId: string; planId: string }): Promise<void> {
  try { await schedulers.get(schedulerKey(owner.projectDir))?.remove([planKey(owner, input.serviceId, input.planId)]); }
  catch (error) { await requestExtensionRegistration(owner); throw error; }
}
export async function reconcileExtensionBackground(): Promise<void> { await Promise.all([...schedulers.values()].map(scheduler => scheduler.reconcile())); }
export async function extensionBackgroundAttention(projectDir:string) {return schedulers.get(schedulerKey(projectDir))?await schedulers.get(schedulerKey(projectDir))!.storage.call("attention",projectDir):[];}
export async function resumeExtensionPermissions(projectDir:string,id?:string,safeOnly=true) {const scheduler=schedulers.get(schedulerKey(projectDir));if(!scheduler)return;await scheduler.storage.call("retryAttention",projectDir,id,safeOnly);await scheduler.pulse();}
export async function removeExtensionBackground(owner: OwnerSelector): Promise<void> {
  removingOwners.add(owner);
  try {
  const pending = [...registrations].filter(item => matchesOwner(item.owner, owner));
  for (const item of pending) item.cancelled = true;
  await Promise.allSettled(pending.map(item => item.done));
  await repairs(owner.projectDir).forget(owner);
  const scheduler = schedulers.get(schedulerKey(owner.projectDir));
  if (!scheduler) return;
  const plans = await scheduler.storage.call("plans");
  const keys = plans.filter(plan => pathKey(plan.projectDir) === pathKey(owner.projectDir)
    && (!owner.extensionId || plan.extensionId === owner.extensionId) && (!owner.extensionKind || plan.extensionKind === owner.extensionKind)).map(plan => plan.key);
  await scheduler.remove(keys); await scheduler.waitForRemoved(keys);
  } finally { removingOwners.delete(owner); }
}
export async function startExtensionBackground(): Promise<void> {
  hostStopping = false;
  await Promise.all(listProjects().filter(project => existsSync(projectBackgroundDb(project.path)) || existsSync(projectBackgroundRepairsDir(project.path)))
    .map(async project => { await current(project.path).start(); await repairs(project.path).start(); }));
}
export async function stopExtensionBackground(): Promise<void> {
  await Promise.all([...registrationRepairs.values()].map(outbox => outbox.stop()));
  registrationRepairs.clear();
  hostStopping = true;
  await Promise.all([...schedulers.values()].map(scheduler => scheduler.stop()));
  schedulers.clear();
  await retireIdleBackgroundStorage();
}
const accountKey = (owner: Owner, input: BackgroundAccountInput) => JSON.stringify([owner.extensionKind, owner.extensionId, identifier(input.namespace), identifier(input.accountId)]);
async function currentAccount(owner: Owner, binding: BackgroundAccountBinding) {
  if (pathKey(binding.projectDir) !== pathKey(owner.projectDir)) return false;
  const stored = await current(owner.projectDir).storage.call("account", { key: accountKey(owner, binding), projectKey: pathKey(owner.projectDir) });
  return stored?.generation === binding.generation;
}
export async function bindExtensionAccount(owner: Owner, input: BackgroundAccountInput): Promise<BackgroundAccountBinding> {
  if (!resourceFor(owner)?.enabled || !extensionBackgroundEnabled(owner)) throw new Error("Extension background execution is disabled");
  return await current(owner.projectDir).storage.call("bind", { ...input, key: accountKey(owner, input), projectKey: pathKey(owner.projectDir), projectDir: owner.projectDir });
}
export async function unbindExtensionAccount(owner: Owner, input: BackgroundAccountInput): Promise<void> {
  // Callers must stop the receiver first. A bound account is not inherited config.
  const { hasBackgroundService } = await import("./background-service-host.ts");
  if (hasBackgroundService(owner.projectDir, owner.extensionId, owner.extensionKind) || [...receiverOwners.values()].some(item =>
    pathKey(item.projectDir) === pathKey(owner.projectDir) && item.extensionId === owner.extensionId && item.extensionKind === owner.extensionKind)) throw new Error("Stop the account receiver before unbinding");
  await current(owner.projectDir).storage.call("unbind", { key: accountKey(owner, input), projectKey: pathKey(owner.projectDir) });
  await current(owner.projectDir).reconcile();
}

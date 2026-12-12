import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { pathKey } from "./path-utils.ts";

type ProjectGate = {
  deadline?: number;
  retired?:boolean;
  projectDir: string;
  generation: number;
  active: number;
  idleWaiters: Array<() => void>;
  transitionTail: Promise<void>;
};

type ProjectTaskContext = { id: string; key: string; gate: ProjectGate; references: number; suspended: boolean };
export type ProjectTaskLease = { id: string; release(): void };
export type ProjectTransition = { ready: Promise<void>; release(): void };
type AgentTool = { name: string; execute: (...args: any[]) => Promise<unknown> };
type AgentHookContext = { toolCall: { name: string }; context: { tools?: AgentTool[] } };
type AgentTaskRuntime = { beforeToolCall?: (...args: any[]) => any };

const gates = new Map<string, ProjectGate>();
const tasks = new Map<string, ProjectTaskContext>();
const currentTask = new AsyncLocalStorage<ProjectTaskContext>();
const resolved = Promise.resolve();
export type ProjectContainerTransitionReason = "configuration" | "idle-stop";
type ProjectContainerTransitionHandler = (projectDir: string, apply: () => Promise<void>, reason: ProjectContainerTransitionReason) => Promise<void>;
const containerTransitionHandlers = new Map<string, ProjectContainerTransitionHandler>();
const taskActivityListeners = new Set<(projectDir: string, active: boolean) => void>();

function gateFor(projectDir: string): ProjectGate {
  const key = pathKey(projectDir);
  let gate = gates.get(key);
  if (!gate) {
    gate = { projectDir, generation: 0, active: 0, idleWaiters: [], transitionTail: resolved };
    gates.set(key, gate);
  }
  return gate;
}

export function currentProjectExecutionGeneration(projectDir: string): number {
  return gates.get(pathKey(projectDir))?.generation ?? 0;
}

export function registerProjectTaskActivityListener(listener: (projectDir: string, active: boolean) => void): () => void {
  taskActivityListeners.add(listener);
  return () => taskActivityListeners.delete(listener);
}

export function isProjectTaskActive(projectDir: string): boolean {
  return (gates.get(pathKey(projectDir))?.active ?? 0) > 0;
}

function notifyTaskActivity(gate: ProjectGate, active: boolean): void {
  for (const listener of taskActivityListeners) {
    try { listener(gate.projectDir, active); }
    catch (error) { console.warn("[Pinory] project activity observer failed", error); }
  }
}

/** Admit one real project task. Idle MCP connections do not acquire this lease. */
export async function acquireProjectTask(projectDir: string, signal?: AbortSignal): Promise<ProjectTaskLease> {
  assertProjectRunnable(projectDir);
  const key = pathKey(projectDir);
  const inherited = currentTask.getStore() ?? taskFromSecurityContext();
  if (inherited?.key === key && inherited.references > 0 && !inherited.suspended) {
    inherited.references++;
    return lease(inherited);
  }
  const gate = gateFor(projectDir);
  for (;;) {
    signal?.throwIfAborted();
    const barrier = gate.transitionTail;
    if (barrier !== resolved) await waitFor(barrier, signal);
    // A transition may have been queued while the barrier resolved. Recheck
    // before incrementing so no task slips between generations.
    if (gate.transitionTail !== barrier) continue;
    if (gate.retired) throw new Error("此项目已退役");
    assertProjectRunnable(projectDir);
    const wasActive = gate.active > 0;
    gate.active++;
    const context = { id: randomUUID(), key, gate, references: 1, suspended: false };
    tasks.set(context.id, context);
    if (!wasActive) notifyTaskActivity(gate, true);
    return lease(context);
  }
}

/** Called under the project's exclusive transition before queued work resumes. */
export function markProjectRetired(projectDir:string) {gateFor(projectDir).retired=true;}

export function setProjectDeadline(projectDir:string, deadline:number) {
  const gate=gateFor(projectDir);
  if(gate.deadline!==deadline) {
    if((gate.deadline??Infinity)<=Date.now() || deadline<=Date.now())gate.generation++;
    gate.deadline=deadline;
  }
}
export function assertProjectRunnable(projectDir:string) {
  if((gates.get(pathKey(projectDir))?.deadline??Infinity)<=Date.now())
    throw new Error("云端项目使用期已结束，请在账号中心续费");
}

/** Run a submitted task with a host-owned identity that can cross extension RPC. */
export async function runProjectTask<T>(projectDir: string, execute: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  assertProjectRunnable(projectDir);
  const key = pathKey(projectDir);
  const inherited = currentTask.getStore() ?? taskFromSecurityContext();
  if (inherited?.key === key && inherited.references > 0 && !inherited.suspended) return await execute();
  const security = currentSecurityContext();
  if (security?.projectDir && pathKey(security.projectDir) !== key) {
    throw new Error("项目任务不能跨越当前授权项目");
  }
  const effectiveSignal = security?.signal && signal ? AbortSignal.any([security.signal, signal]) : signal ?? security?.signal;
  const taskLease = await acquireProjectTask(projectDir, effectiveSignal);
  const context = tasks.get(taskLease.id)!;
  try {
    return await currentTask.run(context, () => withSecurityContext({ ...security!, projectDir, projectTaskId: context.id,
      ...(effectiveSignal ? { signal: effectiveSignal } : {}) }, execute));
  } finally { taskLease.release(); }
}

/** Shared startup waiters must not block the container transition they need. */
export async function waitForProjectPreparation<T>(projectDir: string, preparation: Promise<T>, signal?: AbortSignal): Promise<T> {
  const resume = suspendCurrentProjectTask(projectDir);
  try { return await waitFor(preparation, signal); }
  finally {
    const gate = gateFor(projectDir);
    for (;;) {
      const barrier = gate.transitionTail;
      await barrier;
      if (gate.transitionTail === barrier) break;
    }
    resume();
    assertProjectRunnable(projectDir);
  }
}

/** Apply the same project task boundary to every Pi tool, including nested calls. */
export function installAgentToolTaskGate(agent: AgentTaskRuntime, projectDir: string): void {
  const previous = agent.beforeToolCall;
  const wrapped = new WeakSet<AgentTool>();
  agent.beforeToolCall = async (context: AgentHookContext, signal?: AbortSignal) => {
    const result = await previous?.(context, signal);
    if (result?.block) return result;
    const tool = context.context.tools?.find(item => item.name === context.toolCall.name);
    if (tool && !wrapped.has(tool)) {
      const execute = tool.execute;
      tool.execute = async (...args: any[]) => await runProjectTask(projectDir,
        () => execute.apply(tool, args), args[2] as AbortSignal | undefined);
      wrapped.add(tool);
    }
    return result;
  };
}

/**
 * Block new project tasks and wait for the current generation to finish.
 * Call release after the new configuration and services are ready.
 */
export function beginProjectTransition(projectDir: string, signal?: AbortSignal): ProjectTransition {
  const gate = gateFor(projectDir);
  const previous = gate.transitionTail;
  let releaseTail!: () => void;
  const tail = new Promise<void>(resolve => { releaseTail = resolve; });
  const ready = previous.then(() => waitForIdle(gate)).then(() => { gate.generation++; });
  const queued = ready.then(() => tail);
  gate.transitionTail = queued;
  let released = false;
  return {
    ready: waitFor(ready, signal),
    release() {
      if (released) return;
      released = true;
      releaseTail();
      // Preserve the generation while idle so old execution-path grants remain stale.
    }
  };
}

/** Register host lifecycle work that must run while a project's container boundary changes. */
export function registerProjectContainerTransitionHandler(handler: ProjectContainerTransitionHandler, projectDir?: string): () => void {
  const key = projectDir ? pathKey(projectDir) : "*";
  containerTransitionHandlers.set(key, handler);
  return () => { if (containerTransitionHandlers.get(key) === handler) containerTransitionHandlers.delete(key); };
}

/** Change one project's container only after already-submitted work has drained. */
export async function transitionProjectContainer(
  projectDir: string,
  apply: () => Promise<void>,
  reason: ProjectContainerTransitionReason = "configuration"
): Promise<void> {
  const key = pathKey(projectDir);
  const resume = suspendCurrentProjectTask(projectDir);
  const transition = beginProjectTransition(projectDir);
  try {
    await transition.ready;
    const handler = containerTransitionHandlers.get(key) ?? containerTransitionHandlers.get("*");
    if (handler) await handler(projectDir, apply, reason);
    else await apply();
  } finally {
    resume?.();
    transition.release();
  }
}

/** Drain every project that participates in one shared-access change. */
export async function withProjectExecutionTransitions<T>(
  projectDirs: string[],
  apply: () => Promise<T>,
  beforeApply: (projectDir: string) => Promise<void>
): Promise<T> {
  const projects = [...new Map(projectDirs.map(projectDir => [pathKey(projectDir), projectDir])).values()]
    .sort((left, right) => pathKey(left).localeCompare(pathKey(right)));
  const resumes = projects.map(suspendCurrentProjectTask);
  const transitions = projects.map(projectDir => beginProjectTransition(projectDir));
  try {
    await Promise.all(transitions.map(transition => transition.ready));
    await Promise.all(projects.map(beforeApply));
    return await apply();
  } finally {
    for (const transition of transitions.reverse()) transition.release();
    for (const resume of resumes.reverse()) resume();
  }
}

/** Temporarily let a queued boundary transition drain the caller's current task. */
export function suspendCurrentProjectTask(projectDir: string): () => void {
  const key = pathKey(projectDir);
  const inherited = currentTask.getStore() ?? taskFromSecurityContext();
  return inherited?.key === key ? suspend(inherited) ?? (() => {}) : () => {};
}

function lease(context: ProjectTaskContext): ProjectTaskLease {
  let released = false;
  return { id: context.id, release() {
    if (released) return;
    released = true;
    context.references--;
    if (context.references > 0) return;
    tasks.delete(context.id);
    if (!context.suspended) leaveGate(context.gate);
  } };
}

function suspend(context: ProjectTaskContext): (() => void) | undefined {
  if (context.references === 0 || context.suspended) return undefined;
  context.suspended = true;
  leaveGate(context.gate);
  return () => {
    if (!context.suspended || context.references === 0) return;
    context.suspended = false;
    const wasActive = context.gate.active > 0;
    context.gate.active++;
    if (!wasActive) notifyTaskActivity(context.gate, true);
  };
}

function leaveGate(gate: ProjectGate): void {
  gate.active = Math.max(0, gate.active - 1);
  if (gate.active === 0) {
    notifyTaskActivity(gate, false);
    for (const resolve of gate.idleWaiters.splice(0)) resolve();
  }
}

function taskFromSecurityContext(): ProjectTaskContext | undefined {
  const id = currentSecurityContext()?.projectTaskId;
  return id ? tasks.get(id) : undefined;
}

function waitForIdle(gate: ProjectGate): Promise<void> {
  if (gate.active === 0) return Promise.resolve();
  return new Promise(resolve => {
    gate.idleWaiters.push(resolve);
    if (gate.active === 0) resolve();
  });
}

function waitFor<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason ?? new Error("任务已取消")); };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(value => { signal.removeEventListener("abort", abort); resolve(value); }, error => {
      signal.removeEventListener("abort", abort); reject(error);
    });
  });
}

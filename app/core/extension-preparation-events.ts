import { pathKey } from "./path-utils.ts";
import { z } from "zod";
import type { DependencyPreparation } from "../shared/extension-runtime.ts";
import type { PreparationProgress } from "../../resources/extension-runtime/runtime-manager.mjs";

export type DependencyPhase = DependencyPreparation["phase"];
export type PreparationTarget = "worker" | `api:${string}`;
type Listener = (state?: DependencyPreparation) => void;
type Task = { phase: DependencyPhase; started: number; progress?: PreparationProgress };
type Activity = { tasks: Map<symbol, Task>; listeners: Set<Listener>; views: Map<string, AppPreparationView> };

// Only the bounded, public progress records may cross the App event channel.
// The final worker result includes its private environment and has no newline.
const count = z.int().nonnegative();
const progressSchema = z.discriminatedUnion("stage", [
  z.strictObject({ stage: z.literal("packages"), completed: count, total: z.int().positive(), received: count, totalBytes: count.optional() }),
  z.strictObject({ stage: z.literal("runtime"), received: count, total: z.int().positive().optional() }),
  z.strictObject({ stage: z.enum(["extracting", "installing", "checking"]) }),
  z.strictObject({ stage: z.literal("lock-mismatch"), name: z.string().max(200).regex(/^\w+==[\w.+!-]+$/) }),
]);
export function preparationProgressReader(report: (progress: PreparationProgress) => void) {
  let pending = "";
  return (data: Buffer) => {
    const lines = (pending + data.toString("utf8")).split("\n");
    pending = lines.pop()!;
    if (pending.length > 512) pending = "";
    for (const line of lines) {
      if (line.length > 512 || !line.startsWith("{")) continue;
      let value: unknown;
      try { value = JSON.parse(line); } catch { continue; }
      const parsed = progressSchema.safeParse(value);
      if (parsed.success && (parsed.data.stage !== "packages" || (parsed.data.completed <= parsed.data.total
        && (parsed.data.totalBytes === undefined || parsed.data.received <= parsed.data.totalBytes)))) report(parsed.data);
    }
  };
}

const scopes = new Map<string, Activity>();
const scopeKey = (project: string, kind: string, id: string) => JSON.stringify([pathKey(project), kind, id]);
function scope(project: string, kind: string, id: string) {
  const key = scopeKey(project, kind, id);
  let current = scopes.get(key);
  if (!current) { current = { tasks: new Map(), listeners: new Set(), views: new Map() }; scopes.set(key, current); }
  return { current, cleanup() { if (!current.tasks.size && !current.listeners.size && !current.views.size && scopes.get(key) === current) scopes.delete(key); } };
}
export class AppPreparationBlocked extends Error {
  constructor() { super("App environment preparation failed. Retry from the App view."); }
}

// A business socket, HTTP request and the notification stream have different
// lifetimes. Only a new view, not a new transport, starts a fresh attempt.
export class AppPreparationView {
  private readonly failures: Map<PreparationTarget, DependencyPreparation>;
  private readonly activity: ReturnType<typeof scope>;
  private readonly viewId: string;
  constructor(project: string, id: string, viewId: string, previous?: AppPreparationView) {
    this.viewId = viewId;
    this.activity = scope(project, "app", id);
    this.failures = previous?.failures ?? new Map();
    this.activity.current.views.set(viewId, this);
  }
  get failure() { return [...this.failures.values()].at(-1); }
  failed(target: PreparationTarget, state: DependencyPreparation) {
    this.failures.delete(target);
    this.failures.set(target, state);
  }
  ready(target: PreparationTarget) { return this.failures.delete(target); }
  close() {
    this.activity.current.views.delete(this.viewId);
    this.activity.cleanup();
  }
  static assertCanPrepare(project: string, id: string, viewId: string, api?: string) {
    const view = scopes.get(scopeKey(project, "app", id))?.views.get(viewId);
    if (view && (view.failures.has("worker") || api && view.failures.has(`api:${api}`)))
      throw new AppPreparationBlocked();
  }
}
// A disconnected App or tool subscriber must never own the installer's lifetime.
function deliver(activity: Activity, listener: Listener, state?: DependencyPreparation) {
  try { listener(state); }
  catch { activity.listeners.delete(listener); }
}
function notify(activity: Activity, state?: DependencyPreparation) {
  for (const listener of activity.listeners) deliver(activity, listener, state);
}
function latest(a: Activity): DependencyPreparation | undefined {
  const task = [...a.tasks.values()].at(-1);
  if (!task) return;
  const { started, ...state } = task;
  return { ...state, elapsedMs: Math.floor(performance.now() - started) };
}
export function watchDependencyPreparation(project: string, kind: string, id: string, listener: Listener, view?: AppPreparationView) {
  const { current, cleanup } = scope(project, kind, id);
  const subscriber: Listener = view ? state => listener(state ?? view.failure) : listener;
  current.listeners.add(subscriber);
  deliver(current, subscriber, latest(current));
  cleanup();
  return () => { current.listeners.delete(subscriber); cleanup(); };
}
export async function withDependencyPreparation<T>(project: string, kind: string, id: string, phase: DependencyPhase,
  action: (report: (progress: PreparationProgress) => void) => Promise<T>) {
  const { current, cleanup } = scope(project, kind, id), token = Symbol();
  const started = performance.now();
  const emit = () => notify(current, latest(current));
  current.tasks.set(token, { phase, started });
  try {
    emit();
    return await action(progress => {
      if (!current.tasks.has(token)) return;
      current.tasks.set(token, { phase, started, progress });
      emit();
    });
  }
  finally { current.tasks.delete(token); try { emit(); } finally { cleanup(); } }
}

/** A failed background install leaves one replaceable activity, never a raw
 * installer log or a timer polling for a window to reopen. */
export async function dependencyPreparationFailed(project: string, kind: string, id: string, failure: NonNullable<DependencyPreparation["failure"]>,
  details: Pick<DependencyPreparation, "progress" | "missingBytes"> & { target?: PreparationTarget } = {}) {
  const { current, cleanup } = scope(project, kind, id);
  const { target, ...publicDetails } = details;
  const state: DependencyPreparation = { phase: "online", elapsedMs: 0, failure, ...publicDetails };
  if (target) for (const view of current.views.values()) view.failed(target, state);
  if (current.tasks.size) return;
  notify(current, state);
  cleanup();
  if (current.listeners.size || kind !== "app") return;
  try {
    const { controlPlane } = await import("./control-plane/index.ts");
    const { updatePlatformActivity } = await import("./platform-activity.ts");
    const owner = controlPlane().projects.findByPath(project);
    if (owner) updatePlatformActivity(project, { projectId: owner.id, packageId: id, kind }, {
      id: "pinory.dependencies", title: id.slice(0, 160), detail: failure, status: "failed", unread: true
    });
  } catch (error) { console.warn("[Pinory] could not record background installation failure", error); }
}

export function appEnvironmentPrepared(project: string, id: string, target: PreparationTarget) {
  const current = scopes.get(scopeKey(project, "app", id));
  if (!current) return;
  let changed = false;
  for (const view of current.views.values()) if (view.ready(target)) changed = true;
  if (changed) notify(current, latest(current));
}

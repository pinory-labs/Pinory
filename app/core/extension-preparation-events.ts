import { pathKey } from "./path-utils.ts";
export type DependencyPhase = "approval" | "offline" | "online";
type Listener = (phase?: DependencyPhase) => void;
type Activity = { tasks: Map<symbol, DependencyPhase>; listeners: Set<Listener> };
const scopes = new Map<string, Activity>();
function scope(project: string, id: string) {
  const key = JSON.stringify([pathKey(project), id]);
  let current = scopes.get(key);
  if (!current) { current = { tasks: new Map(), listeners: new Set() }; scopes.set(key, current); }
  return { current, cleanup() { if (!current.tasks.size && !current.listeners.size) scopes.delete(key); } };
}
function phase(a: Activity) { return [...a.tasks.values()].at(-1); }
export function watchDependencyPreparation(project: string, id: string, listener: Listener) {
  const { current, cleanup } = scope(project, id);
  current.listeners.add(listener); listener(phase(current));
  return () => { current.listeners.delete(listener); cleanup(); };
}
export async function withDependencyPreparation<T>(project: string, id: string, state: DependencyPhase, action: () => Promise<T>) {
  const { current, cleanup } = scope(project, id), token = Symbol();
  const emit = () => { for (const listener of current.listeners) listener(phase(current)); };
  current.tasks.set(token, state);
  try { emit(); return await action(); }
  finally { current.tasks.delete(token); try { emit(); } finally { cleanup(); } }
}

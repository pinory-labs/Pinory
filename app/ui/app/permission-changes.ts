// A UI refresh signal only. Authorization remains in the host's permission store.
type PermissionChange = { projectId: string; revision: number };
let current: PermissionChange = { projectId: "", revision: 0 };
const listeners = new Set<(change: PermissionChange) => void>();
export function subscribePermissionChanges(listener: (change: PermissionChange) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function notifyPermissionChange(projectId: string) {
  current = { projectId, revision: current.revision + 1 };
  for (const listener of listeners) listener(current);
}

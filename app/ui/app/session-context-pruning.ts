type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export function sessionContextPruningKey(projectId: string, sessionId: string): string {
  return `pinory.contextPruning.${encodeURIComponent(projectId)}.${encodeURIComponent(sessionId)}`;
}

export function readSessionContextPruningPreference(
  projectId: string,
  sessionId: string,
  storage: PreferenceStorage | undefined = browserStorage()
): boolean {
  if (!projectId || !sessionId || !storage) return false;
  try {
    return storage.getItem(sessionContextPruningKey(projectId, sessionId)) === "1";
  } catch {
    return false;
  }
}

export function writeSessionContextPruningPreference(
  projectId: string,
  sessionId: string,
  enabled: boolean,
  storage: PreferenceStorage | undefined = browserStorage()
): void {
  if (!projectId || !sessionId || !storage) return;
  try {
    storage.setItem(sessionContextPruningKey(projectId, sessionId), enabled ? "1" : "0");
  } catch {
    // Keep the current selection in memory when browser storage is unavailable.
  }
}

function browserStorage(): PreferenceStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

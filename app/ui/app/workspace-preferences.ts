import { readLocalStorage } from "./local-storage";

export const activeProjectStorageKey = "pinory.activeProjectId";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function readStoredNumber(key: string, fallback: number): number {
  const value = readLocalStorage(key);
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function storeActiveProjectId(projectId: string): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has("projectId") && url.searchParams.get("projectId") !== projectId) {
    if (projectId) url.searchParams.set("projectId", projectId);
    else url.searchParams.delete("projectId");
    window.history.replaceState(window.history.state, "", url);
  }
  if (projectId) {
    window.localStorage.setItem(activeProjectStorageKey, projectId);
  } else {
    window.localStorage.removeItem(activeProjectStorageKey);
  }
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

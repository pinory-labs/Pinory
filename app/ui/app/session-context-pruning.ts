import type { ContextPruningStats } from "../../shared/context-pruning.ts";
import { interfaceText, type InterfaceLanguage } from "./interface-catalogs.ts";
import { currentInterfaceLanguage } from "./interface-language.ts";

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export function readContextPruningStats(value: unknown): ContextPruningStats | null {
  if (!value || typeof value !== "object") return null;
  const stats = value as ContextPruningStats;
  if (![stats.changedResults, stats.originalTextChars, stats.projectedTextChars].every(n => Number.isSafeInteger(n) && n >= 0)
    || stats.projectedTextChars > stats.originalTextChars) return null;
  return { changedResults: stats.changedResults, originalTextChars: stats.originalTextChars, projectedTextChars: stats.projectedTextChars };
}

export function contextPruningTitle(enabled: boolean, stats: ContextPruningStats | null, language: InterfaceLanguage = currentInterfaceLanguage()): string {
  const text = interfaceText(language);
  if (!enabled) return text("pruningOff");
  if (!stats) return text("pruningEnabled");
  if (!stats.changedResults) return text("pruningUnneeded");
  const saved = (stats.originalTextChars - stats.projectedTextChars).toLocaleString(language);
  return text("pruningSaved", { count: stats.changedResults, saved });
}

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

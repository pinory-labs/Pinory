import { useSyncExternalStore } from "react";
import { localeCandidates } from "../../../resources/extension-runtime/localization.mjs";
import type { InterfaceMessage, UiText } from "./interface-catalogs.ts";

type Copy = { locale: string; messages: Record<string, string> };
type Shell = Copy & { catalogs: Record<string, Copy["messages"]>; cacheKey: string };
const shell = (globalThis as typeof globalThis & { pinoryStartupCopy?: Shell }).pinoryStartupCopy;
let copy: Copy | undefined = shell;
const notifications = new EventTarget();
const subscribe = (listener: () => void) => {
  notifications.addEventListener("change", listener);
  return () => notifications.removeEventListener("change", listener);
};
export const useStartupCopy = () => useSyncExternalStore(subscribe, () => copy);

function show(next: Copy) {
  copy = next;
  notifications.dispatchEvent(new Event("change"));
}

export function previewStartupLocale(tags: readonly string[]) {
  if (!shell) return;
  const locale = tags.flatMap(localeCandidates).find(tag => Object.hasOwn(shell.catalogs, tag));
  if (locale && copy?.locale !== locale) show({ locale, messages: { ...shell.catalogs.en, ...shell.catalogs[locale] } });
}

export function publishStartupCopy(locale: string, text: UiText, scope?: { id: string; projectOverride: boolean }) {
  if (!shell) return;
  const messages = Object.fromEntries(Object.keys(shell.catalogs.en).map(key => [key, text(key as InterfaceMessage)]));
  show({ locale, messages });
  if (!scope) return;
  // This only paints the next entry frame. Preference and permissions still come from bootstrap.
  try {
    const cache = JSON.parse(localStorage.getItem(shell.cacheKey) || "{}") ?? {};
    const saved = { locale, messages, until: Date.now() + 7 * 24 * 60 * 60 * 1000 };
    if (scope.projectOverride) cache.project = { ...saved, id: scope.id };
    else {
      cache.global = saved;
      if (cache.project?.id === scope.id) delete cache.project;
    }
    localStorage.setItem(shell.cacheKey, JSON.stringify(cache));
  } catch { /* Storage is optional. */ }
}

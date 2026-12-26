import { useSyncExternalStore } from "react";
import { observable, runInAction } from "mobx";
import { fetchCatalogs, initialCatalogs } from "#interface-source";
import { LanguagePreferences, type LanguageScope } from "./language-preferences.ts";
import { previewStartupLocale, publishStartupCopy } from "./startup-copy.ts";
import { defaultInterfaceLanguage, interfaceLanguages, interfaceText, scopedInterfaceText, type InterfaceLanguage } from "./interface-catalogs.ts";
import { interfaceLanguageSignalKey, isInterfaceLocaleTag, preferredLanguage, type InterfacePreferenceState,
  type InterfaceLanguagePreferenceScope } from "../../shared/interface-locales.ts";

export type InterfaceLanguagePreference = "system" | InterfaceLanguage;
export type { InterfaceLanguagePreferenceScope };
const changes = new EventTarget();

let preference = defaultInterfaceLanguage as InterfaceLanguagePreference;
let preferenceScope: InterfaceLanguagePreferenceScope = "global";
const candidates = (value: InterfaceLanguagePreference) => value === "system" ? globalThis.navigator?.languages ?? [] : [value];
const resolveLanguage = (value = preference): InterfaceLanguage => preferredLanguage(candidates(value), interfaceLanguages);
const initialLanguage = resolveLanguage();
const initialTexts = scopedInterfaceText(initialLanguage, initialCatalogs);
const activeLanguage = observable.box(initialLanguage);
export const currentInterfaceLanguage = (): InterfaceLanguage => activeLanguage.get();

let scope: LanguageScope | undefined;
const preferences = observable.box(new LanguagePreferences(), { deep: false });
export const currentLanguagePreferences = () => preferences.get();
let controller: AbortController | undefined;
let preferenceController: AbortController | undefined;
let preferenceRequest = 0;
let loadState: "loading" | "ready" | "failed" = "ready";
function setLoadState(state: typeof loadState) {
  if (loadState === state) return;
  loadState = state;
  changes.dispatchEvent(new Event("change"));
}
let names = interfaceLanguages;
let globalNames = interfaceLanguages;
const trusted = observable.box(initialTexts.trusted, { deep: false });
let workspace = initialTexts.workspace;

function publish(locale: string, nextNames = interfaceLanguages, nextTexts?: ReturnType<typeof scopedInterfaceText>, nextGlobalNames = nextNames) {
  names = nextNames;
  globalNames = nextGlobalNames;
  const systemText = nextTexts?.trusted ?? interfaceText(locale);
  workspace = nextTexts?.workspace ?? systemText;
  runInAction(() => {
    trusted.set(systemText);
    activeLanguage.set(locale);
  });
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
  changes.dispatchEvent(new Event("change"));
}
if (typeof window !== "undefined") {
  publish(initialLanguage, initialCatalogs.names, initialTexts, initialCatalogs.globalNames);
  window.addEventListener("languagechange", () => {
    if (publicLanguage) void loadPublicInterfaceLanguage();
    else if (loadState !== "loading" && preference === "system") void switchLanguage(preference);
  });
  window.addEventListener("storage", event => {
    if (!publicLanguage && event.key === interfaceLanguageSignalKey) void refreshPreference(scope);
  });
  window.addEventListener("online", () => {
    if (loadState === "failed") {
      if (publicLanguage) void loadPublicInterfaceLanguage();
      else void refreshPreference(scope);
    }
  });
}
let revision = 0;
type LoadedLanguage = {
  locale: InterfaceLanguage;
  names: typeof interfaceLanguages;
  globalNames: typeof interfaceLanguages;
  texts?: ReturnType<typeof scopedInterfaceText>;
  request: number;
};

async function loadLanguage(value: InterfaceLanguagePreference, signal?: AbortSignal): Promise<LoadedLanguage> {
  if (value !== "system" && !isInterfaceLocaleTag(value)) throw new Error("Unsupported interface language");
  const request = ++revision;
  controller?.abort();
  controller = new AbortController();
  const data = await fetchCatalogs(candidates(value), scope, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
  if (request !== revision) throw new Error(trusted.get()("languageUnavailable"));
  const nextNames = data.names;
  const nextGlobalNames = data.globalNames ?? data.names;
  const locale = preferredLanguage(candidates(value), nextNames);
  const nextTexts = scopedInterfaceText(locale, data);
  return { locale, names: nextNames, globalNames: nextGlobalNames, texts: nextTexts, request };
}

function applyLanguage(value: InterfaceLanguagePreference, loaded: LoadedLanguage) {
  if (loaded.request !== revision) return false;
  preference = value;
  publish(loaded.locale, loaded.names, loaded.texts, loaded.globalNames);
  publishStartupCopy(loaded.locale, trusted.get(), !publicLanguage ? { id: scope?.projectId ?? "", projectOverride: preferenceScope === "project" } : undefined);
  return true;
}

async function switchLanguage(value: InterfaceLanguagePreference) {
  try {
    const loaded = await loadLanguage(value);
    return applyLanguage(value, loaded);
  } catch {
    // A browser or account preference may point at an unavailable language.
    // Keep the current interface usable and let the next successful refresh retry.
    return false;
  }
}

function preferenceFromServer(state: InterfacePreferenceState): InterfaceLanguagePreference {
  return state.preference === "system" || isInterfaceLocaleTag(state.preference) ? state.preference : defaultInterfaceLanguage;
}

async function savePreference(value: InterfaceLanguagePreference, target: InterfaceLanguagePreferenceScope) {
  if (loadState !== "ready" || !scope && target === "project") {
    throw new Error(trusted.get()("languageUnavailable"));
  }
  const savingScope = scope;
  const loaded = await loadLanguage(value);
  if (scope !== savingScope) return;
  const data = await preferences.get().save(value, target);
  if (scope !== savingScope) return;
  ++preferenceRequest;
  preferenceScope = data.source === "project" ? "project" : "global";
  const saved = preferenceFromServer(data);
  if (saved === value) {
    if (!applyLanguage(value, loaded)) void refreshPreference(scope);
  } else await switchLanguage(saved);
}

export async function setInterfaceLanguageScope(target: InterfaceLanguagePreferenceScope) {
  if (!scope || loadState !== "ready") throw new Error(trusted.get()("languageUnavailable"));
  if (target === preferenceScope) return;
  if (target === "project") {
    await savePreference(preference, "project");
    return;
  }
  const savingScope = scope;
  const data = await preferences.get().followAccount();
  if (scope !== savingScope) return;
  const request = ++preferenceRequest;
  const savedValue = preferenceFromServer(data);
  const languageChanged = savedValue !== preference;
  preferenceScope = "global";
  if (!languageChanged) {
    changes.dispatchEvent(new Event("change"));
  } else if (!await switchLanguage(savedValue) && request === preferenceRequest) {
    // The override was already removed. Retry the read, not the mutation.
    preference = savedValue;
    setLoadState("failed");
  }
}

async function refreshPreference(next: LanguageScope | undefined, initial?: InterfacePreferenceState) {
  const request = ++preferenceRequest;
  preferenceController?.abort();
  const read = preferenceController = new AbortController();
  if (loadState === "failed") setLoadState("loading");
  try {
    const stored = preferences.get();
    const data = initial && initial.projectId === (next?.projectId ?? null) ? stored.adopt(initial) : await stored.read(read.signal);
    if (next !== scope || request !== preferenceRequest) return;
    const nextPreference = preferenceFromServer(data);
    const nextScope = data.source === "project" ? "project" : "global";
    previewStartupLocale(candidates(nextPreference));
    if (loadState === "ready" && preference === nextPreference) {
      if (preferenceScope !== nextScope) {
        preferenceScope = nextScope;
        changes.dispatchEvent(new Event("change"));
      }
      return;
    }
    const loaded = await loadLanguage(nextPreference, read.signal);
    if (next !== scope || request !== preferenceRequest || loaded.request !== revision) return;
    loadState = "ready";
    preferenceScope = nextScope;
    applyLanguage(nextPreference, loaded);
  } catch {
    if (next === scope && request === preferenceRequest) setLoadState("failed");
  } finally {
    if (preferenceController === read) preferenceController = undefined;
  }
}

export function refreshAccountInterfaceLanguage(initial?: InterfacePreferenceState) {
  publicLanguage = false;
  setLoadState("loading");
  void refreshPreference(scope, initial);
}

let publicLanguage = false;
export async function loadPublicInterfaceLanguage() {
  publicLanguage = true;
  const request = ++preferenceRequest;
  preferenceController?.abort();
  setLoadState("loading");
  try {
    const loaded = await loadLanguage("system");
    if (request !== preferenceRequest || !publicLanguage) return;
    loadState = "ready";
    applyLanguage("system", loaded);
  } catch {
    if (request === preferenceRequest && publicLanguage) setLoadState("failed");
  }
}

export function setWorkspaceLocaleScope(next?: LanguageScope, initial?: InterfacePreferenceState) {
  if (scope?.projectId === next?.projectId && scope?.sessionId === next?.sessionId) return;
  ++revision;
  ++preferenceRequest;
  preferenceController?.abort();
  controller?.abort();
  publicLanguage = false;
  const reset = !next || scope && next.sessionId !== scope.sessionId;
  if (reset) preference = defaultInterfaceLanguage;
  scope = next;
  loadState = next ? "loading" : "ready";
  preferenceScope = "global";
  runInAction(() => preferences.set(new LanguagePreferences(next)));
  // Keep the last trusted strings visible, but never carry a project overlay into another project.
  if (reset) publish(defaultInterfaceLanguage, initialCatalogs.names, initialTexts, initialCatalogs.globalNames);
  else {
    const language = currentInterfaceLanguage(), text = trusted.get();
    publish(language, globalNames, { workspace: text, trusted: text });
  }
  if (next) void refreshPreference(next, initial);
}
export const setInterfaceLanguage = async (value: InterfaceLanguagePreference, target: InterfaceLanguagePreferenceScope = preferenceScope) => {
  if (value !== "system" && (!isInterfaceLocaleTag(value) || !Object.hasOwn(target === "global" ? globalNames : names, value)))
    throw new Error("Unsupported interface language");
  await savePreference(value, target);
};
const subscribe = (listener: () => void) => {
  changes.addEventListener("change",listener);
  return () => changes.removeEventListener("change",listener);
};
export const useInterfaceLanguage = () => useSyncExternalStore(subscribe,currentInterfaceLanguage);
export const useInterfaceLanguagePreference = () => useSyncExternalStore(subscribe,() => preference);
export const useInterfaceLanguageNames = () => useSyncExternalStore(subscribe,() => preferenceScope === "global" ? globalNames : names);
export const useInterfaceLanguageScope = () => useSyncExternalStore(subscribe,() => preferenceScope);
export const useLanguageLoadState = () => useSyncExternalStore(subscribe, () => loadState);
export const useInterfaceTranslation = () => useSyncExternalStore(subscribe,() => workspace);
export const trustedInterfaceTranslation = () => trusted.get();
export const useTrustedInterfaceTranslation = () => useSyncExternalStore(subscribe,trustedInterfaceTranslation);

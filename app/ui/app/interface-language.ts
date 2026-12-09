import { useSyncExternalStore } from "react";
import { observable, runInAction } from "mobx";
import { defaultInterfaceLanguage, interfaceText, isInterfaceLanguage, preferredInterfaceLanguage, type InterfaceLanguage } from "./interface-catalogs.ts";

export type InterfaceLanguagePreference = "system" | InterfaceLanguage;
const key = "pinory.interface-language";
const changes = new EventTarget();

const read = (): InterfaceLanguagePreference => {
  try {
    const value = localStorage.getItem(key);
    if (value === "system" || isInterfaceLanguage(value)) return value;
  } catch { /* private browsing can disable storage */ }
  return defaultInterfaceLanguage;
};
let preference = read();
const resolveLanguage = (): InterfaceLanguage =>
  preference === "system" ? preferredInterfaceLanguage(globalThis.navigator?.languages ?? []) : preference;
const activeLanguage = observable.box(resolveLanguage());
export const currentInterfaceLanguage = (): InterfaceLanguage => activeLanguage.get();

function updateDocumentLanguage() {
  const locale = resolveLanguage();
  runInAction(() => activeLanguage.set(locale));
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    const text = interfaceText(locale);
    // The initial HTML remains usable if JavaScript fails. Once it is running,
    // update the fallback while React is still loading.
    const message = document.querySelector("[data-boot-message]");
    if (message) message.textContent = text("opening");
  }
  changes.dispatchEvent(new Event("change"));
}
if (typeof window !== "undefined") {
  updateDocumentLanguage();
  window.addEventListener("languagechange", updateDocumentLanguage);
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) { preference = read(); updateDocumentLanguage(); }
  });
}
export function setInterfaceLanguage(value: InterfaceLanguagePreference) {
  if (value !== "system" && !isInterfaceLanguage(value)) throw new Error("Unsupported interface language");
  if (preference === value) return;
  preference = value;
  try {
    localStorage.setItem(key, value);
  } catch { /* preference still works for this tab */ }
  updateDocumentLanguage();
}
const subscribe = (listener: () => void) => {
  changes.addEventListener("change",listener);
  return () => changes.removeEventListener("change",listener);
};
export const useInterfaceLanguage = () => useSyncExternalStore(subscribe,currentInterfaceLanguage);
export const useInterfaceLanguagePreference = () => useSyncExternalStore(subscribe,() => preference);

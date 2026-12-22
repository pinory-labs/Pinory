import { useCallback, useSyncExternalStore } from "react";
import { reaction } from "mobx";
import { localeCandidates } from "../../../resources/extension-runtime/localization.mjs";
import { currentInterfaceLanguage, currentLanguagePreferences, useInterfaceLanguage } from "./interface-language.ts";

type Kind = "app" | "plugin";
const preference = (kind: Kind, id: string) => currentLanguagePreferences().extensions.get(`${kind}/${id}`);

export function setExtensionLanguage(kind: Kind, id: string, language?: string) {
  return currentLanguagePreferences().saveExtension(`${kind}/${id}`, language);
}

export function extensionLanguage(kind: Kind, id: string, languages?: readonly string[]) {
  const requested = preference(kind, id) ?? currentInterfaceLanguage();
  // Private translation libraries don't have to publish a Pinory catalog.
  if (!languages?.length) return requested;
  return localeCandidates(requested).find(candidate => languages.includes(candidate)) ?? "en";
}
export function useExtensionPreference(kind: Kind, id: string) {
  const read = useCallback(() => preference(kind, id), [kind, id]);
  const subscribe = useCallback((listener: () => void) => reaction(read, listener), [read]);
  return useSyncExternalStore(subscribe, read);
}
export function useExtensionLanguage(kind: Kind, id: string, languages?: readonly string[]) {
  useInterfaceLanguage();
  useExtensionPreference(kind, id);
  return extensionLanguage(kind, id, languages);
}

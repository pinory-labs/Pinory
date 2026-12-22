import { canonicalLocale, localeCandidates, type LocaleCatalog } from "../../resources/extension-runtime/localization.mjs";

export const defaultInterfaceLanguage = "en";
export const interfaceLanguageSignalKey = "pinory.interface-language-updated";
export const interfaceLocaleEndpoint = "/api/interface-locales";
export const interfacePreferenceEndpoint = "/api/interface-preference";
export const workspaceLocaleEndpoint = "/api/workspace/interface-locales";
export const interfaceLocaleFile = /^[a-z][\w-]*\.json$/;
export const isInterfaceLocaleTag = (tag: string) => tag !== "system" && canonicalLocale(tag) === tag;
export type InterfaceLanguagePreferenceScope = "global" | "project";
export type ExtensionLanguageKey = `${"app" | "plugin"}/${string}`;
export type InterfacePreferenceState = {
  preference: string;
  source: InterfaceLanguagePreferenceScope | "system";
  configured: boolean;
  projectConfigured: boolean;
  projectId: string | null;
  extensions?: Record<ExtensionLanguageKey, string>;
};
export type InterfaceCatalogs = {
  names: Record<string, string>;
  globalNames?: Record<string, string>;
  catalogs: Record<string, LocaleCatalog>;
  workspaceCatalogs?: Record<string, LocaleCatalog>;
};
export type InterfaceMessage =
  | keyof typeof import("../../resources/locales/en/common.json")
  | keyof typeof import("../../resources/locales/en/startup.json")
  | keyof typeof import("../../resources/locales/en/settings.json")
  | keyof typeof import("../../resources/locales/en/chat.json")
  | keyof typeof import("../../resources/locales/en/workspace.json")
  | keyof typeof import("../../resources/locales/en/errors.json");

export function preferredLanguage(languages: readonly string[], names: Readonly<Record<string, unknown>>) {
  for (const tag of languages) {
    const candidates = localeCandidates(tag);
    const match = candidates.find(candidate => Object.hasOwn(names, candidate));
    if (match) return match;
    if (candidates.includes("zh") && Object.hasOwn(names, "zh-CN")) return "zh-CN";
  }
  return defaultInterfaceLanguage;
}

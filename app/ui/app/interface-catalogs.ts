import { initialCatalogs } from "#interface-source";
import { createLocaleText, localeCandidates, type LocaleCatalog } from "../../../resources/extension-runtime/localization.mjs";
import { defaultInterfaceLanguage, preferredLanguage, type InterfaceCatalogs, type InterfaceMessage } from "../../shared/interface-locales.ts";

export { defaultInterfaceLanguage, type InterfaceMessage };
export type InterfaceLanguage = string;
export type UiText = (key: InterfaceMessage, args?: Readonly<Record<string, string | number>>) => string;
export const interfaceLanguages = initialCatalogs.names;
export const preferredInterfaceLanguage = (languages: readonly string[]) => preferredLanguage(languages, interfaceLanguages);
export function isInterfaceLanguage(value: unknown): value is InterfaceLanguage {
  return typeof value === "string" && Object.hasOwn(interfaceLanguages, value);
}

const translations = new Map<string, UiText>();
function register(catalogs: Record<string, LocaleCatalog>) {
  for (const locale of Object.keys(catalogs)) {
    if (!translations.has(locale))
      translations.set(locale, createLocaleText({ locale, defaults: catalogs.en, packaged: catalogs }));
  }
}
register(initialCatalogs.catalogs);

function retainRecentLocales(locale: string) {
  const retained = new Set(["en", ...localeCandidates(locale)]);
  for (const tag of translations.keys()) {
    if (translations.size <= Math.max(5, retained.size)) break;
    if (!retained.has(tag)) translations.delete(tag);
  }
}

export const interfaceText = (locale: InterfaceLanguage): UiText =>
  translations.get(locale) ?? translations.get(localeCandidates(locale).find(tag => translations.has(tag)) ?? "en")!;

export function scopedInterfaceText(locale: string, data: InterfaceCatalogs) {
  register(data.catalogs);
  retainRecentLocales(locale);
  const packaged = { ...data.catalogs };
  for (const [tag, overlay] of Object.entries(data.workspaceCatalogs ?? {}))
    packaged[tag] = { ...overlay, messages: { ...packaged[tag]?.messages, ...overlay.messages } };
  return {
    workspace: createLocaleText({ locale, defaults: packaged.en!, packaged }) as UiText,
    trusted: createLocaleText({ locale, defaults: data.catalogs.en!, packaged: data.catalogs }) as UiText,
  };
}

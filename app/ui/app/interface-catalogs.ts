import { createLocaleText, localeCandidates } from "../../../resources/extension-runtime/localization.mjs";
import chinese from "./locales/zh-CN.json" with { type: "json" };
import english from "./locales/en.json" with { type: "json" };

// Each supported locale is registered once. Browser aliases are only used
// after all exact and parent-tag matches for the current preference fail.
export const defaultInterfaceLanguage = "en";
export const interfaceLanguages = {
  en: { name: "English", aliases: [], catalog: english },
  "zh-CN": { name: "简体中文", aliases: ["zh"], catalog: chinese },
} as const;
export type InterfaceLanguage = keyof typeof interfaceLanguages;
export type InterfaceMessage = keyof typeof english.messages;
export type UiText = (key: InterfaceMessage, args?: Readonly<Record<string, string | number>>) => string;

export function isInterfaceLanguage(value: unknown): value is InterfaceLanguage {
  return typeof value === "string" && Object.hasOwn(interfaceLanguages, value);
}

const entries = Object.entries(interfaceLanguages) as [InterfaceLanguage, typeof interfaceLanguages[InterfaceLanguage]][];
const defaults = interfaceLanguages[defaultInterfaceLanguage].catalog;
const packaged = Object.fromEntries(entries.map(([tag, { catalog }]) => [tag, catalog]));
const aliases = new Map<string, InterfaceLanguage>();
for (const [tag, entry] of entries) {
  for (const alias of entry.aliases) aliases.set(alias, tag);
}
const translations = new Map<InterfaceLanguage, UiText>(entries.map(([locale]) =>
  [locale, createLocaleText({ locale, defaults, packaged })]));

export function preferredInterfaceLanguage(languages: readonly string[]): InterfaceLanguage {
  for (const tag of languages) {
    const candidates = localeCandidates(tag);
    const exact = candidates.find(isInterfaceLanguage);
    if (exact) return exact;
    for (const candidate of candidates) {
      const alias = aliases.get(candidate);
      if (alias) return alias;
    }
  }
  return defaultInterfaceLanguage;
}

export const interfaceText = (locale: InterfaceLanguage): UiText => translations.get(locale)!;

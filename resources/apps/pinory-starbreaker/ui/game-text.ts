import { createLocaleText, parseLocaleCatalog, selectExtensionLocale } from "../../../extension-runtime/localization.mjs";
import source from "../pinory-locales/zh-CN.json";
import english from "../pinory-locales/en.json";

export type GameTextKey = keyof typeof source.messages;
const defaults = parseLocaleCatalog(JSON.stringify(source));
const packaged = { en: parseLocaleCatalog(JSON.stringify(english), { defaults: defaults.messages, sourceVersion: defaults.sourceVersion }) };

export function gameLanguage(hostLocale?: string) {
  const selected = selectExtensionLocale({ hostLocale, browserLocale: navigator.language, defaultLocale: defaults.language });
  return selected?.split("-")[0] === "en" ? "en" : defaults.language;
}

export function gameText(locale: string): (key: GameTextKey, args?: Record<string, string | number>) => string {
  return createLocaleText({ locale, defaults, packaged });
}

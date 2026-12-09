import { localeCandidates, type DisplayFields } from "../../resources/extension-runtime/localization.mjs";

export type DisplayLocales = Record<string, DisplayFields>;
export function displayText(locales: DisplayLocales | undefined, language: string, field: keyof DisplayFields) {
  if (!locales) return;
  for (const tag of [...localeCandidates(language), "en"]) {
    if (Object.hasOwn(locales, tag) && locales[tag]?.[field]) return locales[tag][field];
  }
}

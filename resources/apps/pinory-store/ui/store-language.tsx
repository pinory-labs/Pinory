import { createContext, useContext } from "react";
import { appTranslations } from "../../../extension-runtime/localization.mjs";
import { catalogs } from "./locale-index.ts";

const translations = appTranslations(catalogs);
export const storeLanguage = translations.language;
export const StoreLanguage = createContext("en");
export function useStoreText() {
  const locale = useContext(StoreLanguage);
  return { locale, text: translations.textFor(locale) };
}

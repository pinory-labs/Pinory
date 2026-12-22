import { appTranslations } from "../../../extension-runtime/localization.mjs";
import { catalogs } from "./locale-index.ts";

export type GameTextKey = keyof typeof catalogs.en.messages;
export const { language: gameLanguage, textFor: gameText } = appTranslations(catalogs);

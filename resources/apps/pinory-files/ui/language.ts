import { createAppLanguage } from "../../../extension-runtime/react-localization.ts";
import { catalogs } from "./locale-index.ts";

export const language = createAppLanguage(catalogs);
export const { text } = language;

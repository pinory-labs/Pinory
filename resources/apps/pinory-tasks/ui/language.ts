import { createAppLanguage } from "../../../extension-runtime/react-localization.ts";
import source from "../pinory-locales/zh-CN.json" with { type: "json" };
import english from "../pinory-locales/en.json" with { type: "json" };

export const language = createAppLanguage(source, [english]);
export const { text } = language;

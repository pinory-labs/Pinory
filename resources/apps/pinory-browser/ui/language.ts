import { createAppLanguage } from "../../../extension-runtime/react-localization";
import source from "../pinory-locales/zh-CN.json";
import english from "../pinory-locales/en.json";

export const language = createAppLanguage(source, [english]);
export const { text } = language;

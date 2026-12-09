import { z } from "zod";

const key = z.string().regex(/^[a-z][a-z0-9.-]{0,47}$/);
const tag = z.string().max(35).regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$/);
export const workspaceThemeTextRef = z.strictObject({ $text: key });
const message = z.string().min(1).max(100).regex(/^(?!\s)[^\p{Cc}\p{Cf}]+(?<!\s)$/u);
export const workspaceThemeText = z.union([message, workspaceThemeTextRef]);
export type WorkspaceThemeText = z.infer<typeof workspaceThemeText>;
export const workspaceThemeLocalization = z.strictObject({
  defaultLanguage: tag,
  catalogs: z.record(tag, z.record(key, message)),
});
type Localization = z.infer<typeof workspaceThemeLocalization>;

function canonical(tag: string) {
  try { return new Intl.Locale(tag).baseName; } catch { return undefined; }
}

// $text is a reserved object key accepted only by the text schemas. No
// dataset fields, predicate values, asset paths or rule arguments are localized.
export function checkWorkspaceThemeLocalization(theme: { localization?: Localization }, issue: (path: (string | number)[], reason: string) => void) {
  const { localization, ...content } = theme;
  const defaults = localization && Object.hasOwn(localization.catalogs, localization.defaultLanguage)
    ? localization.catalogs[localization.defaultLanguage] : undefined;
  if (localization) {
    const { catalogs, defaultLanguage } = localization;
    if (!defaults || canonical(defaultLanguage) !== defaultLanguage) issue(["localization", "defaultLanguage"], "必须指定有效的默认语言包");
    const entries = Object.entries(catalogs);
    if (entries.length > 16) issue(["localization", "catalogs"], "语言包数量超限");
    for (const [language, catalog] of entries) {
      if (canonical(language) !== language) issue(["localization", "catalogs", language], "需要规范的语言标签");
      if (Object.keys(catalog).length > 160) issue(["localization", "catalogs", language], "译文数量超限");
      if (defaults && language !== defaultLanguage) for (const id of Object.keys(catalog)) {
        if (!Object.hasOwn(defaults, id)) issue(["localization", "catalogs", language, id], "译文键必须在默认语言包中定义");
      }
    }
  }
  function visit(value: unknown, path: (string | number)[]) {
    if (!value || typeof value !== "object") return;
    if ("$text" in value && typeof value.$text === "string") {
      if (!defaults || !Object.hasOwn(defaults, value.$text)) issue(path, "未定义的主题文本键");
      return;
    }
    for (const [key, child] of Object.entries(value)) visit(child, [...path, Array.isArray(value) ? Number(key) : key]);
  }
  visit(content, []);
}

export type WorkspaceThemeTranslator = {
  (value: WorkspaceThemeText): string;
  (value: WorkspaceThemeText | undefined): string | undefined;
};

export function workspaceThemeTranslator(localization?: Localization, language?: string): WorkspaceThemeTranslator {
  const candidates: Record<string, string>[] = [];
  if (localization) {
    const { catalogs, defaultLanguage } = localization;
    const parts = (language && canonical(language) || "").split("-").filter(Boolean);
    while (parts.length) {
      const tag = parts.join("-");
      if (Object.hasOwn(catalogs, tag)) candidates.push(catalogs[tag]!);
      parts.pop();
    }
    if (Object.hasOwn(catalogs, defaultLanguage)) candidates.push(catalogs[defaultLanguage]!);
  }
  function translate(value: WorkspaceThemeText): string;
  function translate(value: WorkspaceThemeText | undefined): string | undefined;
  function translate(value: WorkspaceThemeText | undefined) {
    if (value === undefined || typeof value === "string") return value;
    for (const messages of candidates) if (Object.hasOwn(messages, value.$text)) return messages[value.$text]!;
    return "";
  }
  return translate;
}

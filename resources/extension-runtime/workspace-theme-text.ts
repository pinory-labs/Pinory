import { z } from "zod";
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";
import { canonicalLocale as canonical, localeCandidates } from "./localization.mjs";

const key = z.string().regex(/^[a-z][a-z0-9.-]{0,47}$/);
const tag = z.string().max(35).regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{2,8})*$/);
export const themeLocaleLimit = 32 * 1024;
export const themeLocaleCount = 16;
export const workspaceThemeTextRef = z.strictObject({ $text: key });
const message = z.string().min(1).max(100).regex(/^(?!\s)[^\p{Cc}\p{Cf}]+(?<!\s)$/u);
export const workspaceThemeText = z.union([message, workspaceThemeTextRef]);
const workspaceThemeCatalogs = z.record(tag, z.record(key, message));
export type WorkspaceThemeText = z.infer<typeof workspaceThemeText>;
export const themeLocaleDeclaration = z.strictObject({ defaultLanguage: tag });
export const workspaceThemeLocalization = themeLocaleDeclaration.extend({ catalogs: workspaceThemeCatalogs });
type Localization = z.infer<typeof workspaceThemeLocalization>;

export function themeLocaleTag(path: string) {
  const language = /^locales\/([^/]+)\.json$/.exec(path)?.[1];
  return language && tag.safeParse(language).success && canonical(language) === language ? language : undefined;
}

/** Directory and archive readers supply bytes, never a host path chosen by the theme. */
export class ThemeLocaleFiles {
  private readonly catalogs = new Map<string, unknown>();
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  add(path: string, bytes: Uint8Array) {
    const language = themeLocaleTag(path);
    if (!language || this.catalogs.has(language) || this.catalogs.size >= themeLocaleCount || bytes.byteLength > themeLocaleLimit)
      throw new WorkspaceThemeValidationError(`Invalid theme locale: ${path}`);
    try { this.catalogs.set(language, JSON.parse(this.decoder.decode(bytes))); }
    catch { throw new WorkspaceThemeValidationError(`Invalid UTF-8 or JSON: ${path}`); }
  }

  resolve(source: unknown) {
    if (!this.catalogs.size && !(source && typeof source === "object" && "localization" in source)) return source;
    const declaration = z.object({ localization: themeLocaleDeclaration }).safeParse(source);
    if (!declaration.success) throw new WorkspaceThemeValidationError("theme.json.localization: use defaultLanguage and separate locales/<language>.json files");
    return { ...source as object, localization: {
      defaultLanguage: declaration.data.localization.defaultLanguage, catalogs: Object.fromEntries(this.catalogs),
    } };
  }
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
    if (entries.length > themeLocaleCount) issue(["localization", "catalogs"], "语言包数量超限");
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
    const order = language ? [...localeCandidates(language), "en", defaultLanguage] : [defaultLanguage];
    for (const tag of new Set(order)) if (Object.hasOwn(catalogs, tag)) candidates.push(catalogs[tag]!);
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

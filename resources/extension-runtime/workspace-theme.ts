import { z } from "zod";
import { uiThemeColorKeys, type UiThemeColorKey } from "./ui-theme.ts";
import { checkWorkspaceThemeLocalization, themeLocaleLimit, themeLocaleCount, themeLocaleTag, ThemeLocaleFiles,
  workspaceThemeLocalization, workspaceThemeTextRef, workspaceThemeTranslator } from "./workspace-theme-text.ts";
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";

export const workspaceThemeFileLimit = 48 * 1024;
export const workspaceThemeAssetLimit = 4 * 1024 * 1024;
export const workspaceThemePreviewLimit = 384 * 1024;
export const workspaceThemeAssetsLimit = 8 * 1024 * 1024;
export const workspaceThemeZipLimit = workspaceThemeAssetsLimit + 128 * 1024 + themeLocaleCount * themeLocaleLimit;
const image = z.string().max(120).regex(/^assets\/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*\/)*[a-z0-9]+(?:[-_][a-z0-9]+)*\.png$/);
export const themeWebPath = /^(?:(?!node_modules\/|locales\/)[a-z][a-z0-9_-]*\/){0,3}[a-z][a-z0-9_-]*\.(?:html|css|js|mjs)$/;
const webFile = z.string().max(120).regex(themeWebPath);
const navigation = z.enum(["apps","agents","sessions","projects","models","chat","capabilities","panels","previews","system","management","directory","processes"]);
const frontend = z.strictObject({
  sdk: z.literal(1),
  html: webFile.regex(/\.html$/),
  script: webFile.regex(/\.m?js$/),
  style: webFile.regex(/\.css$/).optional(),
  navigation: z.array(navigation).max(navigation.options.length).refine(keys=>new Set(keys).size===keys.length).optional(),
  state: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)).max(32).refine(keys=>new Set(keys).size===keys.length).optional(),
  images: z.array(image).max(12).refine(paths=>new Set(paths).size===paths.length).optional(),
});
export const workspaceThemeId = /^[a-z][a-z0-9-]{0,47}$/;
export const reservedWorkspaceThemeIds = ["standard", "desktop"] as const;
export function assertCustomWorkspaceThemeId(id: string) {
  if (!workspaceThemeId.test(id) || reservedWorkspaceThemeIds.some(reserved => id === reserved))
    throw new WorkspaceThemeValidationError("请为主题使用有效的独立 ID，不能使用 Pinory 内置主题的 ID");
}
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const optionalColor = color.optional();
const palette = z.strictObject(Object.fromEntries(uiThemeColorKeys.map(key => [key, optionalColor])) as
  Record<UiThemeColorKey, typeof optionalColor>);
const label = z.union([z.string().min(1).max(48).regex(/^(?!\s)[^\p{Cc}\p{Cf}]+(?<!\s)$/u), workspaceThemeTextRef]);
const optionId = z.string().regex(workspaceThemeId);
const wallpaperChoice = z.strictObject({ id: optionId, name: label, asset: image });
const paletteChoice = z.strictObject({
  id: optionId, name: label, mode: z.enum(["light", "dark"]),
  colors: palette.optional(), wide: palette.optional(), narrow: palette.optional(),
});
const uniqueIds = (items: readonly { id: string }[]) => new Set(items.map(item => item.id)).size === items.length;
const screen = z.enum(["wide", "narrow"]);
const layoutSelections = z.record(optionId, optionId).refine(items => Object.keys(items).length <= 6, "排版设置数量超限");
export const workspaceThemePreferencesSchema = z.strictObject({
  language: z.string().max(35).refine(tag => themeLocaleTag(`locales/${tag}.json`) === tag).optional(),
  palette: optionId.optional(), wallpaper: optionId.nullable().optional(), backgroundColor: color.optional(),
  layout: z.partialRecord(screen, layoutSelections).optional(),
});
export type WorkspaceThemePreferences = z.infer<typeof workspaceThemePreferencesSchema>;
const layoutOptions = z.array(z.strictObject({
  id: optionId, name: label,
  choices: z.array(z.strictObject({
    id: optionId, name: label,
  })).min(2).max(6).refine(uniqueIds, "排版选项 ID 不能重复"),
})).min(1).max(6).refine(uniqueIds, "排版设置 ID 不能重复");
const variant = z.strictObject({
  density: z.enum(["standard", "compact"]).optional(),
  layoutOptions: layoutOptions.optional(),
  wallpaper: image.optional(),
});
export const workspaceThemeSchema = z.strictObject({
  format: z.literal("pinory-workspace-theme"),
  schemaVersion: z.literal(4),
  id: z.string().regex(workspaceThemeId),
  name: label,
  localization: workspaceThemeLocalization.optional(),
  frontend,
  wide: variant.optional(),
  narrow: variant.optional(),
  previews: z.strictObject({ wide: image.optional(), narrow: image.optional() }).optional(),
  palettes: z.array(paletteChoice).min(1).max(12).refine(uniqueIds, "配色 ID 不能重复").optional(),
  customization: z.strictObject({
    backgroundColor: z.literal(true).optional(),
    wallpapers: z.array(wallpaperChoice).max(12).refine(uniqueIds, "壁纸 ID 不能重复").optional(),
  }).optional(),
}).superRefine((theme, ctx) => {
  checkWorkspaceThemeLocalization(theme, (path, message) => ctx.addIssue({ code: "custom", path, message }));
});

export type WorkspaceTheme = z.infer<typeof workspaceThemeSchema>;

/** Shared by the upload verifier and the browser (including editable project folders).
 * This catches packaging errors. The sandbox and CSP enforce the actual boundary. */
export function themeSourceText(path:string, bytes:Uint8Array) {
  if(bytes.byteLength>workspaceThemeAssetLimit)throw new WorkspaceThemeValidationError(`Theme source too large: ${path}`);
  let text:string;
  try {text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
  catch {throw new WorkspaceThemeValidationError(`Invalid UTF-8: ${path}`);}
  if(!text.trim()||text.includes("\0"))throw new WorkspaceThemeValidationError(`Invalid theme source: ${path}`);
  if(path.endsWith(".html") && /<\s*(?:script|link|base|meta|iframe|frame|object|embed)\b|\s(?:src|href|srcset|action|poster|ping|formaction|xlink:href)\s*=\s*["']?\s*(?:\/\/|[a-z][\w+.-]*:\/\/)/i.test(text)
    || !path.endsWith("js") && /@import\b|url\(\s*["']?\s*(?:\/\/|[a-z][\w+.-]*:\/\/)/i.test(text)
    || path.endsWith("js") && /\b(?:fetch|import|WebSocket|EventSource|Worker|sendBeacon)\s*\(\s*["'`](?:https?:|wss?:|\/\/|\/api\/)/i.test(text))
    throw new WorkspaceThemeValidationError(`Use offline theme resources: ${path}`);
  return text;
}

export function workspaceThemeName(theme: WorkspaceTheme, language?: string): string {
  return workspaceThemeTranslator(theme.localization, language)(theme.name);
}

export function workspaceThemeAllowsPreferences(theme: WorkspaceTheme, preferences: WorkspaceThemePreferences): boolean {
  return (preferences.palette === undefined || !!theme.palettes?.some(item => item.id === preferences.palette)) &&
    (preferences.wallpaper === undefined || !!theme.customization?.wallpapers &&
      (preferences.wallpaper === null || theme.customization.wallpapers.some(item => item.id === preferences.wallpaper))) &&
    (preferences.backgroundColor === undefined || theme.customization?.backgroundColor === true) &&
    screen.options.every(side => Object.entries(preferences.layout?.[side] ?? {}).every(([key, selected]) =>
      theme[side]?.layoutOptions?.find(option => option.id === key)?.choices.some(choice => choice.id === selected)));
}

export function workspaceThemeAssetPaths(theme: WorkspaceTheme): string[] {
  return [...new Set([theme.frontend?.html, theme.frontend?.script, theme.frontend?.style, ...theme.frontend?.images ?? [],
    theme.wide?.wallpaper, theme.narrow?.wallpaper,
    theme.previews?.wide, theme.previews?.narrow, ...theme.customization?.wallpapers?.map(item => item.asset) ?? []]
    .filter(path => path !== undefined))].sort();
}

export function workspaceThemeJsonSchema() {
  return z.toJSONSchema(workspaceThemeSchema, { io: "input", reused: "ref", override: ({ zodSchema, jsonSchema }) => {
    // Only the in-memory representation includes resolved catalog contents.
    if (zodSchema === workspaceThemeLocalization) {
      delete jsonSchema.properties?.catalogs;
      jsonSchema.required = ["defaultLanguage"];
    }
  } });
}

type Issue = z.core.$ZodIssue;

// Report the closest
// branch, keeping nested paths relative to the root manifest.
function manifestIssues(issues: readonly Issue[], parent: readonly PropertyKey[] = []): Issue[] {
  return issues.flatMap(issue => {
    const path = [...parent, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors.length) {
      const branches = issue.errors.map(branch => manifestIssues(branch, path));
      return branches.reduce((best, branch) => {
        const depth = (entries: Issue[]) => Math.max(...entries.map(entry => entry.path.length + Number(entry.code === "unrecognized_keys")));
        if (depth(branch) !== depth(best)) return depth(branch) > depth(best) ? branch : best;
        return branch.length < best.length ? branch : best;
      });
    }
    return [{ ...issue, path }];
  });
}

function manifestIssueText(issue: Issue): string {
  const path = "theme.json" + issue.path.map(key => typeof key === "number" ? `[${key}]` : `.${String(key)}`).join("");
  switch (issue.code) {
    case "unrecognized_keys": {
      const keys = issue.keys.slice(0, 3).map(key => /^[a-z][a-z0-9_-]{0,47}$/i.test(key) ? key : "（无效字段名）");
      return `${path}：不支持的字段 ${keys.join("、")}`;
    }
    case "invalid_value": return `${path}：应为 ${issue.values.map(String).join("、")}`;
    case "invalid_type": return `${path}：缺少必填值或类型错误（${issue.expected}）`;
    case "too_small": return `${path}：至少为 ${issue.minimum}`;
    case "too_big": return `${path}：最多为 ${issue.maximum}`;
    case "invalid_format": return `${path}：格式不符合规范`;
    case "custom": return `${path}：${issue.message}`;
    default: return `${path}：不符合主题包规范`;
  }
}

export function validateWorkspaceTheme(json: unknown): WorkspaceTheme {
  const parsed = workspaceThemeSchema.safeParse(json);
  if (!parsed.success) throw new WorkspaceThemeValidationError(manifestIssues(parsed.error.issues).slice(0, 3).map(manifestIssueText).join("；"));
  return parsed.data;
}

export function readWorkspaceThemeJson(content: string): unknown {
  try { return JSON.parse(content); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new WorkspaceThemeValidationError("theme.json 不是有效的 JSON");
  }
}

export function parseWorkspaceTheme(content: string, locales = new ThemeLocaleFiles()): WorkspaceTheme {
  if (new TextEncoder().encode(content).byteLength > workspaceThemeFileLimit) throw new WorkspaceThemeValidationError("theme.json 超过 48 KiB");
  return validateWorkspaceTheme(locales.resolve(readWorkspaceThemeJson(content)));
}

/** Serialize the same files for installation, publishing previews and ZIP downloads. */
export function workspaceThemeDocuments(theme: WorkspaceTheme) {
  const files = new Map<string, string>();
  const { localization } = theme;
  const manifest = localization ? { ...theme, localization: { defaultLanguage: localization.defaultLanguage } } : theme;
  const encoder = new TextEncoder();
  const json = JSON.stringify(manifest);
  if (encoder.encode(json).length > workspaceThemeFileLimit) throw new WorkspaceThemeValidationError("theme.json 超过 48 KiB");
  files.set("theme.json", json);
  if (localization) for (const language of Object.keys(localization.catalogs).sort()) {
    const path = `locales/${language}.json`;
    const text = JSON.stringify(localization.catalogs[language]);
    if (!themeLocaleTag(path) || encoder.encode(text).length > themeLocaleLimit)
      throw new WorkspaceThemeValidationError(`Invalid theme locale: ${path}`);
    files.set(path, text);
  }
  return files;
}

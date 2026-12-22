import { lstatSync, opendirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { canonicalLocale, parsePackageDisplay, type SettingText } from "../../resources/extension-runtime/localization.mjs";
import type { ExtensionConfigHint } from "../shared/extension-config.ts";
import type { DisplayLocales } from "../shared/extension-display.ts";
import { writeJsonAtomic } from "./json-file.ts";

export const displayIndexFile = ".pinory-display.json";
const maxIndexBytes = 256 * 1024;
type DisplayIndex = { languages: string[]; package: DisplayLocales; apps: Record<string, DisplayLocales>; settings: Record<string, Record<string, SettingText>>; tools?: Record<string, DisplayLocales> };
type Manifest = { name?: unknown; description?: unknown; displayLocales?: unknown; mcp?: { servers?: Record<string, unknown> }; uiHints?:Record<string,ExtensionConfigHint>; apps?: { id: string; label?: unknown; displayLocales?: unknown }[] };
const dictionary = <T>(): Record<string, T> => Object.create(null);

/** Authoring, install and publication only. No UI request opens pinory-locales/. */
export function compileDisplayCatalog(root: string, manifest: Manifest): DisplayIndex {
  if (typeof manifest.name !== "string" || !manifest.name.trim() || manifest.name.length > 120) throw new Error("Manifest name (English) is required, up to 120 characters");
  if (manifest.displayLocales !== undefined) throw new Error("Put display translations in pinory-locales/<language>.json: display");
  const views = new Set<string>();
  for (const view of manifest.apps ?? []) {
    if (view.displayLocales !== undefined) throw new Error("Put App translations in locale display.apps");
    if (view.label !== undefined && (typeof view.label !== "string" || !view.label.trim() || view.label.length > 120)) throw new Error(`Invalid English App label: ${view.id}`);
    views.add(view.id);
  }
  for (const [path, hint] of Object.entries(manifest.uiHints ?? {})) if (hint.locales) throw new Error(`Put ${path} translations in locale display.settings`);
  const index: DisplayIndex = { languages: [], package: dictionary(), apps: dictionary(), settings: dictionary() };
  const dir = join(root, "pinory-locales"), stat = lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return index;
  if (!stat.isDirectory()) throw new Error("pinory-locales must be a package directory");
  const handle = opendirSync(dir);
  let count = 0;
  try {
    for (let entry; (entry = handle.readSync());) {
      const tag = entry.name.replace(/\.json$/, "");
      if (++count > 48 || !entry.isFile() || canonicalLocale(tag) !== tag || entry.name !== `${tag}.json`) throw new Error(`Invalid language file: pinory-locales/${entry.name}`);
      const path = join(dir, entry.name), file = lstatSync(path);
      if (!file.isFile() || file.size > 256 * 1024) throw new Error(`Invalid language file: pinory-locales/${entry.name}`);
      try {
        const display = parsePackageDisplay(readFileSync(path, "utf8"), tag);
        index.languages.push(tag);
        if (!display) continue;
        if (tag === "en" && display.name) throw new Error("English package name belongs in manifest.name");
        if (display.name || display.description) index.package[tag] = { name: display.name, description: display.description };
        for (const [id, fields] of Object.entries(display.apps ?? {})) {
          if (!views.has(id)) throw new Error(`Unknown App: ${id}`);
          if (tag === "en" && fields.name) throw new Error(`English App name belongs in apps[${id}].label`);
          (index.apps[id] ??= dictionary())[tag] = fields;
        }
        for (const [path, labels] of Object.entries(display.settings ?? {})) {
          if (!Object.hasOwn(manifest.uiHints ?? {}, path)) throw new Error(`Unknown setting: ${path}`);
          (index.settings[path] ??= dictionary())[tag] = labels;
        }
        for (const [id, name] of Object.entries(display.tools ?? {})) {
          if (!Object.hasOwn(manifest.mcp?.servers ?? {}, id.split("/")[0]!)) throw new Error(`Unknown MCP server for tool: ${id}`);
          ((index.tools ??= dictionary())[id] ??= dictionary())[tag] = { name };
        }
      } catch (cause) { throw new Error(`pinory-locales/${entry.name}: ${(cause as Error).message}`, { cause }); }
    }
  } finally { handle.closeSync(); }
  index.languages.sort();
  if (Buffer.byteLength(JSON.stringify(index)) + 1 > maxIndexBytes) throw new Error("Extension display index exceeds 256 KiB");
  return index;
}

export function prepareDisplayCatalog(root: string, manifest: Manifest, output = root) {
  const index = compileDisplayCatalog(root, manifest);
  const file = join(output, displayIndexFile), existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw new Error("Invalid locale index file");
  if (!Object.values(index).some(group => Object.keys(group).length)) {
    if (existing) unlinkSync(file);
  } else if (!existing || existing.size > maxIndexBytes || readFileSync(file, "utf8") !== JSON.stringify(index) + "\n") {
    writeJsonAtomic(file, index, { compact: true });
  }
  return index;
}

export function directoryConfigHints(hints: Record<string,ExtensionConfigHint>, display?: DisplayIndex) {
  if (!display?.settings || !Object.keys(display.settings).length) return hints;
  return Object.fromEntries(Object.entries(hints).map(([path,hint]) => [path,
    Object.hasOwn(display.settings,path) ? {...hint,locales:display.settings[path]} : hint]));
}

// Presentation-only cache, shared across projects using the same installation.
const cache = new Map<string, { revision: string; index: DisplayIndex }>();
export function installedDisplayCatalog(root: string): DisplayIndex | undefined {
  const file = join(root, displayIndexFile);
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > maxIndexBytes) { cache.delete(file); return; }
    const revision = `${stat.dev}:${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`;
    const old = cache.get(file);
    if (old?.revision === revision) return old.index;
    const index: DisplayIndex = JSON.parse(readFileSync(file, "utf8"));
    if (!index?.package || !index.apps) return;
    cache.set(file, {revision, index});
    if (cache.size > 512) cache.delete(cache.keys().next().value!);
    return index;
  } catch { return; }
}

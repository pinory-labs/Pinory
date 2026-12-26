import { lstat, opendir, realpath } from "node:fs/promises";
import type { Stats } from "node:fs";
import { join, resolve } from "node:path";
import { localeCandidates, parseLocaleCatalog, type LocaleCatalog } from "../../resources/extension-runtime/localization.mjs";
import { interfaceLocaleFile, isInterfaceLocaleTag, preferredLanguage, type InterfaceCatalogs } from "../shared/interface-locales.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { pathKey } from "./path-utils.ts";
import { readOrdinarySnapshot } from "./security/snapshot-file.ts";

type Pack = { language: string; directory: string; sourceVersion: string; name: string };
type CachedCatalog = { pack: Pack; revision: string; catalog: LocaleCatalog; defaults?: LocaleCatalog };
const limit = 256 * 1024;
const maxLanguages = 128;
const directoryCacheMs = 2_000;
const directoryCacheLimit = 64;
const decoder = new TextDecoder("utf-8", { fatal: true });

// Project authors can translate the everyday workbench, not host commands,
// credentials, access decisions or confirmations. New terms are opt-in here.
const projectLabels = new Set([
  "agent", "agentConversation", "agentMenu", "agentName", "agentNavigation", "agentsAndBots", "agentsAndProjects",
  "app", "appArea", "appCatalogUnavailable", "appConversation", "appDetails", "appDirectory", "appIcons", "appList",
  "applications", "appearance", "attachmentFile", "attachmentNamed", "chat", "chatDraftRestored", "chatLabel",
  "chatLoadFailed", "chatMessageCopied", "chatMessagesFailed", "chatMissing", "chatModel", "chatSwitched",
  "chatToolFailed", "chatToolResult", "contextSummarized", "contextWindowTokens", "conversation", "conversationsLabel",
  "conversationStatistics", "desktopPreview", "directory", "directoryReady", "directoryRefreshed", "draftPlaceholder",
  "extensionCategories", "extensions", "fileChanges", "fileType", "filesAttached", "folder", "followPinory",
  "languageName", "message", "messageAttachments", "messageWindowCount", "messagesAppearAfterLoading", "openApps",
  "palette", "pinnedSessions", "plugin", "plugins", "previewLoading", "previewUnsupported", "projectAndConversations",
  "projectFolders", "projectLabel", "projectMenu", "projectName", "projectsAndConversations", "projectRoot",
  "queued", "recordingVoice", "reviewFileCount", "sending", "sessionChildBranch", "sessionList", "sessionMainBranch",
  "sessionName", "sessionsFor", "themeDefault", "themeLanguage", "themeSelected", "tokenBreakdown", "tokenCacheRead",
  "tokenCacheWrite", "tokenInput", "tokenOutput", "toolCalling", "toolNoOutput", "toolPending", "toolRunning",
  "turnPlanProgress", "turnProcessedDuration", "turnTotalUsage", "wallpaper", "windowTitle", "workspaceConnected",
  "workspaceConnecting", "workspaceDisconnected", "workspaceLabel", "workspaceNavigation", "workspaceProjectChanged",
  "workspaceRefreshing", "workspaceStatus",
]);

async function json(path: string, max: number, expected?: Stats) {
  const value = JSON.parse(decoder.decode(await readOrdinarySnapshot(path, max, expected)));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON dictionary");
  return value;
}

export class InterfaceLocaleStore {
  private readonly cache = new Map<string, CachedCatalog>();
  private readonly directories = new Map<string, { expiresAt: number; packs: Map<string, Pack> }>();
  private readonly listings = new Map<string, Promise<Map<string, Pack>>>();
  private readonly loading = new WeakMap<Pack, { defaults?: LocaleCatalog; catalog: Promise<LocaleCatalog> }>();
  private readonly system: string;
  private readonly global?: string;

  constructor(system = join(resourcesDir, "locales"), global?: string) {
    this.system = system;
    this.global = global;
  }

  private discover(root: string) {
    const cached = this.directories.get(root);
    if (cached) {
      this.directories.delete(root);
      if (cached.expiresAt > Date.now()) {
        this.directories.set(root, cached);
        return Promise.resolve(cached.packs);
      }
    }
    const pending = this.listings.get(root);
    if (pending) return pending;
    const read = this.scan(root).then(packs => {
      if (this.directories.size >= directoryCacheLimit) this.directories.delete(this.directories.keys().next().value!);
      this.directories.set(root, { expiresAt: Date.now() + directoryCacheMs, packs });
      return packs;
    }).catch(error => {
      if (root === this.system) throw error;
      return new Map<string, Pack>();
    }).finally(() => { this.listings.delete(root); });
    this.listings.set(root, read);
    return read;
  }

  private async scan(root: string) {
    const result = new Map<string, Pack>();
    if (!(await lstat(root).catch(() => undefined))?.isDirectory() ||
      pathKey(await realpath(root).catch(() => "")) !== pathKey(resolve(root))) return result;
    const handle = await opendir(root).catch(() => undefined);
    if (!handle) return result;
    let scanned = 0;
    for await (const entry of handle) {
      if (++scanned > maxLanguages * 2 || result.size >= maxLanguages) break;
      const language = entry.name;
      if (!entry.isDirectory() || !isInterfaceLocaleTag(language)) continue;
      const directory = join(root, language);
      try {
        const meta = await json(join(directory, "language.json"), 2048);
        if (meta.language !== language || typeof meta.name !== "string" || !meta.name.trim() ||
          meta.name.length > 64 || /[<>\p{Cc}\p{Cf}]/u.test(meta.name) ||
          typeof meta.sourceVersion !== "string" || !/^[\w.:-]{1,100}$/.test(meta.sourceVersion)) continue;
        result.set(language, { directory, language, sourceVersion: meta.sourceVersion, name: meta.name.trim() });
      } catch { /* A partially copied pack must not break startup. */ }
    }
    return result;
  }

  private load(pack: Pack, defaults?: LocaleCatalog) {
    // Pack objects live for one directory snapshot. Reuse its file checks and
    // parsing until discovery refreshes the snapshot, including concurrent reads.
    const cached = this.cache.get(pack.directory);
    if (cached?.pack === pack && cached.defaults === defaults) return Promise.resolve(this.keep(cached));
    const pending = this.loading.get(pack);
    if (pending && pending.defaults === defaults) return pending.catalog;
    const catalog = this.readPack(pack, defaults).finally(() => {
      if (this.loading.get(pack)?.catalog === catalog) this.loading.delete(pack);
    });
    this.loading.set(pack, { defaults, catalog });
    return catalog;
  }

  private keep(entry: CachedCatalog) {
    this.cache.delete(entry.pack.directory);
    if (this.cache.size >= 8) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(entry.pack.directory, entry);
    return entry.catalog;
  }

  private async readPack(pack: Pack, defaults?: LocaleCatalog) {
    const { directory, language, sourceVersion } = pack;
    const files: string[] = [];
    let entries = 0;
    for await (const item of await opendir(directory)) {
      if (++entries > 128) throw new Error(`Too many language files for ${language}`);
      if (item.name === "language.json" || !item.name.endsWith(".json")) continue;
      if (files.length >= 32 || !item.isFile() || !interfaceLocaleFile.test(item.name))
        throw new Error(`Invalid language files for ${language}`);
      files.push(join(directory, item.name));
    }
    if (!files.length) throw new Error(`Missing language files for ${language}`);
    files.sort();
    const stats = await Promise.all(files.map(path => lstat(path)));
    if (stats.some(stat => !stat.isFile() || stat.nlink !== 1) || stats.reduce((sum, stat) => sum + stat.size, 0) > limit)
      throw new Error(`Invalid language size for ${language}`);
    const revision = JSON.stringify([sourceVersion, files, stats.map(stat => [stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size])]);
    const cached = this.cache.get(directory);
    if (cached && cached.revision === revision && cached.defaults === defaults) return this.keep({ ...cached, pack });
    const messages = Object.create(null);
    for (const group of await Promise.all(files.map((path, index) => json(path, limit, stats[index])))) {
      for (const [key, message] of Object.entries(group)) {
        if (Object.hasOwn(messages, key) || (typeof message === "string" && !message.trim()))
          throw new Error(`Duplicate or empty translation: ${key}`);
        messages[key] = message;
      }
    }
    const catalog = parseLocaleCatalog(JSON.stringify({ language, sourceVersion, messages }), {
      language, sourceVersion: defaults?.sourceVersion, defaults: defaults?.messages,
    });
    return this.keep({ pack, revision, catalog, defaults });
  }

  async read(preferences: readonly string[], options: { checkAll?: boolean; projectDir?: string } = {}): Promise<InterfaceCatalogs> {
    const { checkAll = false, projectDir } = options;
    const [system, global, project] = await Promise.all([
      this.discover(this.system),
      this.global ? this.discover(this.global) : undefined,
      projectDir ? this.discover(join(projectDir, ".pi", "locales")) : undefined,
    ]);
    const english = system.get("en");
    if (!english) throw new Error("Missing Pinory English language pack");
    const defaults = await this.load(english);
    const catalogs: InterfaceCatalogs["catalogs"] = { en: defaults };
    const workspaceCatalogs: InterfaceCatalogs["catalogs"] = Object.create(null);
    const names: InterfaceCatalogs["names"] = Object.create(null);
    const globalNames: InterfaceCatalogs["names"] = Object.create(null);
    for (const layer of [system, global, project])
      for (const [tag, pack] of layer ?? []) {
        if (pack.sourceVersion !== defaults.sourceVersion) continue;
        if (!Object.hasOwn(names, tag) && Object.keys(names).length >= maxLanguages) break;
        names[tag] = pack.name;
        if (layer !== project) globalNames[tag] = pack.name;
      }
    const attempted = new Set<string>();
    const loadTag = async (tag: string) => {
      if (attempted.has(tag)) return;
      attempted.add(tag);
      const load = async (layer?: Map<string, Pack>) => {
        const pack = layer?.get(tag);
        if (!pack) return;
        try { return await this.load(pack, defaults); }
        catch (error) { if (checkAll && layer === system) throw error; }
      };
      const [shipped, shared, local] = await Promise.all([
        tag === "en" ? defaults : load(system), load(global), load(project),
      ]);
      if (shipped) catalogs[tag] = shipped;
      if (shared || local) workspaceCatalogs[tag] = {
        language: tag, sourceVersion: defaults.sourceVersion,
        messages: { ...shared?.messages, ...Object.fromEntries(Object.entries(local?.messages ?? {}).filter(([key]) => projectLabels.has(key))) },
      };
      const pack = local ? project?.get(tag) : shared ? global?.get(tag) : shipped ? system.get(tag) : undefined;
      if (pack) names[tag] = pack.name;
      else delete names[tag];
      const globalPack = shared ? global?.get(tag) : shipped ? system.get(tag) : undefined;
      if (globalPack) globalNames[tag] = globalPack.name;
      else delete globalNames[tag];
    };
    await loadTag("en");
    if (checkAll) {
      for (const tag of system.keys()) await loadTag(tag);
    } else {
      const requested = preferences.slice(0, 8);
      // A malformed preferred pack must not hide the browser's next choice.
      for (let attempt = 0; attempt <= requested.length; attempt++) {
        const tag = preferredLanguage(requested, names);
        if (attempted.has(tag)) break;
        for (const candidate of localeCandidates(tag)) {
          if (Object.hasOwn(names, candidate)) await loadTag(candidate);
        }
      }
    }
    return { names, catalogs, globalNames, ...(Object.keys(workspaceCatalogs).length ? { workspaceCatalogs } : {}) };
  }
}
export const interfaceLocaleStore = new InterfaceLocaleStore(undefined, join(agentDir, "locales"));

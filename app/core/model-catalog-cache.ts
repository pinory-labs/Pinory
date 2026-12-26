import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cacheDir } from './paths.ts';
import type { ChatModelMetadata } from '../shared/chat-model-capabilities.ts';
import type { MediaModelCapabilities } from '../shared/media-capabilities.ts';

export type ModelCatalog = {
  models: string[];
  modelCapabilities?: Record<string, MediaModelCapabilities>;
  chatModelMetadata?: Record<string, ChatModelMetadata>;
  catalogSource: 'live' | 'builtin' | 'cache';
  fetchedAt: string;
  warning?: string;
};
const cacheFile = join(cacheDir, 'model-catalog-cache.json');
const ttl = 24 * 60 * 60 * 1000;
const keyFor = (baseUrl: string, apiKey: string, api: string) => createHash('sha256').update(api + '\0' + baseUrl.replace(/\/+$/, '') + '\0' + apiKey).digest('hex');
function isCatalog(value: unknown): value is ModelCatalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const catalog = value as ModelCatalog;
  return Array.isArray(catalog.models) && catalog.models.every(id => typeof id === 'string' && id.trim())
    && typeof catalog.fetchedAt === 'string' && Number.isFinite(Date.parse(catalog.fetchedAt));
}
function readCache(): Record<string, ModelCatalog> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => isCatalog(value)));
  } catch { return {}; }
}
/** Read a single disk snapshot for one batch of model metadata lookups. */
export function modelCatalogReader(): typeof readCachedModelCatalog {
  let snapshot: ReturnType<typeof readCache> | undefined;
  const keys = new Map<string, string>();
  return (baseUrl, apiKey, api, allowStale) => {
    const connection = api + '\0' + baseUrl + '\0' + apiKey;
    let key = keys.get(connection);
    if (!key) { key = keyFor(baseUrl, apiKey, api); keys.set(connection, key); }
    return cachedCatalog((snapshot ??= readCache())[key], allowStale);
  };
}

export function readCachedModelCatalog(baseUrl: string, apiKey: string, api: string, allowStale = false): ModelCatalog | undefined {
  return cachedCatalog(readCache()[keyFor(baseUrl, apiKey, api)], allowStale);
}

function cachedCatalog(result: ModelCatalog | undefined, allowStale = false): ModelCatalog | undefined {
  if (!result || !Array.isArray(result.models) || !Number.isFinite(Date.parse(result.fetchedAt))) return undefined;
  if (!allowStale && Date.now() - Date.parse(result.fetchedAt) > ttl) return undefined;
  return { ...result, catalogSource: 'cache' };
}
export function cacheModelCatalog(baseUrl: string, apiKey: string, api: string, catalog: ModelCatalog): void {
  const cache = readCache();
  cache[keyFor(baseUrl, apiKey, api)] = catalog;
  const entries = Object.entries(cache).sort((a, b) => Date.parse(b[1].fetchedAt) - Date.parse(a[1].fetchedAt)).slice(0, 64);
  mkdirSync(dirname(cacheFile), { recursive: true });
  const temp = cacheFile + '.' + randomUUID() + '.tmp';
  try { writeFileSync(temp, JSON.stringify(Object.fromEntries(entries)), 'utf8'); renameSync(temp, cacheFile); }
  finally { if (existsSync(temp)) rmSync(temp); }
}

import { catalogModelIds, providerMediaCapabilities, openRouterVideoCapabilities } from "../shared/provider-capabilities.ts";
import { openRouterImageCatalog, openRouterVideoCatalog } from "../shared/provider-media-catalog.ts";
import type { MediaModelCapabilities } from "../shared/media-capabilities.ts";
import { parseChatModelMetadata, type ChatModelMetadata } from "../shared/chat-model-capabilities.ts";
import { cacheModelCatalog, readCachedModelCatalog, type ModelCatalog } from './model-catalog-cache.ts';
import { resolveChatModelMetadata } from './chat-model-metadata.ts';
import { personalizeOpenRouterCatalog } from '@earendil-works/pi-ai/providers/openrouter';
import { isModelType, type Model } from '@earendil-works/pi-ai';

export type ProviderModelCatalog = ModelCatalog & { modelCapabilities: Record<string, MediaModelCapabilities> };
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export async function fetchProviderModelCatalog(baseUrl: string, apiKey: string, api: string): Promise<ProviderModelCatalog | undefined> {
  const staticIds = catalogModelIds(api);
  if (staticIds) return { models: staticIds, modelCapabilities: Object.fromEntries(staticIds.map(id => [id, providerMediaCapabilities(api, id)!])), catalogSource: "builtin", fetchedAt: new Date().toISOString() };
  const route = api === "openrouter-images" ? "/images/models" : api === "openrouter-videos" ? "/videos/models" : api === "openrouter-image-chat" ? "/models" : api === "xai-images" ? "/image-generation-models" : undefined;
  if (!route) return undefined;
  try {
    const response = await fetch(baseUrl.replace(/\/+$/, "") + route, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`拉取模型目录失败：HTTP ${response.status}`);
    const body = record(await response.json());
    const entries = (Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : []).map(record).filter(entry => typeof entry.id === "string" && entry.id);
    const filtered = entries.filter(entry => api === "openrouter-videos" ? Array.isArray(entry.supported_durations) && entry.supported_durations.length > 0
      : api !== "openrouter-image-chat" || (Array.isArray(record(entry.architecture).output_modalities) && (record(entry.architecture).output_modalities as unknown[]).includes("image") && !String(entry.id).startsWith("openrouter/auto")));
    const catalog: ProviderModelCatalog = { models: filtered.map(entry => String(entry.id)), modelCapabilities: Object.fromEntries(filtered.map(entry => [entry.id,
      api === "openrouter-videos" ? openRouterVideoCapabilities(entry) : providerMediaCapabilities(api, String(entry.id))!])), catalogSource: "live", fetchedAt: new Date().toISOString() };
    cacheModelCatalog(baseUrl, apiKey, api, catalog);
    return catalog;
  } catch (error) {
    const entries = api === "openrouter-images" ? Object.keys(openRouterImageCatalog) : api === "openrouter-videos" ? openRouterVideoCatalog.map(entry => entry.id) : undefined;
    const warning = error instanceof Error ? error.message : String(error);
    const cached = readCachedModelCatalog(baseUrl, apiKey, api, true);
    if (cached) return { ...cached, modelCapabilities: cached.modelCapabilities ?? {}, warning };
    if (!entries) throw error;
    return { models: entries, modelCapabilities: Object.fromEntries(entries.map(id => [id, providerMediaCapabilities(api, id)!])), catalogSource: "builtin", fetchedAt: new Date().toISOString(), warning };
  }
}

export async function fetchChatModelCatalog(baseUrl: string, apiKey: string, api: string, headers?: HeadersInit): Promise<ModelCatalog> {
  const root = baseUrl.replace(/\/+$/, '');
  const urls = api === 'google-generative-ai' || api === 'google-speech'
    ? ['v1beta', 'v1'].map(version => root.replace(/\/v1(?:beta)?$/i, '') + '/' + version + '/models') : [root + '/models'];
  const metadata: Record<string, ChatModelMetadata> = {};
  let firstFailure = '';
  let returned = false;
  for (const url of urls) {
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      const raw = Array.isArray(body) ? body : record(body).data ?? record(body).models;
      if (!Array.isArray(raw)) throw new Error('服务器未返回有效模型目录');
      returned = true;
      for (const item of raw) {
        const entry = record(item);
        const rawId = typeof item === 'string' ? item : entry.id ?? entry.name;
        if (typeof rawId !== 'string' || !rawId.trim()) continue;
        const id = rawId.replace(/^models\//, '');
        metadata[id] = resolveChatModelMetadata({ baseUrl, api }, id, { ...parseChatModelMetadata(entry), source: 'live' })!;
      }
    } catch (error) { firstFailure ||= error instanceof Error ? error.message : String(error); }
  }
  if (!returned) {
    const cached = readCachedModelCatalog(baseUrl, apiKey, api, true);
    if (cached) return { ...cached, chatModelMetadata: Object.fromEntries(cached.models.map(id => [id,
      resolveChatModelMetadata({ baseUrl, api }, id, { ...cached.chatModelMetadata?.[id], source: 'cache' })!])), warning: `获取模型失败：${firstFailure}` };
    throw new Error(`拉取模型失败：${firstFailure}`);
  }
  const hostname = new URL(root).hostname;
  if (apiKey && (hostname === 'openrouter.ai' || hostname.endsWith('.openrouter.ai'))) {
    try {
      // Only manual catalog refreshes contact the key-specific endpoint. Let Pi
      // apply availability, regional limits and prices; generic proxies keep /models.
      const snapshot: Model<'openai-completions'>[] = Object.entries(metadata).map(([id, item]) => ({
        id, name: id, provider: 'openrouter', api: 'openai-completions', baseUrl: root,
        reasoning: item.reasoning ?? false, input: item.vision ? ['text', 'image'] : ['text'],
        contextWindow: item.contextWindow ?? 0, maxTokens: item.maxTokens ?? 0,
        cost: item.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      }));
      const personalized = await personalizeOpenRouterCatalog(snapshot, {
        credential: { type: 'api_key', key: apiKey }, baseUrl: root,
        allowNetwork: true, signal: AbortSignal.timeout(15000), publish: async () => false
      });
      const allowed = new Set(personalized.map(model => model.id));
      for (const id of Object.keys(metadata)) if (!allowed.has(id)) delete metadata[id];
      for (const model of personalized) {
        if (!isModelType(model, 'chat')) continue;
        metadata[model.id] = { ...metadata[model.id],
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          ...(model.maxTokens ? { maxTokens: model.maxTokens } : {}), cost: model.cost };
      }
    } catch (error) { firstFailure ||= error instanceof Error ? error.message : String(error); }
  }
  const catalog: ModelCatalog = { models: Object.keys(metadata).sort((a, b) => a.localeCompare(b)), chatModelMetadata: metadata,
    catalogSource: 'live', fetchedAt: new Date().toISOString(), ...(firstFailure ? { warning: `部分目录未能获取：${firstFailure}` } : {}) };
  cacheModelCatalog(baseUrl, apiKey, api, catalog);
  return catalog;
}

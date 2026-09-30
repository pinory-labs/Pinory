import { catalogModelIds, providerMediaCapabilities, openRouterVideoCapabilities } from "../shared/provider-capabilities.ts";
import { openRouterImageCatalog, openRouterVideoCatalog } from "../shared/provider-media-catalog.ts";
import type { MediaModelCapabilities } from "../shared/media-capabilities.ts";

export type ProviderModelCatalog = { models: string[]; modelCapabilities: Record<string, MediaModelCapabilities>; catalogSource: "live" | "builtin" };
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export async function fetchProviderModelCatalog(baseUrl: string, apiKey: string, api: string): Promise<ProviderModelCatalog | undefined> {
  const staticIds = catalogModelIds(api);
  if (staticIds) return { models: staticIds, modelCapabilities: Object.fromEntries(staticIds.map(id => [id, providerMediaCapabilities(api, id)!])), catalogSource: "builtin" };
  const route = api === "openrouter-images" ? "/images/models" : api === "openrouter-videos" ? "/videos/models" : api === "openrouter-image-chat" ? "/models" : api === "xai-images" ? "/image-generation-models" : undefined;
  if (!route) return undefined;
  try {
    const response = await fetch(baseUrl.replace(/\/+$/, "") + route, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`拉取模型目录失败：HTTP ${response.status}`);
    const body = record(await response.json());
    const entries = (Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : []).map(record).filter(entry => typeof entry.id === "string" && entry.id);
    const filtered = entries.filter(entry => api === "openrouter-videos" ? Array.isArray(entry.supported_durations) && entry.supported_durations.length > 0
      : api !== "openrouter-image-chat" || (Array.isArray(record(entry.architecture).output_modalities) && (record(entry.architecture).output_modalities as unknown[]).includes("image") && !String(entry.id).startsWith("openrouter/auto")));
    return { models: filtered.map(entry => String(entry.id)), modelCapabilities: Object.fromEntries(filtered.map(entry => [entry.id,
      api === "openrouter-videos" ? openRouterVideoCapabilities(entry) : providerMediaCapabilities(api, String(entry.id))!])), catalogSource: "live" };
  } catch (error) {
    const entries = api === "openrouter-images" ? Object.keys(openRouterImageCatalog) : api === "openrouter-videos" ? openRouterVideoCatalog.map(entry => entry.id) : undefined;
    if (!entries) throw error;
    return { models: entries, modelCapabilities: Object.fromEntries(entries.map(id => [id, providerMediaCapabilities(api, id)!])), catalogSource: "builtin" };
  }
}

import { resolveTemplateConfigValue } from "./model-config-values.ts";
import { fetchProviderModelCatalog as fetchAdapterModelCatalog, fetchChatModelCatalog } from "./provider-model-catalog.ts";

export async function fetchProviderModelCatalog(baseUrlInput: string, apiKeyInput: string, apiInput = "openai-completions") {
  const baseUrl = baseUrlInput.trim();
  if (!baseUrl) throw new Error('baseUrl 不能为空');
  const apiKey = resolveTemplateConfigValue(apiKeyInput.trim()) ?? '', api = apiInput.trim();
  const catalog = await fetchAdapterModelCatalog(baseUrl, apiKey, api);
  return catalog ?? fetchChatModelCatalog(baseUrl, apiKey, api, buildModelListHeaders(api, apiKey));
}

function buildModelListHeaders(api: string, apiKey: string | undefined): HeadersInit | undefined {
  if (!apiKey) return undefined;
  if (api === "google-generative-ai") return { "x-goog-api-key": apiKey };
  return { Authorization: `Bearer ${apiKey}` };
}

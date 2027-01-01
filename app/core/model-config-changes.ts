import type { UiModelsConfig, UiModelConfigProvider } from './model-config.ts';

export type ModelConfigChange = { runtimeProviders: string[]; metadataProviders: string[] };
const fingerprint = (value: unknown) => JSON.stringify(value);
function runtimeFields(provider: UiModelConfigProvider) {
  return { profile: provider.profile, baseUrl: provider.baseUrl, api: provider.api, apiKey: provider.apiKey,
    credentialRevision: provider.credentialRevision, authHeader: provider.authHeader,
    credentialSource: provider.credentialSource, connectionUnavailable: provider.connectionUnavailable,
    developerRoleMode: provider.developerRoleMode, modelOverrides: provider.modelOverrides, models: provider.models.map(model => ({
      id: model.id, api: model.api, baseUrl: model.baseUrl, reasoning: model.reasoning, reasoningMode: model.reasoningMode, visionMode: model.visionMode,
      input: model.input, contextWindow: model.contextWindow ?? model.catalog?.contextWindow, maxTokens: model.maxTokens ?? model.catalog?.maxTokens,
      thinkingCompat: model.thinkingCompat, thinkingLevelMap: model.thinkingLevelMap, developerRoleMode: model.developerRoleMode,
      maxTokensField: model.maxTokensField, sessionAffinityFormat: model.sessionAffinityFormat, strictTools: model.strictTools,
      efforts: model.catalog?.efforts, mandatoryReasoning: model.catalog?.mandatoryReasoning
    })).sort((a, b) => a.id.localeCompare(b.id)) };
}
export function classifyModelConfigChange(before: UiModelsConfig, after: UiModelsConfig): ModelConfigChange {
  const previous = new Map(before.providers.map(provider => [provider.name, provider]));
  const next = new Map(after.providers.map(provider => [provider.name, provider]));
  const change: ModelConfigChange = { runtimeProviders: [], metadataProviders: [] };
  for (const name of new Set([...previous.keys(), ...next.keys()])) {
    const a = previous.get(name), b = next.get(name);
    if (!a || !b || fingerprint(runtimeFields(a)) !== fingerprint(runtimeFields(b))) change.runtimeProviders.push(name);
    else if (fingerprint(a) !== fingerprint(b)) change.metadataProviders.push(name);
  }
  return change;
}

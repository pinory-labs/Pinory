import type { Api, Model, StreamOptions, ModelsRequestTransforms } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { resolveChatRequestHeaders, chatProtocolDefaults, hasAutomaticChatHeaders } from '../shared/chat-protocol-defaults.ts';
import { resolveModelConnection } from '../shared/model-connections.ts';
import { readModelsConfig, normalizeThinkingLevelMap, type UiModelConfigProvider } from './model-config.ts';

const installed = new WeakMap<ModelRuntime, Map<string, UiModelConfigProvider>>();
const ownedRegistrations = new WeakMap<ModelRuntime, Map<string, ReturnType<ModelRuntime['getRegisteredProviderConfig']>>>();

function installRequestPolicy(runtime: ModelRuntime, providers: Map<string, UiModelConfigProvider>) {
  // Extension stream callbacks only handle the supplier's default API. This public
  // boundary also handles per-model API overrides and compaction.
  const prepareOptions = <T extends (StreamOptions & ModelsRequestTransforms) | undefined>(model: Model<Api>, options: T): T => {
    const provider = providers.get(model.provider);
    if (!provider || runtime.getRegisteredProviderConfig(model.provider) !== ownedRegistrations.get(runtime)?.get(model.provider)) return options;
    const connection = resolveModelConnection(provider, model);
    if (!hasAutomaticChatHeaders(connection)) return options;
    const originalTransform = options?.transformHeaders;
    return {
      ...options,
      transformHeaders: async (headers: Record<string, string | null>) => {
        const auth = await runtime.getAuth(model, { apiKey: options?.apiKey, env: options?.env });
        const merged = resolveChatRequestHeaders(connection, options?.apiKey ?? auth?.auth.apiKey, headers);
        return originalTransform ? originalTransform(merged) : merged;
      }
    } as T;
  };
  const preparePromptCache = <T extends (StreamOptions & ModelsRequestTransforms) | undefined>(model: Model<Api>, options: T): T => {
    const provider = providers.get(model.provider);
    if (!provider || runtime.getRegisteredProviderConfig(model.provider) !== ownedRegistrations.get(runtime)?.get(model.provider)) return options;
    const declaration = provider.models.find(item => item.id === model.id);
    const sessionId = options?.sessionId;
    const cacheRetention = options?.cacheRetention ?? (declaration?.promptCacheRetention || undefined);
    const cacheKeyConfigured = declaration?.promptCacheKey === true;
    const hasConfiguredCachePolicy = declaration !== undefined && (cacheRetention !== undefined || sessionId !== undefined);
    if (!cacheRetention && !(cacheKeyConfigured && sessionId) && !hasConfiguredCachePolicy) return options;
    const next = { ...(options ?? {}) } as StreamOptions & ModelsRequestTransforms;
    if (cacheRetention) next.cacheRetention = cacheRetention;
    const samplingParams = { ...(next.samplingParams ?? {}) };
    if (!Object.hasOwn(samplingParams, "prompt_cache_key")) {
      samplingParams.prompt_cache_key = cacheKeyConfigured && sessionId && cacheRetention !== "none"
        ? sessionId.slice(0, 64)
        : undefined;
    }
    next.samplingParams = samplingParams;
    return next as T;
  };
  const simple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => simple(model, context, preparePromptCache(model, prepareOptions(model, options)));
  const stream = runtime.stream.bind(runtime);
  runtime.stream = ((model, context, options) => stream(model, context, preparePromptCache(model, prepareOptions(model, options)))) as ModelRuntime['stream'];
}

export async function installConfiguredChatAdapters(runtime: ModelRuntime): Promise<void> {
  let providers = installed.get(runtime);
  if (!providers) {
    providers = new Map();
    installed.set(runtime, providers);
    ownedRegistrations.set(runtime, new Map());
    installRequestPolicy(runtime, providers);
  }
  for (const provider of readModelsConfig().providers) {
    const registered = runtime.getRegisteredProviderConfig(provider.name);
    if (runtime.getRegisteredNativeProvider(provider.name) || registered && registered !== ownedRegistrations.get(runtime)?.get(provider.name)) {
      providers.delete(provider.name);
      continue;
    }
    providers.set(provider.name, provider);
    const models = runtime.getModels(provider.name).map(model => {
      const declaration = provider.models.find(item => item.id === model.id);
      const rawOverride = provider.modelOverrides?.[model.id];
      const override = rawOverride && typeof rawOverride === 'object' && !Array.isArray(rawOverride) ? rawOverride : {};
      const connection = resolveModelConnection(provider, model);
      const effective = { ...model, ...(declaration ? {
        reasoning: Object.hasOwn(override, 'reasoning') ? model.reasoning : declaration.reasoning,
        input: Object.hasOwn(override, 'input') ? model.input : declaration.input as ('text' | 'image')[],
        contextWindow: Object.hasOwn(override, 'contextWindow') ? model.contextWindow : declaration.contextWindow ?? declaration.catalog?.contextWindow ?? model.contextWindow,
        maxTokens: Object.hasOwn(override, 'maxTokens') ? model.maxTokens : declaration.maxTokens ?? declaration.catalog?.maxTokens ?? model.maxTokens
      } : {}) };
      if (declaration?.catalog?.cost && !Object.hasOwn(override, 'cost')) {
        effective.cost = { ...model.cost };
        for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
          effective.cost[key] = declaration.cost[key] ?? declaration.catalog.cost[key];
        }
      }
      const manualMap = override.thinkingLevelMap && typeof override.thinkingLevelMap === 'object' && !Array.isArray(override.thinkingLevelMap)
        ? normalizeThinkingLevelMap(override.thinkingLevelMap) : {};
      const defaults = chatProtocolDefaults(connection, { ...effective,
        reasoningMode: Object.hasOwn(override, 'reasoning') ? effective.reasoning ? 'supported' : 'unsupported' : declaration?.reasoningMode,
        thinkingCompat: declaration?.thinkingCompat, thinkingLevelMap: { ...declaration?.thinkingLevelMap, ...manualMap }, catalog: declaration?.catalog });
      const compat = { ...defaults.compat, ...model.compat } as Model<Api>['compat'];
      if (declaration?.promptCacheRetention === 'long') {
        (compat as Record<string, unknown>).supportsLongCacheRetention = true;
      }
      return { ...effective, compat, thinkingLevelMap: defaults.thinkingLevelMap };
    });
    if (models.length) {
      const otherModels = runtime.getAllModels(provider.name).filter(model => model.type === 'image' || model.type === 'classifier');
      runtime.registerProvider(provider.name, { api: provider.api as Api, models: [...models, ...otherModels] });
      ownedRegistrations.get(runtime)!.set(provider.name, runtime.getRegisteredProviderConfig(provider.name));
    }
  }
  await runtime.refresh({ allowNetwork: false });
}

export async function refreshConfiguredChatAdapters(runtime: ModelRuntime): Promise<void> {
  const providers = installed.get(runtime);
  if (providers) {
    for (const name of providers.keys()) {
      if (runtime.getRegisteredProviderConfig(name) === ownedRegistrations.get(runtime)?.get(name) && !runtime.getRegisteredNativeProvider(name)) runtime.unregisterProvider(name);
    }
    providers.clear();
    ownedRegistrations.get(runtime)?.clear();
  }
  await runtime.refresh({ allowNetwork: false });
  await installConfiguredChatAdapters(runtime);
}

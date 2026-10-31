import type { Api, Model, StreamOptions, ModelsRequestTransforms } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { resolveChatRequestHeaders, chatProtocolDefaults, hasAutomaticChatHeaders, automaticChatHeaders } from '../shared/chat-protocol-defaults.ts';
import { resolveModelConnection } from '../shared/model-connections.ts';
import { readModelsConfig, readRuntimeModelProviders, normalizeThinkingLevelMap, type UiModelConfigProvider } from './model-config.ts';
import { configureInputBudget } from './input-budget.ts';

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
        const authorization = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1];
        const apiKey = options?.apiKey ?? authorization?.replace(/^Bearer /i, '');
        const merged = resolveChatRequestHeaders(connection, apiKey, headers);
        return originalTransform ? originalTransform(merged) : merged;
      }
    } as T;
  };
  const simple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => simple(model, context, prepareOptions(model, options));
  const stream = runtime.stream.bind(runtime);
  runtime.stream = ((model, context, options) => stream(model, context, prepareOptions(model, options))) as ModelRuntime['stream'];
}

export async function installConfiguredChatAdapters(runtime: ModelRuntime, projectDir?: string): Promise<void> {
  let providers = installed.get(runtime);
  if (!providers) {
    providers = new Map();
    installed.set(runtime, providers);
    ownedRegistrations.set(runtime, new Map());
    installRequestPolicy(runtime, providers);
  }
  const runtimeConfig = readRuntimeModelProviders(projectDir);
  const declarations = runtimeConfig.providers;
  for (const provider of readModelsConfig(projectDir).providers) {
    const source = runtimeConfig.scope[provider.name];
    const registered = runtime.getRegisteredProviderConfig(provider.name);
    const systemBase = runtimeConfig.systemProviders.has(provider.name);
    const needsLayeredRegistration = systemBase || source === 'project' || source === 'system';
    if ((!needsLayeredRegistration && runtime.getRegisteredNativeProvider(provider.name))
      || registered && registered !== ownedRegistrations.get(runtime)?.get(provider.name) && !needsLayeredRegistration) {
      providers.delete(provider.name);
      continue;
    }
    if (needsLayeredRegistration) {
      const declaration = declarations[provider.name]!;
      const inheritedModels = runtime.getModels(provider.name);
      const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
      const layeredModels = provider.models.map(model => {
        const raw = declaration.models?.find(item => item.id === model.id);
        const base = inheritedModels.find(item => item.id === model.id);
        const override = record(declaration.modelOverrides?.[model.id]);
        return { ...base, ...raw, ...override, type: 'chat' as const, id: model.id, name: model.name, api: (model.api || provider.api) as Api,
          baseUrl: model.baseUrl || provider.baseUrl, reasoning: model.reasoning, input: model.input as ('text' | 'image')[],
          contextWindow: typeof override.contextWindow === 'number' ? override.contextWindow : model.contextWindow ?? model.catalog?.contextWindow ?? base?.contextWindow ?? 128000,
          maxTokens: typeof override.maxTokens === 'number' ? override.maxTokens : model.maxTokens ?? model.catalog?.maxTokens ?? base?.maxTokens ?? 16384,
          cost: { input: model.cost.input ?? base?.cost.input ?? 0, output: model.cost.output ?? base?.cost.output ?? 0, cacheRead: model.cost.cacheRead ?? base?.cost.cacheRead ?? 0, cacheWrite: model.cost.cacheWrite ?? base?.cost.cacheWrite ?? 0, ...record(override.cost) },
          compat: { ...record(declaration.compat), ...record(raw?.compat), ...record(override.compat) } as Model<Api>['compat'],
          thinkingLevelMap: normalizeThinkingLevelMap(record(override.thinkingLevelMap ?? raw?.thinkingLevelMap))
        };
      });
      runtime.registerProvider(provider.name, { name: provider.displayName, baseUrl: provider.baseUrl, api: provider.api as Api,
        apiKey: declaration.apiKey, headers: declaration.headers, authHeader: declaration.authHeader, models: layeredModels });
      ownedRegistrations.get(runtime)!.set(provider.name, runtime.getRegisteredProviderConfig(provider.name));
    }
    providers.set(provider.name, provider);
    const models = runtime.getModels(provider.name).map(model => {
      const declaration = provider.models.find(item => item.id === model.id);
      const rawOverride = provider.modelOverrides?.[model.id];
      const override = rawOverride && typeof rawOverride === 'object' && !Array.isArray(rawOverride) ? rawOverride : {};
      const connection = resolveModelConnection(provider, model);
      const inputBudget = declaration?.inputTokenLimit;
      const physicalWindow = Object.hasOwn(override, 'contextWindow') ? model.contextWindow
        : declaration?.contextWindow ?? declaration?.catalog?.contextWindow ?? model.contextWindow;
      configureInputBudget(runtime, model, inputBudget ?? undefined, physicalWindow);
      const effective = { ...model, ...(declaration ? {
        reasoning: Object.hasOwn(override, 'reasoning') ? model.reasoning : declaration.reasoning,
        input: Object.hasOwn(override, 'input') ? model.input : declaration.input as ('text' | 'image')[],
        contextWindow: physicalWindow,
        maxTokens: Object.hasOwn(override, 'maxTokens') ? model.maxTokens : declaration.maxTokens ?? declaration.catalog?.maxTokens ?? model.maxTokens
      } : {}) };
      if (declaration?.catalog?.cost && !Object.hasOwn(override, 'cost')) {
        effective.cost = { ...declaration.catalog.cost, tiers: model.cost.tiers ?? declaration.catalog.cost.tiers };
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
      return { ...effective, compat, thinkingLevelMap: defaults.thinkingLevelMap };
    });
    if (models.length) {
      const otherModels = runtime.getAllModels(provider.name).filter(model => model.type === 'image' || model.type === 'classifier');
      // Native authHeader resolves the credential once and exposes the Bearer header
      // to transforms, including when only one model uses the Anthropic protocol.
      const bearerAuth = provider.models.some(model => automaticChatHeaders(resolveModelConnection(provider, model), 'probe').Authorization);
      runtime.registerProvider(provider.name, { ...runtime.getRegisteredProviderConfig(provider.name), api: provider.api as Api, ...(bearerAuth ? { authHeader: true } : {}), models: [...models, ...otherModels] });
      ownedRegistrations.get(runtime)!.set(provider.name, runtime.getRegisteredProviderConfig(provider.name));
    }
  }
  await runtime.refresh({ allowNetwork: false });
}

export async function refreshConfiguredChatAdapters(runtime: ModelRuntime, projectDir?: string): Promise<void> {
  const providers = installed.get(runtime);
  if (providers) {
    for (const name of providers.keys()) {
      if (runtime.getRegisteredProviderConfig(name) === ownedRegistrations.get(runtime)?.get(name)) runtime.unregisterProvider(name);
    }
    providers.clear();
    ownedRegistrations.get(runtime)?.clear();
  }
  await runtime.refresh({ allowNetwork: false });
  await installConfiguredChatAdapters(runtime, projectDir);
}

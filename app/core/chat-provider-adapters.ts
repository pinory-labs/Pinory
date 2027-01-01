import type { Api, Model, StreamOptions, ModelsRequestTransforms } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { getBuiltinModels, getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolveChatRequestHeaders, chatProtocolDefaults, hasAutomaticChatHeaders, automaticChatHeaders } from '../shared/chat-protocol-defaults.ts';
import { resolveModelConnection } from '../shared/model-connections.ts';
import { readEffectiveModelConfiguration, requiresModelDeclaration, normalizeThinkingLevelMap, strictToolOverride, type ModelConfigScope, type UiModelConfigProvider, type UiModelsConfig } from './model-config.ts';
import { resolveTemplateConfigValue, strictToolCompatKey } from './model-config-values.ts';
import { configureInputBudget } from './input-budget.ts';
import { accountModelRequest, type AccountModelGrant } from './platform/model-requests.ts';
import { modelRequestTransport, sameModelConnection } from './model-request-boundary.ts';
import { protectModelStream } from './model-response-secrets.ts';

const installed = new WeakMap<ModelRuntime, Map<string, UiModelConfigProvider>>();
const ownedRegistrations = new WeakMap<ModelRuntime, Map<string, ReturnType<ModelRuntime['getRegisteredProviderConfig']>>>();
const runtimeScopes = new WeakMap<ModelRuntime, { projectDir?: string; modelOwnerId?: string; declaredOnly: boolean }>();
const requestGrant = new AsyncLocalStorage<{ runtime: ModelRuntime; grant: AccountModelGrant }>();
const keys = new WeakMap<UiModelConfigProvider, string>();
const configuredHeaderNames = new WeakMap<UiModelConfigProvider, ReadonlySet<string>>();
const targetKey = (api: string, baseUrl: string) => JSON.stringify([api, baseUrl.replace(/\/+$/, '')]);
let nativeTargets: Map<string, ReadonlySet<string>> | undefined;

export function usesGlobalConnection(runtime: ModelRuntime, name: string) {
  return installed.get(runtime)?.get(name)?.credentialSource === "global";
}

/** Optional author-side budget enforcement for a locally issued model offer. */
export function withAccountModelGrant<T>(runtime: ModelRuntime, grant: AccountModelGrant, operation: () => T): T {
  return requestGrant.run({ runtime, grant }, operation);
}

function installRequestPolicy(runtime: ModelRuntime, providers: Map<string, UiModelConfigProvider>) {
  nativeTargets ??= new Map(getBuiltinProviders().map(provider => [provider,
    new Set(getBuiltinModels(provider).map(model => targetKey(model.api, model.baseUrl)))]));
  const resolve = runtime.getAuth.bind(runtime) as (model: Parameters<ModelRuntime['getAuth']>[0] | string,
    options?: Parameters<ModelRuntime['getAuth']>[1]) => ReturnType<ModelRuntime['getAuth']>;
  runtime.getAuth = (async (model, options) => {
    const name = typeof model === 'string' ? model : model.provider;
    const provider = providers.get(name);
    const native = nativeTargets?.get(name);
    if (!provider) {
      if (typeof model !== 'string' && native) {
        if (!native.has(targetKey(model.api, model.baseUrl))) return undefined;
        return resolve(model, { signal: options?.signal });
      }
      return resolve(model, options);
    }
    if (provider.connectionUnavailable) return undefined;
    const configuredKey = keys.get(provider);
    const target = typeof model === 'string' ? provider : model;
    const nativeTarget = native?.has(targetKey(target.api, target.baseUrl)) === true;
    if (configuredKey) {
      if (typeof model !== 'string' && !(provider.baseUrl ? sameModelConnection(model.baseUrl, provider.baseUrl) : nativeTarget))
        return undefined;
      const apiKey = resolveTemplateConfigValue(configuredKey);
      return apiKey ? resolve(model, { signal: options?.signal, apiKey }) : undefined;
    }
    if (!nativeTarget || !(await runtime.listCredentials({ signal: options?.signal })).some(item => item.providerId === name)) return undefined;
    const auth = await resolve(model, { signal: options?.signal });
    return auth?.source === 'OAuth' || auth?.source === 'stored credential' ? auth : undefined;
  }) as ModelRuntime['getAuth'];
  // Extension stream callbacks only handle the supplier's default API. This public
  // boundary also handles per-model API overrides and compaction.
  const prepare = <T extends (StreamOptions & ModelsRequestTransforms) | undefined>(model: Model<Api>, options: T):
    { model: Model<Api>; options: T; secrets?: Set<string> } => {
    const provider = providers.get(model.provider);
    const scope = runtimeScopes.get(runtime);
    if (scope?.declaredOnly && model.api !== "pi-virtual" && !provider?.models.some(item => item.id === model.id))
      throw new Error(`当前项目未配置此模型：${model.provider}/${model.id}`);
    if (provider?.connectionUnavailable) throw new Error(`模型连接已失效，请重新配置：${provider.name}`);
    if (provider && (provider.credentialSource === 'global' || keys.has(provider) || configuredHeaderNames.has(provider)) && provider.baseUrl) {
      const target = provider.models.find(item => item.id === model.id);
      const matches = target ? (target.api || provider.api) === model.api && sameModelConnection(target.baseUrl || provider.baseUrl, model.baseUrl)
        : !scope?.declaredOnly && nativeTargets?.get(model.provider)?.has(targetKey(model.api, model.baseUrl));
      if (!matches
        || !sameModelConnection(model.baseUrl, provider.baseUrl))
        throw new Error(`模型地址不属于此连接，请为目标地址单独配置连接：${provider.name}`);
    }
    if (!provider && !nativeTargets?.has(model.provider)) return { model, options };
    if (provider && runtime.getRegisteredProviderConfig(model.provider) !== ownedRegistrations.get(runtime)?.get(model.provider)) return { model, options };
    // The SDK reapplies global modelOverrides after registration. For a project request,
    // use the override from the same effective configuration that the editor displays.
    if (provider?.source === 'project' && provider.modelOverrides?.[model.id]) {
      const key = strictToolCompatKey(model.api);
      const value = strictToolOverride(provider.modelOverrides[model.id], key);
      if (value !== undefined && (model.compat as Record<string, unknown> | undefined)?.[key] !== value) {
        model = { ...model, compat: { ...model.compat, [key]: value } };
      }
    }
    const connection = resolveModelConnection(provider ?? model, model);
    const authorization = requestGrant.getStore();
    const grant = provider?.source === 'account' && authorization?.runtime === runtime ? authorization.grant : undefined;
    const baseUrl = (grant?.modelApiBase ?? connection.baseUrl).replace(/\/+$/, '');
    const account = provider?.source === 'account'
      ? accountModelRequest((keys.get(provider) ?? '').slice('pinory-service:'.length), { baseUrl, api: provider.api },
        scope?.projectDir, options?.fetch, grant, scope?.modelOwnerId)
      : undefined;
    const originalTransform = options?.transformHeaders;
    const secrets = new Set<string>();
    const credential = provider && keys.get(provider);
    if (credential && !account) {
      const resolved = resolveTemplateConfigValue(credential);
      if (resolved) secrets.add(resolved);
    }
    const fetcher = account?.fetch ?? modelRequestTransport(connection.baseUrl, options?.fetch);
    const authHeaderNames = new Set(['authorization', 'x-api-key', 'api-key', 'x-goog-api-key',
      ...(provider && configuredHeaderNames.get(provider) || [])]);
    const transport: typeof globalThis.fetch = (input, init) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      for (const name of authHeaderNames) {
        const value = headers.get(name);
        if (!value) continue;
        secrets.add(value);
        const credential = value.replace(/^(Bearer|Basic|Key)\s+/i, '');
        if (credential) secrets.add(credential);
      }
      return fetcher(input, init);
    };
    const { apiKey: _apiKey, env: _env, headers: _headers, ...requestOptions } = options ?? {};
    return { model: grant ? { ...model, baseUrl } : model, secrets, options: {
      ...requestOptions,
      fetch: transport,
      ...(account ? { maxTokens: options?.maxTokens ?? model.maxTokens } : {}),
      transformHeaders: async (headers: Record<string, string | null>) => {
        if (account) return account.transformHeaders(originalTransform ? await originalTransform(headers) : headers);
        const authorization = Object.entries(headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1];
        const apiKey = authorization?.replace(/^Bearer /i, '');
        const merged = provider && hasAutomaticChatHeaders(connection) ? resolveChatRequestHeaders(connection, apiKey, headers) : headers;
        return originalTransform ? originalTransform(merged) : merged;
      }
    } as T };
  };
  const simple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = (model, context, options) => {
    const request = prepare(model, options);
    return protectModelStream(simple(request.model, context, request.options), request.secrets);
  };
  const stream = runtime.stream.bind(runtime);
  runtime.stream = ((model, context, options) => {
    const request = prepare(model, options);
    return protectModelStream(stream(request.model, context, request.options), request.secrets);
  }) as ModelRuntime['stream'];
  const deferred = runtime.streamDeferred.bind(runtime);
  runtime.streamDeferred = (model, handle, options) => {
    const request = prepare(model, options);
    return protectModelStream(deferred(request.model, handle, request.options), request.secrets);
  };
  const cancel = runtime.cancelDeferred.bind(runtime);
  runtime.cancelDeferred = (model, handle, options) => {
    const request = prepare(model, options);
    return cancel(request.model, handle, request.options);
  };
}

export async function installConfiguredChatAdapters(runtime: ModelRuntime, projectDir?: string, scope?: ModelConfigScope, modelOwnerId?: string)
  : Promise<UiModelsConfig & { defaultChatModelCandidates: NonNullable<UiModelsConfig["defaultChatModel"]>[] }> {
  let providers = installed.get(runtime);
  if (!providers) {
    providers = new Map();
    installed.set(runtime, providers);
    ownedRegistrations.set(runtime, new Map());
    installRequestPolicy(runtime, providers);
  }
  const runtimeConfig = readEffectiveModelConfiguration(projectDir, scope, modelOwnerId);
  runtimeScopes.set(runtime, { projectDir, modelOwnerId, declaredOnly: requiresModelDeclaration(runtimeConfig.ui) });
  const declarations = runtimeConfig.config.providers;
  for (const provider of runtimeConfig.ui.providers) {
    const source = runtimeConfig.scope[provider.name];
    const registered = runtime.getRegisteredProviderConfig(provider.name);
    const systemBase = runtimeConfig.systemProviders.has(provider.name);
    const definition = declarations[provider.name]!;
    const needsLayeredRegistration = systemBase || source === 'project' || source === 'system' || source === 'account';
    if (!needsLayeredRegistration && (runtime.getRegisteredNativeProvider(provider.name)
      || registered && registered !== ownedRegistrations.get(runtime)?.get(provider.name))) {
      providers.delete(provider.name);
      continue;
    }
    if (definition.apiKey) keys.set(provider, definition.apiKey);
    const headerNames = new Set(Object.keys(definition.headers ?? {}));
    for (const model of definition.models ?? []) for (const name of Object.keys(model.headers ?? {})) headerNames.add(name);
    for (const override of Object.values(definition.modelOverrides ?? {})) {
      if (override && typeof override === 'object' && 'headers' in override && override.headers && typeof override.headers === 'object') {
        for (const name of Object.keys(override.headers)) headerNames.add(name);
      }
    }
    if (headerNames.size) configuredHeaderNames.set(provider, headerNames);
    if (needsLayeredRegistration || definition.apiKey || definition.headers) {
      const declaration = declarations[provider.name]!;
      const inheritedModels = runtime.getModels(provider.name);
      const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
      const layeredModels = (provider.connectionUnavailable ? [] : provider.models).map(model => {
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
        apiKey: declaration.apiKey, headers: declaration.headers, authHeader: declaration.authHeader,
        models: layeredModels.length || provider.connectionUnavailable ? layeredModels : undefined });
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
  return { ...runtimeConfig.ui, defaultChatModelCandidates: runtimeConfig.defaultChatModelCandidates };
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

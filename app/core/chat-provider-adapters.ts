import type { Api, Model } from '@earendil-works/pi-ai';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { automaticChatHeaders, chatProtocolDefaults } from '../shared/chat-protocol-defaults.ts';
import { readModelsConfig } from './model-config.ts';

// Compose settings defaults in memory so old configuration files stay untouched.
export async function installConfiguredChatAdapters(runtime: ModelRuntime): Promise<void> {
  for (const provider of readModelsConfig().providers) {
    if (runtime.getRegisteredProviderConfig(provider.name) || runtime.getRegisteredNativeProvider(provider.name)) continue;
    const upstream = runtime.getProvider(provider.name);
    if (!upstream) continue;
    const models = runtime.getModels(provider.name).map(model => {
      const declaration = provider.models.find(item => item.id === model.id);
      const connection = { profile: provider.profile, baseUrl: model.baseUrl, api: model.api };
      const defaults = chatProtocolDefaults(connection, { ...model, thinkingCompat: declaration?.thinkingCompat, thinkingLevelMap: declaration?.thinkingLevelMap });
      return {
        ...model,
        compat: { ...defaults.compat, ...model.compat } as Model<Api>['compat'],
        thinkingLevelMap: { ...defaults.thinkingLevelMap, ...model.thinkingLevelMap }
      };
    });
    if (!models.length) continue;
    runtime.registerProvider(provider.name, {
      api: provider.api as Api,
      models,
      streamSimple: (model, context, options) => upstream.streamSimple(model, context, {
        ...options,
        headers: {
          ...automaticChatHeaders({ profile: provider.profile, baseUrl: model.baseUrl, api: model.api }, options?.apiKey),
          ...options?.headers
        }
      })
    });
  }
  await runtime.refresh({ allowNetwork: false });
}

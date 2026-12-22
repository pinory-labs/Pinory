import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ProjectAgent } from "../shared/agents.ts";
import { installConfiguredChatAdapters } from "./chat-provider-adapters.ts";
import { requiresModelDeclaration } from "./model-config.ts";
import { registerConfiguredVirtualModels } from "./model-routing.ts";

type ConfiguredChatModels = Awaited<ReturnType<typeof configureProjectChatModels>>;

/** Source defaults for a new conversation. An interactive session can still
 * restore its own model and thinking level from its conversation history. */
export function agentChatDefaults(preference: ProjectAgent["model"] | undefined, configured?: ConfiguredChatModels) {
  const explicit = preference?.mode === "select" ? preference : undefined;
  const model = explicit
    ? configured?.models.find(item => item.provider === explicit.provider && item.id === explicit.modelId)
    : configured?.defaultModel;
  const modelId = explicit ? { provider: explicit.provider, id: explicit.modelId } : model;
  return {
    model,
    settings: {
      cacheWarming: "off" as const,
      ...(modelId ? { defaultProvider: modelId.provider, defaultModel: modelId.id } : {}),
      ...(explicit?.thinking ? { defaultThinkingLevel: explicit.thinking as ModelThinkingLevel } : {}),
    },
  };
}

export async function configureProjectChatModels(runtime: ModelRuntime, project: string, modelOwnerId?: string) {
  const config = await installConfiguredChatAdapters(runtime, project, undefined, modelOwnerId);
  registerConfiguredVirtualModels(runtime, project, config.scope);
  const configured = new Map(config.providers.map(provider => [provider.name, provider]));
  const declaredOnly = requiresModelDeclaration(config);
  const models = runtime.getAvailableSnapshot().filter(model => {
    if (model.api === "pi-virtual") return true;
    const provider = configured.get(model.provider);
    if (provider?.connectionUnavailable) return false;
    if (!declaredOnly && provider?.credentialSource !== "global") return true;
    return provider?.models.some(item => item.id === model.id);
  });
  if (config.defaultChatModel && configured.get(config.defaultChatModel.provider)?.connectionUnavailable)
    return { config, models, defaultModel: undefined };
  const modelKey = (provider: string, id: string) => `${provider}\0${id}`;
  const available = new Map(models.map(model => [modelKey(model.provider, model.id), model]));
  for (const { provider, modelId } of config.defaultChatModelCandidates) {
    const model = available.get(modelKey(provider, modelId));
    if (model) return { config, models, defaultModel: model };
    if (config.defaultChatModel?.provider === provider && config.defaultChatModel.modelId === modelId &&
      configured.get(provider)?.models.some(item => item.id === modelId)) return { config, models, defaultModel: undefined };
  }
  // The Pi runtime can also supply models without a Pinory configuration entry.
  return { config, models, defaultModel: models[0] };
}

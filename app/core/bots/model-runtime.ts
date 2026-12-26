import { loadPiAi, loadPiCodingAgent } from "../runtime-loader.ts";
import type { ProjectAgent } from "../../shared/agents.ts";
import { agentDir } from "../paths.ts";
import { modelRuntimeOptions } from "../model-config.ts";
import { digest, type BotDefinition, type BotExecutionInput, type BotModelRef, type BotVersion } from "./repository.ts";
import { resolveBotLoadout, type BotExecutionAssets } from "./capabilities.ts";
import { assertProjectRunnable } from "../project-execution-gate.ts";
import type { TaskFile } from "./task-files.ts";
import { projectCommandAuthorization } from "../security/noninteractive-command.ts";
import { botMountableDataAccess, readBotDataAccess } from "./data-access.ts";
import type { BotCredentialAccess } from "../credential-actions.ts";
import { BotRunFailure, BotSourceModelError } from "./failure.ts";
import { BotModelUsageRecorder, type BotRunBudget } from "./model-usage.ts";
import type { BotTaskPort } from "../../../resources/extension-runtime/bot-task-contract.ts";
import type { AccountModelGrant } from "../platform/model-requests.ts";

export async function resolveBotProjectModelRuntime(project: string, modelOwnerId?: string) {
  const [{ ModelRuntime }, { configureProjectChatModels }] = await Promise.all([
    loadPiCodingAgent(), import("../project-chat-models.ts"),
  ]);
  const runtime = await ModelRuntime.create(modelRuntimeOptions(project));
  return { runtime, ...await configureProjectChatModels(runtime, project, modelOwnerId) };
}
type ProjectModelRuntime = Awaited<ReturnType<typeof resolveBotProjectModelRuntime>>;
type SelectedModel = ProjectModelRuntime["models"][number];
const connectionHash = (model: SelectedModel) => digest([model.provider, model.id, model.api, model.baseUrl]);

export type BotAgentProfile = Pick<BotVersion, "name" | "description" | "instructions" | "model" | "promptLayers" | "contextBudget">;

/**
 * Resolve the Agent-owned part of a Bot execution from the live Agent settings.
 * Keeping this separate from publication and Bot-specific data lets private
 * and hosted calls use the same Agent profile without copying a second Agent.
 */
export async function resolveBotAgentProfile(project: string, agent: ProjectAgent,
  bot: Pick<BotDefinition, "duty" | "context_budget" | "name_override">,
  prepared?: Promise<ProjectModelRuntime>): Promise<BotAgentProfile> {
  const [configured, { SettingsManager }, { clampThinkingLevel }, { agentChatDefaults }, { resolveAgentPromptLayers }] = await Promise.all([
    prepared ?? resolveBotProjectModelRuntime(project), loadPiCodingAgent(), loadPiAi(),
    import("../project-chat-models.ts"), import("../resource-policy.ts"),
  ]);
  const { config } = configured;
  const { model, settings: defaults } = agentChatDefaults(agent.model, configured);
  if (!model) throw new BotSourceModelError(agent.model.mode);
  const settings = SettingsManager.create(project, agentDir, { projectTrusted: true });
  settings.applyOverrides(defaults);
  const thinking = clampThinkingLevel(model, settings.getModelThinkingLevel(model.provider, model.id)
    ?? settings.getDefaultThinkingLevel() ?? "medium"); // Pi's default for a new Agent session.
  const provider = config.providers.find(item => item.name === model.provider);
  const declaration = provider?.models.find(item => item.id === model.id);
  const override = provider?.modelOverrides?.[model.id];
  const contextWindow = override && typeof override === "object" && !Array.isArray(override) && typeof override.contextWindow === "number"
    ? override.contextWindow : declaration?.contextWindow ?? declaration?.catalog?.contextWindow;
  const ref: BotModelRef = {
    provider: model.provider, id: model.id, connectionHash: connectionHash(model),
    ...(model.input.includes("image") ? { imageInput: true } : {}),
    ...(thinking !== "off" ? { thinking } : {}),
    ...(model.inputLimits ? { inputLimits: model.inputLimits } : {}),
    ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
    ...(declaration?.inputTokenLimit ? { inputTokenLimit: declaration.inputTokenLimit } : {}),
    maxTokens: model.maxTokens,
  };
  return { name: bot.name_override ?? agent.name, description: bot.duty ?? agent.description, instructions: agent.instructions, model: ref,
    promptLayers: resolveAgentPromptLayers(project, agentDir),
    ...(bot.context_budget !== null ? { contextBudget: bot.context_budget } : {}) };
}

/** Resolve the current Agent profile and selected resources for a new Bot run. */
export async function prepareBotVersion(project: string, agent: ProjectAgent,
  bot: Pick<BotDefinition, "duty" | "context_budget" | "name_override"> & Partial<Pick<BotDefinition, "data_access">>): Promise<BotVersion> {
  // The host keeps the active grants. This initial view is used to resolve the loadout.
  const dataAccess = botMountableDataAccess(readBotDataAccess(bot.data_access));
  const [profile, { capabilities, skills }] = await Promise.all([
    resolveBotAgentProfile(project, agent, bot),
    resolveBotLoadout(project, agent, dataAccess),
  ]);
  return { executionVersion: 3, ...profile,
    ...(dataAccess.directories.length || dataAccess.extensionData.length ? { dataAccess } : {}),
    ...(capabilities.length ? { capabilities } : {}),
    ...(skills.length ? { skills } : {}),
  };
}

type BotModelExecutionOptions = {
  signal: AbortSignal;
  maxOutputTokens: number;
  assertSource: () => void;
  references?: readonly TaskFile[];
  assets?: BotExecutionAssets;
  retainedFilesRoot?: string;
  prepared?: ProjectModelRuntime;
  credentials?: BotCredentialAccess;
  tasks?: BotTaskPort;
  usageBudget?: BotRunBudget;
  authorizeModel?: (signal: AbortSignal) => Promise<AccountModelGrant>;
};

/** All Bot callers use the Agent's model connection on the source host. */
export async function runBotModel(project: string, version: BotVersion, input: BotExecutionInput, {
  signal, maxOutputTokens, assertSource, references = [], assets, retainedFilesRoot, prepared, credentials, tasks, usageBudget, authorizeModel,
}: BotModelExecutionOptions) {
  signal.throwIfAborted();
  assertProjectRunnable(project);
  const { runtime, models } = prepared ?? await resolveBotProjectModelRuntime(project);
  const model = models.find(item => item.provider === version.model.provider && item.id === version.model.id);
  if (!model || connectionHash(model) !== version.model.connectionHash)
    throw new BotRunFailure("model", "source_model_unavailable");
  signal.throwIfAborted();
  const knownWindow = version.model.contextWindow;
  const maxTokens = Math.min(model.maxTokens, maxOutputTokens,
    knownWindow ? Math.max(1, Math.floor(knownWindow / 2)) : Infinity);
  const inputBudget = Math.min(version.model.inputTokenLimit ?? Infinity, knownWindow ? Math.max(1, knownWindow - maxTokens) : Infinity);
  const authorizeCommand = projectCommandAuthorization(project);
  const usage = usageBudget ? new BotModelUsageRecorder(usageBudget) : undefined;
  const [{ executeBotAgent }, { withAccountModelGrant }, { IsolatedBotWorkspace }] = await Promise.all([
    import("./agent-execution.ts"), import("../chat-provider-adapters.ts"), import("./workspace.ts"),
  ]);
  signal.throwIfAborted();
  const result = await executeBotAgent(version, input, signal, { model, inputBudget, assertSource,
    authorizeCommand, credentialActions: credentials?.tools,
    workspace: inference => version.executionVersion
      ? IsolatedBotWorkspace.open({ sourceProject: project, assets, attachments: input.attachments ?? [], references, work: input.work, runtimeData: input.runtimeData,
        retainedFilesRoot, signal, assertSource,
        authorizeCommand, inference, tasks, credentialWorkflow: credentials?.browserWorkflow })
      : Promise.resolve(undefined),
    complete: async (context, child, options) => {
      assertProjectRunnable(project);
      const complete = () => runtime.completeSimple(model, context, {
        signal: child, maxTokens: Math.min(maxTokens, options?.maxTokens ?? maxTokens),
        sessionId: options?.sessionId ?? input.cacheSessionId,
        reasoning: version.model.thinking === "off" ? undefined : version.model.thinking });
      const answer = await (authorizeModel
        ? withAccountModelGrant(runtime, await authorizeModel(child), complete)
        : complete());
      if (answer.stopReason === "error") {
        const code = /\b(INSUFFICIENT_BALANCE|BOT_AUTHOR_BUDGET)\b/.exec(answer.errorMessage ?? "")?.[1];
        throw new BotRunFailure(code ? "author_budget" : "model", code ?? "provider_error");
      }
      usage?.add(answer.usage);
      return answer;
    },
  });
  return { ...result, usage: usage?.read() };
}

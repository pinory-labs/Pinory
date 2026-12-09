import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { InMemoryCredentialStore, type AssistantMessage, type Context, type Model } from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { ModelRuntime, SessionManager, SettingsManager,
  type AgentSession, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { agentIdentityPrompt } from "../agent-identity-prompt.ts";
import { prepareAgentSession } from "../agent-session.ts";
import { agentSessionFactories, agentSessionPrompt, agentWorkspacePrompt,
  type AgentResourceOptions } from "../agent-session-resources.ts";
import { botAttachmentContent, botAttachmentPlan } from "./attachments.ts";
import { BotPromptContext, botUserContent } from "./prompt-context.ts";
import { BotRunFailure } from "./failure.ts";
import type { BotPromptCheckpoint } from "./context-store.ts";
import type { BotExecutionInput, BotVersion } from "./repository.ts";
import type { TaskFile } from "./task-files.ts";
import type { BotWorkspace } from "./workspace.ts";
import { botOutputRoot, botWorkRoot, type BotWorkDelta } from "./workspace-contract.ts";
import type { BotInference, BotInferenceRequest } from "../../../resources/extension-runtime/bot-ai-contract.ts";
import type { CommandAuthorization } from "../security/noninteractive-command.ts";
import { botExtensionDataTarget } from "./data-access.ts";

export type BotOutput = { text: string; files: TaskFile[]; checkpoint?: BotPromptCheckpoint; work?: BotWorkDelta; runtimeData?: BotWorkDelta };
export type BotAgentExecution = {
  model: Model<any>;
  complete: (context: Context, signal: AbortSignal, options?: { maxTokens?: number; sessionId?: string }) => Promise<AssistantMessage>;
  workspace: (inference: BotInference) => Promise<BotWorkspace | undefined>;
  assertSource: () => void;
  inputBudget: number;
  authorizeCommand?: CommandAuthorization;
  credentialActions?: ExtensionFactory;
};
const cwd = "/workspace";
const maximumModelRequests = 16;
const generatedBudget = 8 * 1024 * 1024;

function previousOutputs(input: BotExecutionInput, workspace: BotWorkspace): ExtensionFactory {
  let remaining = generatedBudget;
  const copied = new Map<string, string>();
  return (pi) => {
    if (!input.generatedFiles) return;
    pi.registerTool({ name: "list_bot_files", label: "会话文件", description: "列出此会话以前生成且未过期的文件。",
      parameters: Type.Object({}, { additionalProperties: false }), async execute() {
        return { content: [{ type: "text", text: JSON.stringify(input.generatedFiles!.list()) }], details: undefined };
      } });
    pi.registerTool({ name: "open_bot_file", label: "打开会话产物",
      description: `用文件 ID 打开此会话以前生成的文件，返回本轮可编辑的工作副本路径（每轮最多 ${generatedBudget / 1024 ** 2} MiB）。把改好的文件放在 ${botOutputRoot} 里重新交付。`,
      parameters: Type.Object({ id: Type.String({ maxLength: 48 }) }, { additionalProperties: false }), async execute(_call, { id }) {
        let path = copied.get(id);
        if (!path) {
          const file = input.generatedFiles!.read(id, remaining);
          if (!file || (remaining -= file.content.byteLength) < 0) throw new Error("此文件不在当前会话、已过期或超出读取上限");
          path = await workspace.stageGenerated(file);
          copied.set(id, path);
        }
        return { content: [{ type: "text", text: path }], details: undefined };
      }, executionMode: "sequential" });
  };
}

/** Bot is a native AgentSession with a different data source, workspace and model transport. */
export async function executeBotAgent(version: BotVersion, input: BotExecutionInput, signal: AbortSignal,
  execution: BotAgentExecution): Promise<BotOutput> {
  const model = execution.model;
  const attachmentPlan = botAttachmentPlan(input.attachments ?? [], model.input.includes("image"));
  const blocks = await botAttachmentContent(attachmentPlan, model, signal, input.text)
    .catch(cause => { throw new BotRunFailure("attachment", "image_limit_or_format", cause); });
  if (attachmentPlan.toolOnly.length) blocks.push({ type: "text",
    text: `本轮附件（位于 /workspace/input/attachments）：${JSON.stringify(attachmentPlan.toolOnly.map(file => file.name))}` });
  const prompt = new BotPromptContext(input.history, blocks, model, Math.min(version.contextBudget ?? 64_000, execution.inputBudget),
    { api: model.api, model: model.id, provider: model.provider });
  let workspace: BotWorkspace | undefined, session: AgentSession | undefined;
  let shutdown = false;
  const shutdownSession = async () => {
    if (shutdown || !session || signal.aborted) return;
    shutdown = true;
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  };
  let extensionFailure: unknown, modelFailure: unknown;
  const abort = () => session?.agent.abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    const inferenceSessionId = `bot-inference:${input.cacheSessionId ?? input.conversationId ?? randomUUID()}`;
    let inferenceCalls = 0;
    const inference: BotInference = async (request: BotInferenceRequest, child = signal) => {
      signal.throwIfAborted();
      child.throwIfAborted();
      if (++inferenceCalls > 8) throw new BotRunFailure("runtime_limit", "inference_request_limit");
      const context: Context = {
        ...(request.systemPrompt ? { systemPrompt: request.systemPrompt } : {}),
        messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }],
      };
      const answer = await execution.complete(context, child, {
        maxTokens: request.maxTokens,
        // Keep extension-generated requests out of the conversational cache
        // namespace so they cannot replace the Bot's transcript prefix.
        sessionId: inferenceSessionId,
      });
      if (answer.stopReason !== "stop") throw new BotRunFailure("model", answer.errorMessage ?? answer.stopReason);
      return { text: answer.content.filter(part => part.type === "text").map(part => part.text).join(""),
        model: { provider: model.provider, id: model.id }, usage: answer.usage };
    };
    workspace = await execution.workspace(inference);
    signal.throwIfAborted();
    if (attachmentPlan.toolOnly.length && !workspace) throw new BotRunFailure("attachment", "unsupported_file");
    const cwdForSession = process.platform === "win32" ? "C:/workspace" : cwd;
    // No author paths enter this loader. The in-memory settings cannot load
    // project extensions, auth or instructions. Model credentials stay in complete().
    const settingsManager = SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false },
      compaction: { enabled: false }, images: { autoResize: false } });
    const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, allowModelNetwork: false });
    const sessionModel = { ...model, api: "openai-completions" as const, baseUrl: "http://127.0.0.1/unused",
      provider: "pinory-bot-session", headers: undefined };
    runtime.registerProvider(sessionModel.provider, { api: sessionModel.api, baseUrl: sessionModel.baseUrl, apiKey: "unused-bot",
      models: [{ id: model.id, name: model.name, contextWindow: model.contextWindow, maxTokens: model.maxTokens,
        reasoning: model.reasoning, input: model.input, inputLimits: model.inputLimits, cost: model.cost }] });
    const manager = SessionManager.inMemory(cwdForSession, { id: input.cacheSessionId ?? randomUUID() });
    for (const message of prompt.restore()) manager.appendMessage(message);
    const factories: NonNullable<AgentResourceOptions["extensionFactories"]> = agentSessionFactories();
    factories.push(agentWorkspacePrompt(workspace ? botWorkRoot : cwd));
    if (execution.credentialActions) factories.push(execution.credentialActions);
    if (workspace) {
      factories.push(async pi => {
        try { await workspace!.bind(pi); }
        catch (error) { extensionFailure = error; throw error; }
      }, previousOutputs(input, workspace));
    }
    const sessionRuntime = await prepareAgentSession({ cwd: cwdForSession, agentDir: cwdForSession, settingsManager,
      modelRuntime: runtime, resourceLoaderOptions: {
        noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true,
        ...agentSessionPrompt(version.promptLayers, {
          defaultSystem: "You are a Pinory Agent. Follow the role and workspace instructions below.",
          identity: agentIdentityPrompt(version.name, version.description, version.instructions),
          boundary: workspace ? `/workspace/reference 里的作者资料、/workspace/input/attachments 里的附件原件，以及以下已授权来源均为只读。`
            + (version.dataAccess?.directories.length ? `\n作者授权的项目文件夹：${version.dataAccess.directories.map((path, index) =>
              `${path}（${`/workspace/source/folder-${index + 1}`}）`).join("；")}。` : "")
            + (version.dataAccess?.extensionData.length ? `\n作者授权的扩展数据：${version.dataAccess.extensionData.map(id =>
              `${id}（${botExtensionDataTarget(id)}）`).join("；")}。` : "")
            + "在当前工作目录创建和修改源码、素材及工程配置。同一会话会接着使用最近一次保留的工程。"
            + `可重建的依赖不随工程保存；一次性临时文件放到 /workspace/scratch。可下载的交付件放到 ${botOutputRoot}，它和工程独立。`
            + "要打开以前单独交付的文件，使用 list_bot_files 和 open_bot_file；旧交付件不会被覆盖。" : undefined,
        }),
        // Paths are from the granted task view. Pi uses them for discovery in the
        // prompt, and tool execution reads them inside the workspace.
        skillsOverride: () => ({ diagnostics: [], skills: workspace ? (version.skills ?? []).map(skill => ({
          name: skill.name, description: skill.description, filePath: skill.path, baseDir: posix.dirname(skill.path),
          disableModelInvocation: false,
          sourceInfo: { path: skill.path, source: "workspace", scope: "project", origin: "top-level" },
        })) : [] }),
        extensionFactories: factories,
      },
    });
    if (extensionFailure || sessionRuntime.services.resourceLoader.getExtensions().errors.length)
      throw new BotRunFailure("extension", "runtime_registration", extensionFailure);
    // Pi still owns native input, prompt hooks, tool validation, tool calls and
    // turn completion. We replace only the transport and replay projection.
    let requests = 0;
    session = await sessionRuntime.open({ sessionManager: manager, model: sessionModel,
      thinkingLevel: version.model.thinking ?? "off", noTools: "builtin" }, nativeSession => {
      signal.throwIfAborted();
      nativeSession.extensionRunner.onError(error => { extensionFailure ??= error; });
      nativeSession.agent.streamFunction = async (_model, native, options) => {
        try {
          signal.throwIfAborted();
          execution.assertSource();
          if (extensionFailure) throw new BotRunFailure("extension", "native_callback", extensionFailure);
          if (++requests > maximumModelRequests) throw new BotRunFailure("runtime_limit", "model_request_limit");
          const context = prompt.request(native.messages);
          if (!context) throw new BotRunFailure("context", "input_budget");
          const child = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
          const answer = await execution.complete(context, child);
          const stream = createAssistantMessageEventStream();
          stream.end(answer);
          return stream;
        } catch (error) { modelFailure = error; throw error; }
      };
    });
    const { text: user, images } = botUserContent(input.text, blocks);
    signal.throwIfAborted();
    await session.prompt(user, { images, expandPromptTemplates: false });
    signal.throwIfAborted();
    if (modelFailure) throw modelFailure;
    if (extensionFailure) throw new BotRunFailure("extension", "native_callback", extensionFailure);
    const answer = [...session.messages].reverse().find((message): message is AssistantMessage => message.role === "assistant");
    if (!requests || !answer || answer.stopReason !== "stop") throw new BotRunFailure("model", answer?.stopReason ?? "empty_output");
    // Let extensions finish their writes and close managed processes before checkpointing.
    await shutdownSession();
    await workspace?.finish?.().catch(cause => { throw new BotRunFailure("extension", "runtime_shutdown", cause); });
    if (extensionFailure) throw new BotRunFailure("extension", "native_callback", extensionFailure);
    const text = answer.content.filter(part => part.type === "text").map(part => part.text).join("");
    const files = await workspace?.outputs().catch(cause => { throw new BotRunFailure("delivery", "output_limit_or_format", cause); }) ?? [];
    if (!text.trim() && !files.length) throw new BotRunFailure("delivery", "empty_output");
    const checkpoint = (tree: "work" | "runtime") => workspace?.checkpoint?.(tree).catch(cause => {
      throw new BotRunFailure("delivery", "workspace_checkpoint", cause);
    });
    const work = input.work ? await checkpoint("work") : undefined;
    const runtimeData = input.runtimeData ? await checkpoint("runtime") : undefined;
    signal.throwIfAborted();
    execution.assertSource();
    return { text, files, ...(work ? { work } : {}), ...(runtimeData ? { runtimeData } : {}),
      ...(input.conversationId ? { checkpoint: prompt.checkpoint() } : {}) };
  } catch (error) {
    if (modelFailure) throw modelFailure;
    if (!workspace && !(error instanceof BotRunFailure)) throw new BotRunFailure("extension", "isolated_environment", error);
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    try { await shutdownSession(); }
    finally { session?.dispose(); await workspace?.close(); }
  }
}

import { withLifecycleDeadline } from "./extension-lifecycle-timeout.ts";
import { forgetOutbound } from "./outbound-snapshot.ts";
import { activeModelScope, modelRuntimeOptions } from "./model-config.ts";
import { recordedSystemPrompt } from "./recorded-system-prompt.ts";
import { sessionCacheCoverage, coverageStatus } from "../shared/cache-usage.ts";
﻿import { basename, dirname, extname, join } from "node:path";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createBashToolDefinition,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  stripFrontmatter,
  type AgentSession,
  type BashOperations
} from "@earendil-works/pi-coding-agent";
import { type ModelThinkingLevel } from "@earendil-works/pi-ai";
import {
  agentDir,
  projectSessionDir
} from "./paths.ts";
import { projectSessionTreeForTransport } from "./history-images.ts";
import { extensionPluginName, readPluginEnableState } from "./plugin-manifest.ts";
import "./extension-host-api.ts";
import { createPinoryResourceOptions } from "./resource-policy.ts";
import { prepareAgentSession } from "./agent-session.ts";
import { projectCodemodeEvent } from "./governed-codemode.ts";
import { applyPinoryEnvironment } from "./runtime-env.ts";
import { createManagedSearchTools } from "./search-runtime.ts";
import { cacheSessionPath } from "./session-reader.ts";
import { resolveSessionEntryPath } from "./session-path.ts";
import { hasActiveMediaTaskForSession } from "./media-task-registry.ts";
import { notifySessionRuntimeEvent, clearSessionReplayEvents } from "./session-events.ts";
import { agentWorkLimits } from "./agent-work-limits.ts";
import { cancelUserWaits } from "./user-wait.ts";
import { installModelStreamGuard } from "./model-stream-guard.ts";
import { installInputBudgetPolicy, getInputBudget } from "./input-budget.ts";
import { compactionErrorMessage } from "../shared/compaction-errors.ts";
import { installLargeToolResultPruning, type HistoricalToolResultPruneStats } from "./context-pruning.ts";
import { archiveHistoricalToolText } from "./context-pruning-artifacts.ts";
import { refreshConfiguredChatAdapters, usesGlobalConnection } from "./chat-provider-adapters.ts";
import { agentChatDefaults, configureProjectChatModels } from "./project-chat-models.ts";
import type { ModelConfigChange } from './model-config-changes.ts';
import { isCapabilityToolEnabledInProject, readProjectRuntimeSettings } from './project-settings.ts';
import type { UiModelCapabilityKind } from './model-config.ts';
import { createPinoryBashOperations } from "./security/pi-bash.ts";
import { createProjectFilesystemTools } from "./security/project-files.ts";
import { ExecutionPathContext } from "./security/execution-path-context.ts";
import { skillInstructionRevision } from "./skill-runtime.ts";
import { pathKey } from "./path-utils.ts";
import { extensionDataSegments, isValidExtensionIdentity } from "../../resources/extension-runtime/extension-data.ts";
import { DEFAULT_COMPACTION_SETTINGS } from "@earendil-works/pi-coding-agent";
import { getCompactionRuntimeState } from "./pi-extensions/compaction/index.ts";
import { installAgentToolTaskGate } from "./project-execution-gate.ts";
import type { JsonValue, RpcCommand } from "./types.ts";
import type { AgentSessionLike } from "./pi-types.ts";
import { currentProjectAgent, withProjectAgent, type ProjectAgentContext } from "./agent-context.ts";
import { inProjectAgent, readProjectAgent } from "./project-agents.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { pathInside } from "./security/resources.ts";
import { PiRuntimeOwner } from './pi-runtime-owner.ts';
import { installPreparedPromptImagePolicy, prepareProjectPromptImages, sendWithPreparedPromptImages } from "./prompt-image-input.ts";

type CommandBody = RpcCommand extends infer Command ? Command extends RpcCommand ? Omit<Command, "id"> : never : never;
type PromptCommand = Extract<CommandBody, { type: "prompt" }>;
type PendingClientMessage = {
  clientTurnId: string;
  clientMessageId: string;
  normalizedText: string;
  skillNames: string[];
};
const maxPendingClientMessages = 20;
type StartRpcSessionOptions = {
  agentId?: string;
  newSessionId?: string;
  temporary?: boolean;
};

export interface AgentEvent {
  type: string;
  [key: string]: unknown;
}
export type PiRpcEvent = AgentEvent;
type EventListener = (event: AgentEvent) => void;
type ThinkingLevel = ModelThinkingLevel;
const allCodingToolNames = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const allCodingToolNameSet = new Set<string>(allCodingToolNames);
// AgentSessionWrapper
// Wraps AgentSession with the same interface the rest of the app expects
// ============================================================================

export class AgentSessionWrapper {
  private listeners: EventListener[] = [];
  private unsubscribe: (() => void) | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private onDestroyCallback: (() => void) | null = null;
  private destroyPromise: Promise<void> | null = null;
  private pendingClientMessages: PendingClientMessage[] = [];
  private reloadPending = false;
  private modelConfigRefreshPending = false;
  private modelConfigRefreshPromise: Promise<void> | null = null;
  private compressOldToolResults = false;
  private contextPruningStats: HistoricalToolResultPruneStats | null = null;
  private _alive = true;
  readonly inner: AgentSessionLike;
  readonly owner: ProjectAgentContext;
  private readonly promptControllers = new Set<AbortController>();
  private readonly bashOperations?: BashOperations;
  private readonly piRuntimeOwner?: PiRuntimeOwner;

  constructor(inner: AgentSessionLike, bashOperations?: BashOperations, piRuntimeOwner?: PiRuntimeOwner) {
    this.inner = inner;
    this.owner = currentProjectAgent() ?? { projectId: "", projectDir: inner.sessionManager?.getCwd?.() ?? process.cwd(), agentId: "default" };
    this.bashOperations = bashOperations;
    this.piRuntimeOwner = piRuntimeOwner;
    if (inner.agent) {
      installAgentToolTaskGate(inner.agent, inner.sessionManager.getCwd());
      installLargeToolResultPruning(inner.agent, () => this.compressOldToolResults, {
        artifactIsAvailable: async artifactPath => {
          try {
            const cwd = inner.sessionManager?.getCwd?.();
            return typeof cwd === "string" && (await stat(resolve(cwd, artifactPath))).isFile();
          } catch {
            return false;
          }
        },
        archiveResult: async text => {
          const cwd = inner.sessionManager?.getCwd?.();
          return typeof cwd === "string" ? archiveHistoricalToolText(cwd, text) : undefined;
        },
        onPruned: stats => this.reportContextPruning(stats)
      });
    }
  }

  get sessionId(): string {
    return this.inner.sessionId;
  }

  get sessionFile(): string {
    return this.inner.sessionFile ?? "";
  }

  private historySelection?: { revision: string; leafId: string | null };

  /** A manually selected branch remains selected until the transcript changes. */
  getSelectedHistoryLeaf(file: string): string | null | undefined {
    if (!this.historySelection || !this.isAlive() || pathKey(file) !== pathKey(this.sessionFile)) return;
    return this.historySelection.revision === sessionFileRevision(file) ? this.historySelection.leafId : undefined;
  }

  isAlive(): boolean {
    return this._alive;
  }

  shouldReloadBeforeCommand(): boolean {
    return this.reloadPending && !this.inner.isStreaming && !this.inner.isCompacting;
  }

  invalidateForReload(): Promise<void> {
    this.reloadPending = true;
    return this.shouldReloadBeforeCommand() ? this.destroy() : Promise.resolve();
  }

  async applyModelConfigChange(change: ModelConfigChange): Promise<void> {
    if (this.inner.model && change.runtimeProviders.includes(this.inner.model.provider)) {
      await this.invalidateForReload();
    } else if (change.runtimeProviders.length || change.metadataProviders.length) {
      // Other suppliers and display metadata can refresh without destroying this session.
      this.modelConfigRefreshPending = true;
    }
  }
  markAccountModelsChanged(): void { this.modelConfigRefreshPending = true; }

  private async refreshModelConfigBeforeCommand(): Promise<void> {
    if (this.modelConfigRefreshPromise) { await this.modelConfigRefreshPromise; return; }
    if (!this.modelConfigRefreshPending || this.inner.isStreaming || this.inner.isCompacting) return;
    this.modelConfigRefreshPending = false;
    this.modelConfigRefreshPromise = (async () => {
      try {
        await refreshConfiguredChatAdapters(this.inner.modelRuntime, this.inner.sessionManager.getCwd());
        const current = this.inner.model;
        const next = current && this.inner.modelRuntime.getModel(current.provider, current.id);
        if (next) this.inner.agent.state.model = next;
      } catch (error) { this.modelConfigRefreshPending = true; throw error; }
    })();
    try { await this.modelConfigRefreshPromise; } finally { this.modelConfigRefreshPromise = null; }
  }

  start(): void {
    this.unsubscribe = this.inner.subscribe((event) => {
      const normalized = this.annotateClientIdsForEvent(projectCodemodeEvent(event) as AgentEvent);
      this.resetIdleTimer();
      this.emitEvent(normalized);
    });
    this.resetIdleTimer();
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this._alive) return;
      const projectDir = this.inner.sessionManager?.getCwd?.();
      if (this.inner.isStreaming || this.inner.isCompacting || projectDir && hasActiveMediaTaskForSession(this.sessionId, projectDir)) {
        this.resetIdleTimer();
        return;
      }
      void this.destroy();
    }, 10 * 60 * 1000);
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index !== -1) this.listeners.splice(index, 1);
    };
  }

  private emitEvent(event: AgentEvent): void {
    if ((event.type === "compaction_end" || event.type === "auto_compaction_end") && typeof event.errorMessage === "string") {
      event = { ...event, errorMessage: compactionErrorMessage(event.errorMessage) };
    }
    withProjectAgent(this.owner, () => {
      notifySessionRuntimeEvent({ sessionId: this.sessionId, event: { ...event, projectId: this.owner.projectId, agentId: this.owner.agentId } });
      for (const listener of this.listeners) listener(event);
    });
  }

  private reportContextPruning(stats: HistoricalToolResultPruneStats | null): void {
    this.contextPruningStats = stats;
    this.emitEvent({ type: "context_pruning", stats });
  }

  private setContextPruning(enabled: boolean): void {
    if (this.compressOldToolResults === enabled) return;
    this.compressOldToolResults = enabled;
    this.reportContextPruning(null);
  }

  onDestroy(callback: () => void): void {
    this.onDestroyCallback = callback;
  }

  private queueClientMessage(command: CommandBody): void {
    if (
      (command.type !== "prompt" && command.type !== "steer" && command.type !== "follow_up")
      || !isNonEmptyString(command.clientTurnId)
      || !isNonEmptyString(command.clientMessageId)
    ) {
      return;
    }
    this.pendingClientMessages.push({
      clientTurnId: command.clientTurnId,
      clientMessageId: command.clientMessageId,
      normalizedText: normalizeClientMessageText(command.message),
      skillNames: command.type === "prompt"
        ? [...new Set((command.capabilities ?? []).flatMap((capability) => capability.skillName ? [capability.skillName] : []))]
        : []
    });
    if (this.pendingClientMessages.length > maxPendingClientMessages) {
      this.pendingClientMessages = this.pendingClientMessages.slice(-maxPendingClientMessages);
    }
  }

  private removeQueuedClientMessage(clientMessageId: string): void {
    this.pendingClientMessages = this.pendingClientMessages.filter((message) => message.clientMessageId !== clientMessageId);
  }

  private annotateClientIdsForEvent(event: AgentEvent): AgentEvent {
    let nextEvent: AgentEvent = event;
    const consumeSingleMessage = event.type === "message_end";
    const annotatedMessage = annotateClientMessageRecord(
      event.message,
      this.pendingClientMessages,
      consumeSingleMessage,
      consumeSingleMessage
    );
    if (annotatedMessage !== event.message) {
      nextEvent = { ...nextEvent, message: annotatedMessage };
    }

    if (Array.isArray(event.messages)) {
      let changed = false;
      const nextMessages = event.messages.map((message) => {
        const annotated = annotateClientMessageRecord(message, this.pendingClientMessages, true);
        if (annotated !== message) changed = true;
        return annotated;
      });
      if (changed) nextEvent = { ...nextEvent, messages: nextMessages };
    }
    return nextEvent;
  }

  isStaleWithSessionFile(filePath: string): boolean {
    if (!this._alive || this.inner.isStreaming || this.inner.isCompacting) return false;
    try {
      const fileLeafId = SessionManager.open(filePath, dirname(filePath)).getLeafId();
      return fileLeafId !== this.inner.sessionManager.getLeafId();
    } catch {
      return false;
    }
  }

  async send(command: CommandBody | Record<string, unknown>): Promise<JsonValue | undefined> {
    return withProjectAgent(this.owner, () => withSecurityContext({ ...currentSecurityContext(), projectDir: this.owner.projectDir,
      agentId: this.owner.agentId, sessionId: this.sessionId }, () => this.sendScoped(command)));
  }

  private async sendScoped(command: CommandBody | Record<string, unknown>): Promise<JsonValue | undefined> {
    this.resetIdleTimer();
    await this.refreshModelConfigBeforeCommand();

    const typedCommand = command as CommandBody;
    switch (typedCommand.type) {
      case "prompt": {
        const thinkingLevel = typedCommand.promptThinkingLevel === undefined ? undefined : readThinkingLevel(typedCommand.promptThinkingLevel);
        if (typedCommand.compressOldToolResults !== undefined) this.setContextPruning(typedCommand.compressOldToolResults === true);
        await this.ensurePromptTarget(typedCommand.targetId);
        await this.applyPromptModelSelection(typedCommand);
        if (thinkingLevel !== undefined) this.setThinkingLevel(thinkingLevel);
        let promptMessage = this.prepareCapabilityPrompt(typedCommand);
        const projectImages = typedCommand.readProjectImages === true
          ? await prepareProjectPromptImages(this.owner.projectDir, typedCommand.message, this.inner.model)
          : undefined;
        this.queueClientMessage(typedCommand);
        const options: Parameters<AgentSessionLike["prompt"]>[1] = {};
        if (typedCommand.images && typedCommand.images.length > 0) {
          options.images = typedCommand.images;
        }
        if (typedCommand.streamingBehavior) {
          options.streamingBehavior = typedCommand.streamingBehavior;
        }
        const clientMessageId = typedCommand.clientMessageId;
        const commit = this.waitForClientMessageCommit(typedCommand);
        let collaborationFailed=false;
        const controller = new AbortController(); this.promptControllers.add(controller);
        const parentSignal = currentSecurityContext()?.signal;
        const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
        const execute = () => withSecurityContext({ ...currentSecurityContext(), projectDir: this.owner.projectDir, signal }, () => projectImages?.images.length
          ? sendWithPreparedPromptImages(this.inner.settingsManager, projectImages, imageOptions => this.inner.prompt(promptMessage, { ...options, ...imageOptions }))
          : this.inner.prompt(promptMessage, options));
        const promptPromise = (this.inner.isStreaming ? execute() : agentWorkLimits.run(this.owner.projectDir, signal, execute)).catch((error: unknown) => {
          collaborationFailed=true;
          if (isNonEmptyString(clientMessageId)) this.removeQueuedClientMessage(clientMessageId);
          // A provider or transport failure can leave the underlying AgentSession
          // with stale runtime state. Recreate it on the next command while keeping
          // the persisted session ID and history intact.
          this.reloadPending = true;
          throw error;
        }).finally(()=>{this.promptControllers.delete(controller);void import("./collaboration.ts").then(({collaborationManager})=>collaborationManager.finishSessionPreparing(this.inner.sessionManager.getCwd(),this.sessionId,collaborationFailed)).catch(()=>{});});
        void promptPromise.catch(() => undefined);
        try {
          await Promise.race([commit.promise, promptPromise]);
        } finally {
          commit.dispose();
        }
        return null;
      }
      case "steer":
      case "follow_up": {
        if (typedCommand.compressOldToolResults !== undefined) this.setContextPruning(typedCommand.compressOldToolResults === true);
        const images = typedCommand.readProjectImages === true
          ? (await prepareProjectPromptImages(this.owner.projectDir, typedCommand.message, this.inner.model)).images
          : typedCommand.images ?? [];
        this.queueClientMessage(typedCommand);
        try {
          if (typedCommand.type === "steer") await this.inner.steer(typedCommand.message, images);
          else await this.inner.followUp(typedCommand.message, images);
        } catch (error) {
          if (isNonEmptyString(typedCommand.clientMessageId)) this.removeQueuedClientMessage(typedCommand.clientMessageId);
          throw error;
        }
        return null;
      }
      case "set_context_pruning":
        this.setContextPruning(typedCommand.enabled === true);
        return null;
      case "abort":
        for (const controller of this.promptControllers) controller.abort(new Error("Agent 工作已取消"));
        cancelUserWaits({ sessionId: this.sessionId });
        await this.inner.abort();
        return null;
      case "get_state":
        return getSessionState(this.inner, this.contextPruningStats);
      case "clear_session_context": {
        if (!this.inner.isIdle) throw new Error("请等待当前操作结束后再清空会话");
        const manager = this.inner.sessionManager;
        const blank = SessionManager.inMemory(manager.getCwd());
        blank.newSession({ id: this.sessionId });
        if (this.inner.model) blank.appendModelChange(this.inner.model.provider, this.inner.model.id);
        blank.appendThinkingLevelChange(this.inner.thinkingLevel);
        const name = manager.getSessionName();
        if (name) blank.appendSessionInfo(name);
        const file = manager.getSessionFile();
        if (file && manager.isPersisted()) {
          const { parentSession: _parent, ...header } = manager.getHeader() ?? blank.getHeader()!;
          const temporary = `${file}.${randomUUID()}.tmp`;
          try {
            writeFileSync(temporary, [header, ...blank.getEntries()].map(entry => JSON.stringify(entry)).join("\n") + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
            renameSync(temporary, file);
          } finally { rmSync(temporary, { force: true }); }
          manager.setSessionFile(file);
        } else {
          manager.newSession({ id: this.sessionId });
          if (this.inner.model) manager.appendModelChange(this.inner.model.provider, this.inner.model.id);
          manager.appendThinkingLevelChange(this.inner.thinkingLevel);
          if (name) manager.appendSessionInfo(name);
        }
        this.inner.clearQueue();
        this.pendingClientMessages = [];
        this.inner.agent.reset();
        forgetOutbound(this.sessionId);
        clearSessionReplayEvents(this.sessionId);
        // Recreate extension state from the empty file before the next command.
        this.reloadPending = true;
        this.reportContextPruning(null);
        this.emitEvent({ type: "session_file_changed", sessionId: this.sessionId, cleared: true });
        return { sessionId: this.sessionId };
      }
      case "set_model": {
        const model = this.inner.modelRuntime.getModel(typedCommand.provider, typedCommand.modelId);
        if (!model) throw new Error(`Model not found: ${typedCommand.provider}/${typedCommand.modelId}`);
        await this.inner.setModel(model);
        return cloneToJsonValue(model);
      }
      case "cycle_model":
        return cloneToJsonValue(await this.inner.cycleModel());
      case "set_thinking_level":
        this.setThinkingLevel(readThinkingLevel(typedCommand.level));
        return null;
      case "cycle_thinking_level":
        return cloneToJsonValue(this.inner.cycleThinkingLevel() ?? null);
      case "set_steering_mode":
        this.inner.setSteeringMode(typedCommand.mode);
        return null;
      case "set_follow_up_mode":
        this.inner.setFollowUpMode(typedCommand.mode);
        return null;
      case "compact":
        try { return cloneToJsonValue(await this.inner.compact(typedCommand.customInstructions)); }
        catch (error) { throw new Error(compactionErrorMessage(error instanceof Error ? error.message : String(error)), { cause: error }); }
      case "abort_compaction":
        this.inner.abortCompaction();
        return null;
      case "set_auto_compaction":
        this.inner.setAutoCompactionEnabled(typedCommand.enabled);
        return null;
      case "set_auto_retry":
        this.inner.setAutoRetryEnabled(typedCommand.enabled);
        return null;
      case "abort_retry":
        this.inner.abortRetry();
        return null;
      case "bash":
        return cloneToJsonValue(await this.inner.executeBash(typedCommand.command, undefined, {
          excludeFromContext: typedCommand.excludeFromContext,
          ...(this.bashOperations ? { operations: this.bashOperations } : {})
        }));
      case "abort_bash":
        this.inner.abortBash();
        return null;
      case "get_session_stats":
        return normalizeSessionStats(this.inner.getSessionStats(), this.inner);
      case "export_html":
        return { path: await this.inner.exportToHtml(typedCommand.outputPath) };
      case "fork": {
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;
        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

        const entry = sessionManager.getEntry(typedCommand.entryId);
        if (!entry) throw new Error("Invalid entry ID for forking");

        let newSessionFile: string | undefined;
        if (!entry.parentId) {
          const newManager = SessionManager.create(sessionManager.getCwd(), sessionManager.getSessionDir(), {
            parentSession: currentSessionFile
          });
          newSessionFile = newManager.getSessionFile();
        } else {
          const sourceManager = SessionManager.open(currentSessionFile, sessionManager.getSessionDir());
          newSessionFile = sourceManager.createBranchedSession(entry.parentId);
        }
        if (!newSessionFile) throw new Error("Failed to create forked session");

        const newSessionId = SessionManager.open(newSessionFile, sessionManager.getSessionDir()).getSessionId();
        cacheSessionPath(newSessionId, newSessionFile);
        await this.destroy();
        return { cancelled: false, newSessionId };
      }
      case "navigate_tree": {
        if (!this.inner.isIdle) throw new Error("请等待当前操作结束后再切换分支");
        const result = await this.inner.navigateTree(typedCommand.targetId, { summarize: typedCommand.summarize === true, customInstructions: typedCommand.customInstructions });
        if (!result.cancelled) {
          this.reportContextPruning(null);
          const revision = this.sessionFile && sessionFileRevision(this.sessionFile);
          this.historySelection = revision ? { revision, leafId: this.inner.sessionManager.getLeafId() } : undefined;
        }
        return cloneToJsonValue({
          ...result,
          leafId: this.inner.sessionManager.getLeafId()
        });
      }
      case "abort_branch_summary":
        this.inner.abortBranchSummary();
        return null;
      case "clone": {
        const sessionManager = this.inner.sessionManager;
        const currentSessionFile = this.inner.sessionFile;
        const leafId = sessionManager.getLeafId();
        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");
        if (!leafId) throw new Error("Cannot clone session: no current entry selected");

        const newSessionFile = sessionManager.createBranchedSession(leafId);
        if (!newSessionFile) throw new Error("Failed to clone session");

        const newSessionId = SessionManager.open(newSessionFile, sessionManager.getSessionDir()).getSessionId();
        cacheSessionPath(newSessionId, newSessionFile);
        await this.destroy();
        return { cancelled: false, newSessionId, sessionId: newSessionId, sessionFile: newSessionFile };
      }
      case "new_session":
      case "switch_session":
        throw new Error(`Unsupported command: ${typedCommand.type}`);
      case "get_session_tree":
        return {
          tree: cloneToJsonValue(projectSessionTreeForTransport(this.inner.sessionManager.getTree())),
          leafId: this.inner.sessionManager.getLeafId(),
          systemPrompt: recordedSystemPrompt(this.inner.messages)
        };
      case "get_branch_messages":
        return getBranchMessages(this.inner);
      case "get_fork_messages":
        return { messages: this.inner.getUserMessagesForForking() };
      case "get_last_assistant_text":
        return { text: this.inner.getLastAssistantText() ?? "" };
      case "get_messages":
        return cloneToJsonValue({ messages: this.inner.messages });
      case "get_commands":
        return getCommands(this.inner);
      case "get_tools":
        return getTools(this.inner);
      case "set_tools":
        this.inner.setActiveToolsByName(withLoadedExtensionTools(this.inner, typedCommand.toolNames));
        return getTools(this.inner);
      case "set_session_name":
        this.inner.setSessionName(typedCommand.name);
        return null;
    }
  }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise;
    cancelUserWaits({ sessionId: this.sessionId });
    this._alive = false;
    for (const controller of this.promptControllers) controller.abort(new Error("Agent 会话已关闭"));
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.unsubscribe?.();
    this.destroyPromise = withProjectAgent(this.owner, () => this.destroyInner());
    return this.destroyPromise;
  }

  private async destroyInner(): Promise<void> {
    this.piRuntimeOwner?.beginShutdown();
    try {
      if (this.inner.extensionRunner.hasHandlers("session_shutdown")) {
        await withLifecycleDeadline(this.inner.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }), 5000, "Pi session shutdown");
      }
    } finally {
      try {
        try { await this.piRuntimeOwner?.dispose(); }
        finally {
          forgetOutbound(this.sessionId);
          clearSessionReplayEvents(this.sessionId);
          this.inner.dispose();
        }
      } finally {
        this.onDestroyCallback?.();
      }
    }
  }

  private setThinkingLevel(level: ThinkingLevel): void {
    this.inner.setThinkingLevel(level);
  }

  private prepareCapabilityPrompt(command: PromptCommand): string {
    const capabilities = command.capabilities ?? [];
    if (capabilities.length === 0) return command.message;
    const toolNames = [...new Set(capabilities.flatMap((capability) => capability.toolNames))];
    const available = new Set(this.inner.getAllTools().filter(tool => tool.exposure !== "hidden").map(tool => tool.name));
    const requested = toolNames.filter(name => available.has(name)).slice(0, 6);
    const hint = requested.length ? `Selected tools: ${requested.join(", ")}` : "";
    const skillNames = [...new Set(capabilities.flatMap((capability) => capability.skillName ? [capability.skillName] : []))];
    if (skillNames.length === 0) return [hint, command.message].filter(Boolean).join("\n\n");
    const skillsByName = new Map(this.inner.resourceLoader.getSkills().skills.map((skill) => [skill.name, skill]));
    const skillBlocks = skillNames.map((skillName) => {
      if (!isValidExtensionIdentity(skillName, "skill")) throw new Error("Invalid Skill name");
      const skill = skillsByName.get(skillName);
      if (!skill) throw new Error(`Skill is unavailable in this session: ${skillName}`);
      const body = stripFrontmatter(readFileSync(skill.filePath, "utf8")).trim();
      const projectDir = this.inner.sessionManager.getCwd();
      const paths = new ExecutionPathContext(projectDir);
      const skillDataPath = paths.displayPath(join(projectDir, ".pi", "data", ...extensionDataSegments(skill.name, "skill")));
      const location = paths.displayPath(skill.filePath);
      const baseDir = paths.displayPath(skill.baseDir);
      return `<skill name="${skill.name}" location="${location}" data-directory="${skillDataPath}">\nReferences are relative to ${baseDir}. Skill-owned persistent data, when needed, belongs in ${skillDataPath}.\n\n${body}\n</skill>`;
    });
    return [hint, ...skillBlocks, command.message].filter(Boolean).join("\n\n");
  }


  private async ensurePromptTarget(targetId: string | null | undefined): Promise<void> {
    if (!targetId || this.inner.sessionManager.getLeafId() === targetId) return;
    await this.inner.navigateTree(targetId, {});
  }

  private async applyPromptModelSelection(command: PromptCommand): Promise<void> {
    const provider = isNonEmptyString(command.promptProvider) ? command.promptProvider.trim() : "";
    const modelId = isNonEmptyString(command.promptModelId) ? command.promptModelId.trim() : "";
    if (!provider && !modelId) return;
    if (!provider || !modelId) throw new Error("promptProvider and promptModelId must be provided together");
    const model = this.inner.modelRuntime.getModel(provider, modelId);
    if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);
    // Pi reapplies thinking defaults on setModel, even for the current model.
    if (this.inner.model?.provider === provider && this.inner.model.id === modelId) return;
    await this.inner.setModel(model);
  }

  private waitForClientMessageCommit(command: PromptCommand): { promise: Promise<void>; dispose: () => void } {
    const clientMessageId = isNonEmptyString(command.clientMessageId) ? command.clientMessageId : "";
    const normalizedText = normalizeClientMessageText(command.message);
    let unsubscribe = () => {};
    const promise = new Promise<void>((resolve) => {
      unsubscribe = this.onEvent((event) => {
        // message_start precedes persistence; a slow preflight is not an ack.
        if (event.type === "message_end" && eventHasCommittedClientMessage(event, clientMessageId, normalizedText)) resolve();
      });
    });
    return { promise, dispose: () => unsubscribe() };
  }

}

// ============================================================================
// Session registry
// ============================================================================

declare global {
  var __piSessions: Map<string, AgentSessionWrapper> | undefined;
  var __piStartLocks: Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> | undefined;
  var __piStartProjects: Map<string, string> | undefined;
}

function getRegistry(): Map<string, AgentSessionWrapper> {
  if (!globalThis.__piSessions) {
    globalThis.__piSessions = new Map();
    const cleanup = () => globalThis.__piSessions?.forEach((session) => void session.destroy());
    process.once("exit", cleanup);
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
  }
  return globalThis.__piSessions;
}

function getLocks(): Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>> {
  if (!globalThis.__piStartLocks) globalThis.__piStartLocks = new Map();
  return globalThis.__piStartLocks;
}

export function getRpcSession(sessionId: string): AgentSessionWrapper | undefined {
  const owner = currentProjectAgent();
  if (owner) return getRegistry().get(runtimeKey(sessionId, owner));
  const matches = [...getRegistry().values()].filter(session => session.sessionId === sessionId);
  return matches.length === 1 ? matches[0] : undefined;
}

function runtimeKey(sessionId: string, owner: ProjectAgentContext): string { return `${pathKey(owner.projectDir)}\0${owner.agentId}\0${sessionId}`; }

export async function invalidateRpcSessionsForAgent(projectDir: string, agentId: string): Promise<void> {
  await invalidateMatchingRpcSessions(`${pathKey(projectDir)}\0${agentId}\0`);
}
export async function retireAgentSessions(projectDir: string, agentId: string): Promise<void> {
  const sessions = [...getRegistry().values()].filter(session => pathKey(session.owner.projectDir) === pathKey(projectDir) && session.owner.agentId === agentId);
  if (sessions.some(session => session.inner.isStreaming || session.inner.isCompacting) || [...getLocks().keys()].some(key => key.startsWith(`${pathKey(projectDir)}\0${agentId}\0`)))
    throw new Error("Agent 正在工作，请先等待完成或取消任务");
  await Promise.all(sessions.map(session => session.destroy()));
}

export function hasBusyRpcSessions(projectDirs: string[], exceptSessionId?: string): boolean {
  const paths = new Set(projectDirs.map(pathKey));
  return [...getLocks().keys()].some(id => id.split("\0").at(-1) !== exceptSessionId && paths.has(globalThis.__piStartProjects?.get(id) ?? "")) || [...getRegistry().values()].some(session => session.sessionId !== exceptSessionId
    && paths.has(pathKey(session.inner.sessionManager.getCwd())) && (session.inner.isStreaming || session.inner.isCompacting || hasActiveMediaTaskForSession(session.sessionId, session.inner.sessionManager.getCwd())));
}

export async function destroyAllRpcSessions(): Promise<void> {
  const registry = getRegistry();
  const pendingStarts = await Promise.allSettled([...getLocks().values()]);
  const sessions = new Set(registry.values());
  for (const pending of pendingStarts) {
    if (pending.status === "fulfilled") sessions.add(pending.value.session);
  }
  await Promise.allSettled([...sessions].map((session) => session.destroy()));
  registry.clear();
  getLocks().clear();
  globalThis.__piStartProjects?.clear();
}

export async function invalidateRpcSessions(): Promise<void> {
  await invalidateMatchingRpcSessions();
}

async function invalidateMatchingRpcSessions(prefix = ""): Promise<void> {
  const pendingStarts = await Promise.allSettled([...getLocks()].filter(([key]) => key.startsWith(prefix)).map(([, start]) => start));
  const sessions = new Set([...getRegistry()].filter(([key]) => key.startsWith(prefix)).map(([, session]) => session));
  for (const pending of pendingStarts) {
    if (pending.status === "fulfilled") sessions.add(pending.value.session);
  }
  await Promise.allSettled([...sessions].map((session) => session.invalidateForReload()));
}

export async function invalidateRpcSessionsForCwd(cwd: string): Promise<void> {
  await invalidateMatchingRpcSessions(`${pathKey(cwd)}\0`);
}

export async function applyRpcModelConfigChange(change: ModelConfigChange, projectDir?: string): Promise<void> {
  const pendingStarts = await Promise.allSettled([...getLocks().values()]);
  const sessions = new Set(getRegistry().values());
  for (const pending of pendingStarts) if (pending.status === 'fulfilled') sessions.add(pending.value.session);
  await Promise.allSettled([...sessions].map(session => {
    const cwd = session.inner.sessionManager.getCwd();
    if (projectDir) return pathKey(cwd) === pathKey(projectDir) ? session.applyModelConfigChange(change) : undefined;
    if (activeModelScope(cwd) === 'global') return session.applyModelConfigChange(change);
    const inherited = change.runtimeProviders.filter(name => usesGlobalConnection(session.inner.modelRuntime, name));
    if (inherited.length) return session.applyModelConfigChange({ runtimeProviders: inherited, metadataProviders: [] });
  }));
}
/** Account catalogs only update transport/model registries at the next safe command boundary. */
export function markRpcAccountModelsChanged(): void {
  for (const session of getRegistry().values()) session.markAccountModelsChanged();
}

export async function invalidateRpcSessionsForCapabilities(kinds: UiModelCapabilityKind[], projectDir?: string): Promise<void> {
  const pendingStarts = await Promise.allSettled([...getLocks().values()]);
  const sessions = new Set(getRegistry().values());
  for (const pending of pendingStarts) if (pending.status === 'fulfilled') sessions.add(pending.value.session);
  await Promise.allSettled([...sessions].filter(session => {
    const cwd = session.inner.sessionManager.getCwd();
    if (projectDir ? pathKey(cwd) !== pathKey(projectDir) : activeModelScope(cwd) !== 'global') return false;
    const settings = readProjectRuntimeSettings(cwd);
    return kinds.some(kind => isCapabilityToolEnabledInProject(settings, kind));
  }).map(session => session.invalidateForReload()));
}

export async function startRpcSession(
  sessionId: string,
  sessionFile: string,
  cwd: string,
  toolNames?: string[],
  options: StartRpcSessionOptions = {}
): Promise<{ session: AgentSessionWrapper; realSessionId: string }> {
  return inProjectAgent(cwd, options.agentId, () => startScopedRpcSession(sessionId, sessionFile, cwd, toolNames, options));
}

async function startScopedRpcSession(sessionId: string, sessionFile: string, cwd: string, toolNames: string[] | undefined,
  options: StartRpcSessionOptions): Promise<{ session: AgentSessionWrapper; realSessionId: string }> {
  const owner = currentProjectAgent(cwd)!;
  if (sessionFile && !pathInside(projectSessionDir(cwd), sessionFile)) throw new Error("会话不属于当前 Agent");
  const key = runtimeKey(sessionId, owner);
  preparePinoryEnvironment(cwd);
  if (options.temporary && sessionFile) throw new Error("Temporary Agent cannot open saved history");
  const registry = options.temporary ? new Map<string, AgentSessionWrapper>() : getRegistry();
  const locks = options.temporary ? new Map<string, Promise<{ session: AgentSessionWrapper; realSessionId: string }>>() : getLocks();

  const existing = registry.get(key);
  if (existing?.isAlive()) {
    if (!existing.shouldReloadBeforeCommand()) return { session: existing, realSessionId: sessionId };
    // App and background callers enter here without passing through the HTTP
    // command route. They must honor the same pending session reset.
    await existing.destroy();
  }

  const inflight = locks.get(key);
  if (inflight) return inflight;

  const starting = (async () => {
    const piRuntimeOwner = new PiRuntimeOwner();
    let createdInner: AgentSessionLike | undefined;
    try {
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    installPreparedPromptImagePolicy(settingsManager);
    const agent = readProjectAgent(cwd);
    const preferredModel = agent?.model;
    let defaults = agentChatDefaults(preferredModel);
    const applySessionDefaults = () => settingsManager.applyOverrides(defaults.settings);
    // Host background requests are opt-in; Pi 1.0 otherwise warms caches with model calls.
    const reloadSettings = settingsManager.reload.bind(settingsManager);
    settingsManager.reload = async () => {
      await reloadSettings();
      applySessionDefaults();
    };
    applySessionDefaults();
    const resourceLoaderOptions = await createPinoryResourceOptions({
      cwd,
      agentDir,
      settingsManager,
      noTools: toolNames?.length === 0,
      piRuntimeOwner
    });
    const runtime = await prepareAgentSession({
      cwd,
      agentDir,
      modelRuntime: await ModelRuntime.create(modelRuntimeOptions(cwd)),
      settingsManager,
      resourceLoaderOptions
    });
    const { services } = runtime;
    const configuredModels = await configureProjectChatModels(services.modelRuntime, cwd);
    defaults = agentChatDefaults(preferredModel, configuredModels);
    applySessionDefaults();
    if (preferredModel?.mode === "select" && !defaults.model) throw new Error(`Agent 指定的模型不可用：${preferredModel.provider}/${preferredModel.modelId}，请在 Agent 设置中重新选择`);
    const sessionManager = options.temporary ? SessionManager.inMemory(cwd, { id: sessionId }) : sessionFile
      ? SessionManager.open(sessionFile, dirname(sessionFile))
      : SessionManager.create(cwd, projectSessionDir(cwd), options.newSessionId ? { id: options.newSessionId } : undefined);
    if (pathKey(resolve(sessionManager.getCwd())) !== pathKey(resolve(cwd))) throw new Error("会话工作目录与所属项目不一致，请核对项目迁移记录");
    if (sessionFile) {
      const pathResolution = resolveSessionEntryPath(sessionManager.getEntries(), sessionManager.getLeafId());
      if (pathResolution.recovered && pathResolution.continuationLeafId) {
        sessionManager.branch(pathResolution.continuationLeafId);
      }
    }

    const initialTools = toolNames?.length === 0 ? [] : undefined;
    const loadedSkills = () => services.resourceLoader.getSkills().skills;
    const skillFiles = () => loadedSkills().map(skill => skill.filePath);
    const loadedSkillRevisions = new Map(loadedSkills().map(skill => [pathKey(skill.filePath), skillInstructionRevision(skill.filePath)]));
    const skillPackages = () => loadedSkills().map(skill => ({ id: skill.name, filePath: skill.filePath,
      loadedInstructionRevision: loadedSkillRevisions.get(pathKey(skill.filePath)) }));
    const bashOperations = createPinoryBashOperations({ projectDir: cwd, agentDir, sessionId: sessionManager.getSessionId(), source: "pi", skillFiles, skillPackages });
    const filesystemTools = createProjectFilesystemTools({ projectDir: cwd, agentDir, sessionId: sessionManager.getSessionId(), skillFiles });
    const searchTools = readProjectRuntimeSettings(cwd).executionMode === "project-isolated"
      ? [] : createManagedSearchTools(cwd, { agentDir, skillFiles });
    const inner = await runtime.open({
      sessionManager,
      ...(initialTools !== undefined ? { tools: initialTools } : {}),
      customTools: [
        ...filesystemTools,
        ...searchTools,
        createBashToolDefinition(cwd, { operations: bashOperations })
      ] as any
    }, async inner => {
      const session = inner as AgentSessionLike;
      if (preferredModel?.mode === "select" && (inner.model?.provider !== preferredModel.provider || inner.model?.id !== preferredModel.modelId)) {
        const model = services.modelRuntime.getModel(preferredModel.provider, preferredModel.modelId);
        if (!model) throw new Error("Agent 指定的模型不可用");
        await session.setModel(model);
      }
      installModelStreamGuard(session);
      installInputBudgetPolicy(session, services.modelRuntime);
    });
    const typedInner = inner as AgentSessionLike;
    createdInner = typedInner;

    if (toolNames && toolNames.length > 0) {
      inner.setActiveToolsByName(withLoadedExtensionTools(typedInner, toolNames));
    }

    const rpcBashOperations = createPinoryBashOperations({ projectDir: cwd, agentDir, sessionId: sessionManager.getSessionId(), source: "rpc", skillFiles, skillPackages });
    const wrapper = new AgentSessionWrapper(typedInner, rpcBashOperations, piRuntimeOwner);
    wrapper.start();

    const realSessionId = inner.sessionId;
    const realSessionFile = inner.sessionFile;
    if (realSessionFile && !options.temporary) cacheSessionPath(realSessionId, realSessionFile);

    wrapper.onDestroy(() => registry.delete(runtimeKey(realSessionId, owner)));
    registry.set(runtimeKey(realSessionId, owner), wrapper);
    if (sessionId !== realSessionId) registry.delete(key);

    return { session: wrapper, realSessionId };
    } catch (error) {
      try { await piRuntimeOwner.dispose(); }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Pi session startup and cleanup failed'); }
      finally { createdInner?.dispose(); }
      throw error;
    }
  })().finally(() => { locks.delete(key); if (!options.temporary) globalThis.__piStartProjects?.delete(key); });

  if (!options.temporary) (globalThis.__piStartProjects ??= new Map()).set(key, pathKey(cwd));
  locks.set(key, starting);
  return starting;
}

function preparePinoryEnvironment(cwd: string): void {
  applyPinoryEnvironment(cwd);
}
function sessionFileRevision(file: string): string | undefined {
  try { const s = statSync(file); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; }
  catch { return undefined; }
}
function getSessionState(session: AgentSession, contextPruning: HistoricalToolResultPruneStats | null = null): JsonValue {
  const sessionStats = session.getSessionStats();
  const contextUsage = sessionStats.contextUsage;
  const compaction = session.settingsManager?.getCompactionSettings(session.model) ?? DEFAULT_COMPACTION_SETTINGS;
  const compactionRuntime = getCompactionRuntimeState(session.sessionId);
  return {
    model: cloneToJsonValue(session.model),
    routedModel: session.routedModel ? cloneToJsonValue(session.routedModel) : null,
    thinkingLevel: session.thinkingLevel,
    contextPruning,
    isStreaming: session.isStreaming,
    isCompacting: session.isCompacting,
    steeringMode: session.steeringMode,
    followUpMode: session.followUpMode,
    sessionFile: session.sessionFile ?? "",
    sessionId: session.sessionId,
    sessionName: session.sessionName ?? "",
    leafId: session.sessionManager.getLeafId(),
    systemPrompt: recordedSystemPrompt(session.messages),
    autoCompactionEnabled: session.autoCompactionEnabled,
    compaction: {
      enabled: compaction.enabled,
      reserveTokens: compaction.reserveTokens,
      keepRecentTokens: compaction.keepRecentTokens,
      physicalTriggerTokens: contextUsage ? Math.max(0, contextUsage.contextWindow - compaction.reserveTokens) : null,
      inputTokenLimit: session.model ? getInputBudget(session.modelRuntime, session.model) ?? null : null,
      contextWindow: contextUsage?.contextWindow ?? null,
      consecutiveFailures: compactionRuntime.consecutiveFailures,
      consecutiveInvalid: compactionRuntime.consecutiveInvalid,
      autoPaused: compactionRuntime.paused,
      lastAttemptAt: compactionRuntime.lastAttemptAt,
      lastSuccessAt: compactionRuntime.lastSuccessAt,
      lastFailureAt: compactionRuntime.lastFailureAt,
      lastReason: compactionRuntime.lastReason
    },
    autoRetryEnabled: session.autoRetryEnabled,
    messageCount: session.messages.length,
    internalMessageCount: session.messages.reduce((count, message) => count + Number(message.role === "system"), 0),
    pendingMessageCount: session.pendingMessageCount,
    sessionStats: normalizeSessionStats(sessionStats, session),
    contextUsage: contextUsage
      ? {
          percent: contextUsage.percent,
          percentage: contextUsage.percent,
          contextWindow: contextUsage.contextWindow,
          tokens: contextUsage.tokens
        }
      : null
  };
}

function getBranchMessages(session: AgentSession): JsonValue {
  return cloneToJsonValue({
    messages: session.sessionManager.getBranch().flatMap((entry) => {
      if (entry.type !== "message") return [];
      return {
        ...entry.message,
        id: entry.id,
        entryId: entry.id
      };
    })
  });
}

function normalizeSessionStats(stats: ReturnType<AgentSession["getSessionStats"]>, session: AgentSession): JsonValue {
  const contextUsage = stats.contextUsage;
  const cacheCoverage = sessionCacheCoverage(session.sessionManager.getEntries());
  return {
    ...cloneJsonRecord(stats),
    cacheStatus: coverageStatus(cacheCoverage),
    cacheCoverage,
    contextUsage: contextUsage
      ? {
          ...cloneJsonRecord(contextUsage),
          percentage: contextUsage.percent,
          usedTokens: contextUsage.tokens,
          maxTokens: contextUsage.contextWindow
        }
      : null
  };
}

function getCommands(session: AgentSession): JsonValue {
  const commands = [
    ...session.extensionRunner.getRegisteredCommands().map((command) => ({
      name: command.invocationName,
      description: command.description ?? "",
      source: "extension"
    })),
    ...session.promptTemplates.map((template) => ({
      name: template.name,
      description: template.description ?? "",
      source: "prompt"
    })),
    ...session.resourceLoader.getSkills().skills.map((skill) => ({
      name: `skill:${skill.name}`,
      description: skill.description ?? "",
      source: "skill"
    }))
  ];
  return { commands };
}

function getTools(session: AgentSession): JsonValue {
  const activeNames = new Set(session.getActiveToolNames());
  const tools = session.getAllTools().map((tool) => ({
    name: tool.name,
    ...(tool.name.startsWith("mcp__") && { label: session.getToolDefinition(tool.name)?.label ?? "" }),
    description: tool.description ?? "",
    active: activeNames.has(tool.name),
    schemaTokens: estimateToolSchemaTokens(tool)
  }));
  return { tools };
}

export function estimateToolSchemaTokens(tool: unknown): number {
  if (!tool || typeof tool !== "object") return 0;
  const candidate = tool as { name?: unknown; description?: unknown; parameters?: unknown };
  try {
    const serialized = JSON.stringify({
      name: typeof candidate.name === "string" ? candidate.name : "",
      description: typeof candidate.description === "string" ? candidate.description : "",
      parameters: candidate.parameters ?? {}
    });
    return serialized ? Math.max(1, Math.ceil(serialized.length / 4)) : 0;
  } catch {
    return 0;
  }
}

function withLoadedExtensionTools(session: AgentSessionLike, toolNames: string[]): string[] {
  if (toolNames.length === 0) return [];
  const names = new Set(toolNames);
  const cwd = session.sessionManager.getCwd();
  for (const tool of session.getAllTools()) {
    if (tool.exposure === "deferred" || tool.exposure === "hidden" || tool.exposure === "codemode" ||
        tool.name.startsWith("mcp__") || !isToolEnabledForProject(tool, cwd)) names.delete(tool.name);
    else if (!allCodingToolNameSet.has(tool.name)) names.add(tool.name);
  }
  return [...names];
}

function isToolEnabledForProject(tool: { name: string; sourceInfo?: { path?: string; source?: string } }, cwd: string): boolean {
  const sourcePath = tool.sourceInfo?.path;
  const sourceName = tool.sourceInfo?.source;
  const pluginName = sourcePath ? extensionNameFromSourcePath(sourcePath) : sourceName?.startsWith("extension:") ? sourceName.slice("extension:".length) : "";
  if (!pluginName) return true;
  const state = readPluginEnableState(cwd, agentDir, pluginName);
  if (!state.globalConfigured && !state.projectConfigured) return true;
  return state.loadEnabled;
}

function extensionNameFromSourcePath(sourcePath: string): string {
  const fileName = basename(sourcePath, extname(sourcePath));
  return fileName === "index" ? extensionPluginName(dirname(sourcePath)) : extensionPluginName(sourcePath);
}

function annotateClientMessageRecord(
  value: unknown,
  pendingMessages: PendingClientMessage[],
  consume: boolean,
  persistOnRecord = false
): unknown {
  if (!isRecord(value) || value.role !== "user" || isNonEmptyString(value.clientMessageId)) return value;
  const normalizedText = normalizeClientMessageText(messageTextFromRecord(value));
  if (!normalizedText) return value;
  const pendingIndex = pendingMessages.findIndex((message) => pendingClientMessageMatches(message, normalizedText));
  if (pendingIndex < 0) return value;

  const pending = pendingMessages[pendingIndex];
  if (consume) pendingMessages.splice(pendingIndex, 1);
  if (persistOnRecord) {
    value.clientTurnId = pending.clientTurnId;
    value.clientMessageId = pending.clientMessageId;
    return value;
  }
  return {
    ...value,
    clientTurnId: pending.clientTurnId,
    clientMessageId: pending.clientMessageId
  };
}

function pendingClientMessageMatches(message: PendingClientMessage, normalizedText: string): boolean {
  if (message.normalizedText === normalizedText) return true;
  if (message.skillNames.length === 0 || !normalizedText.startsWith(`<skill name="${message.skillNames[0]}" `)) return false;
  if (!message.skillNames.every((skillName) => normalizedText.includes(`<skill name="${skillName}" `))) return false;
  return !message.normalizedText || normalizedText.endsWith(message.normalizedText);
}

function eventHasCommittedClientMessage(event: AgentEvent, clientMessageId: string, normalizedText: string): boolean {
  if (isCommittedClientMessage(event.message, clientMessageId, normalizedText)) return true;
  if (!Array.isArray(event.messages)) return false;
  return event.messages.some((message) => isCommittedClientMessage(message, clientMessageId, normalizedText));
}

function isCommittedClientMessage(value: unknown, clientMessageId: string, normalizedText: string): boolean {
  if (!isRecord(value) || value.role !== "user") return false;
  if (clientMessageId && value.clientMessageId === clientMessageId) return true;
  return normalizeClientMessageText(messageTextFromRecord(value)) === normalizedText;
}

function messageTextFromRecord(record: Record<string, unknown>): string {
  if (typeof record.content === "string") return record.content;
  if (Array.isArray(record.content)) {
    return record.content
      .map((block) => {
        if (typeof block === "string") return block;
        if (!isRecord(block)) return "";
        if (typeof block.text === "string") return block.text;
        if (typeof block.content === "string") return block.content;
        return "";
      })
      .filter(Boolean)
      .join("\n\n");
  }
  return typeof record.text === "string" ? record.text : "";
}

function normalizeClientMessageText(text: string): string {
  return text.replace(/<pinory_collaboration>[\s\S]*?<\/pinory_collaboration>/g, "").trim().replace(/\r\n/g, "\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function readThinkingLevel(value: string): ThinkingLevel {
  if (value === "off" || value === "minimal" || value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max") {
    return value;
  }
  throw new Error(`Unsupported thinking level: ${value}`);
}

function cloneToJsonValue(value: unknown): JsonValue {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(JSON.stringify(value)) as unknown;
    return toJsonValue(parsed) ?? null;
  } catch {
    return typeof value === "string" ? value : String(value);
  }
}

function cloneJsonRecord(value: unknown): Record<string, JsonValue> {
  const cloned = cloneToJsonValue(value);
  return isJsonRecord(cloned) ? cloned : {};
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const result: JsonValue[] = [];
    for (const item of value) {
      const jsonItem = toJsonValue(item);
      if (jsonItem !== undefined) result.push(jsonItem);
    }
    return result;
  }
  if (typeof value !== "object") return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonItem = toJsonValue(item);
    if (jsonItem !== undefined) result[key] = jsonItem;
  }
  return result;
}

function isJsonRecord(value: JsonValue | undefined): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  AuthStorage,
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  createAgentSessionServices,
  SessionManager,
  SettingsManager,
  Theme,
  type AgentSession,
  type AgentSessionEvent,
  type AgentSessionRuntime,
  type CreateAgentSessionRuntimeFactory,
  type ExtensionUIContext,
  type ThemeColor
} from "@earendil-works/pi-coding-agent";
import {
  agentDir,
  appHomeDir,
  defaultProjectDir,
  piPackageDir,
  resourcesDir,
  runtimeGitDir,
  runtimeNodeDir,
  sessionDir
} from "./paths.ts";
import { createPiAgentUiResourceOptions } from "./resource-policy.ts";
import type { AgentStatus, JsonValue, RpcCommand, RpcEvent, RpcResponse } from "./types.ts";

type CommandBody = RpcCommand extends infer Command ? Command extends RpcCommand ? Omit<Command, "id"> : never : never;
type EventListener = (event: RpcEvent) => void;
type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
type ExtensionThemeBg = "selectedBg" | "userMessageBg" | "customMessageBg" | "toolPendingBg" | "toolSuccessBg" | "toolErrorBg";

const extensionTheme = new Theme(
  {
    accent: "#4f46e5",
    border: "#8a8f98",
    borderAccent: "#4f46e5",
    borderMuted: "#d0d4dc",
    success: "#16833a",
    error: "#c62828",
    warning: "#b26b00",
    muted: "#6b7280",
    dim: "#9aa1ad",
    text: "#111827",
    thinkingText: "#4b5563",
    userMessageText: "#111827",
    customMessageText: "#111827",
    customMessageLabel: "#6b7280",
    toolTitle: "#1f2937",
    toolOutput: "#374151",
    mdHeading: "#111827",
    mdLink: "#2563eb",
    mdLinkUrl: "#4f46e5",
    mdCode: "#b42318",
    mdCodeBlock: "#1f2937",
    mdCodeBlockBorder: "#d0d4dc",
    mdQuote: "#4b5563",
    mdQuoteBorder: "#d0d4dc",
    mdHr: "#d0d4dc",
    mdListBullet: "#4f46e5",
    toolDiffAdded: "#16833a",
    toolDiffRemoved: "#c62828",
    toolDiffContext: "#6b7280",
    syntaxComment: "#6b7280",
    syntaxKeyword: "#7c3aed",
    syntaxFunction: "#2563eb",
    syntaxVariable: "#0f766e",
    syntaxString: "#16833a",
    syntaxNumber: "#b26b00",
    syntaxType: "#9333ea",
    syntaxOperator: "#6b7280",
    syntaxPunctuation: "#6b7280",
    thinkingOff: "#9aa1ad",
    thinkingMinimal: "#60a5fa",
    thinkingLow: "#2563eb",
    thinkingMedium: "#7c3aed",
    thinkingHigh: "#b45309",
    thinkingXhigh: "#dc2626",
    bashMode: "#0f766e"
  } satisfies Record<ThemeColor, string>,
  {
    selectedBg: "#eef2ff",
    userMessageBg: "#f5f7fb",
    customMessageBg: "#f8fafc",
    toolPendingBg: "#fff7ed",
    toolSuccessBg: "#f0fdf4",
    toolErrorBg: "#fef2f2"
  } satisfies Record<ExtensionThemeBg, string>,
  "truecolor",
  { name: "piagentui-rpc" }
);

export class PiRpcClient {
  private runtime: AgentSessionRuntime | null = null;
  private cwd = defaultProjectDir;
  private eventListeners = new Set<EventListener>();
  private unsubscribeSession: (() => void) | null = null;
  private status: AgentStatus = "stopped";
  private errorMessage: string | undefined;
  private diagnostics = "";
  private startingPromise: Promise<void> | null = null;
  private readonly authStorage = AuthStorage.create(join(agentDir, "auth.json"));

  private readonly createRuntime: CreateAgentSessionRuntimeFactory = async ({
    cwd,
    agentDir: runtimeAgentDir,
    sessionManager,
    sessionStartEvent
  }) => {
    const settingsManager = SettingsManager.create(cwd, runtimeAgentDir, { projectTrusted: true });
    const resourceLoaderOptions = await createPiAgentUiResourceOptions({
      cwd,
      agentDir: runtimeAgentDir,
      settingsManager
    });
    const services = await createAgentSessionServices({
      cwd,
      agentDir: runtimeAgentDir,
      authStorage: this.authStorage,
      settingsManager,
      resourceLoaderOptions
    });
    const created = await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent
    });
    return {
      ...created,
      services,
      diagnostics: services.diagnostics
    };
  };

  getStatus(): AgentStatus {
    return this.status;
  }

  getError(): string | undefined {
    return this.errorMessage;
  }

  getStderr(): string {
    return this.diagnostics;
  }

  getCwd(): string {
    return this.cwd;
  }

  async setCwd(cwd: string): Promise<void> {
    if (this.cwd.toLowerCase() === cwd.toLowerCase()) return;
    this.cwd = cwd;
    await this.stop();
    await this.ensureStarted();
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  async ensureStarted(): Promise<void> {
    if (this.startingPromise) {
      await this.startingPromise;
      return;
    }
    if (this.runtime) return;

    this.startingPromise = this.startRuntime();
    try {
      await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  async stop(): Promise<void> {
    const runtime = this.runtime;
    this.runtime = null;
    this.unsubscribeSession?.();
    this.unsubscribeSession = null;
    this.status = "stopped";
    if (runtime) {
      await runtime.dispose();
    }
  }

  async request(command: CommandBody, timeoutMs = 30000): Promise<RpcResponse> {
    await this.ensureStarted();
    try {
      const data = await withTimeout(this.handleCommand(command), timeoutMs, command.type);
      return createResponse(command.type, true, data);
    } catch (error) {
      return createResponse(command.type, false, undefined, error instanceof Error ? error.message : String(error));
    }
  }

  private async startRuntime(): Promise<void> {
    this.prepareEnvironment();
    this.status = "starting";
    this.errorMessage = undefined;
    this.diagnostics = "";

    try {
      const sessionManager = SessionManager.continueRecent(this.cwd, sessionDir);
      this.runtime = await createAgentSessionRuntime(this.createRuntime, {
        cwd: sessionManager.getCwd(),
        agentDir,
        sessionManager
      });
      this.runtime.setRebindSession(async () => {
        await this.bindCurrentSession();
      });
      await this.bindCurrentSession();
      this.cwd = this.runtime.cwd;
      this.diagnostics = this.runtime.diagnostics.map((item) => `${item.type}: ${item.message}`).join("\n");
      this.status = "ready";
    } catch (error) {
      this.status = "error";
      this.errorMessage = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  private prepareEnvironment(): void {
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(sessionDir, { recursive: true });
    mkdirSync(this.cwd, { recursive: true });
    process.env.PATH = `${runtimeNodeDir};${runtimeGitDir}\\bin;${runtimeGitDir}\\cmd;${runtimeGitDir}\\usr\\bin;${process.env.PATH ?? ""}`;
    process.env.HOME = appHomeDir;
    process.env.USERPROFILE = appHomeDir;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.PI_CODING_AGENT_SESSION_DIR = sessionDir;
    process.env.PI_PACKAGE_DIR = piPackageDir;
    process.env.PIAGENTUI_RESOURCES_DIR = resourcesDir;
    process.env.PIAGENTUI_MEMPALACE_COMMAND ??= join(resourcesDir, "apps", "mempalace", "Scripts", "mempalace.exe");
    process.env.PI_OFFLINE = process.env.PI_OFFLINE ?? "1";
  }

  private async bindCurrentSession(): Promise<void> {
    const runtime = this.getRuntime();
    const session = runtime.session;
    this.unsubscribeSession?.();
    this.unsubscribeSession = null;

    await session.bindExtensions({
      uiContext: createExtensionUiContext((event) => this.emit(event)),
      mode: "rpc",
      commandContextActions: {
        waitForIdle: () => session.agent.waitForIdle(),
        newSession: async (options) => runtime.newSession(options),
        fork: async (entryId, forkOptions) => {
          const result = await runtime.fork(entryId, forkOptions);
          return { cancelled: result.cancelled };
        },
        navigateTree: async (targetId, options) => {
          const result = await session.navigateTree(targetId, {
            summarize: options?.summarize,
            customInstructions: options?.customInstructions,
            replaceInstructions: options?.replaceInstructions,
            label: options?.label
          });
          return { cancelled: result.cancelled };
        },
        switchSession: async (sessionPath, options) => runtime.switchSession(sessionPath, options),
        reload: async () => {
          await session.reload();
        }
      },
      shutdownHandler: () => {
        void this.stop();
      },
      onError: (error) => {
        this.emit({
          type: "extension_error",
          extensionPath: error.extensionPath,
          event: error.event,
          error: error.error
        });
      }
    });

    this.unsubscribeSession = session.subscribe((event) => this.emitAgentEvent(event));
  }

  private async handleCommand(command: CommandBody): Promise<JsonValue | undefined> {
    const runtime = this.getRuntime();
    const session = runtime.session;

    switch (command.type) {
      case "prompt":
        await this.startPrompt(session, command.message, command.images, command.streamingBehavior);
        return undefined;
      case "steer":
        await session.steer(command.message, command.images ?? []);
        return undefined;
      case "follow_up":
        await session.followUp(command.message, command.images ?? []);
        return undefined;
      case "abort":
        await session.abort();
        return undefined;
      case "new_session": {
        const result = await runtime.newSession(command.parentSession ? { parentSession: command.parentSession } : undefined);
        if (!result.cancelled) {
          this.cwd = runtime.cwd;
          await this.bindCurrentSession();
        }
        return sessionReplacementResult(runtime.session, result);
      }
      case "get_state":
        return getSessionState(session);
      case "set_model": {
        const models = await session.modelRegistry.getAvailable();
        const model = models.find((item) => item.provider === command.provider && item.id === command.modelId);
        if (!model) throw new Error(`Model not found: ${command.provider}/${command.modelId}`);
        await session.setModel(model);
        return cloneToJsonValue(model);
      }
      case "cycle_model": {
        const result = await session.cycleModel();
        return cloneToJsonValue(result ?? null);
      }
      case "get_available_models": {
        const models = await session.modelRegistry.getAvailable();
        return cloneToJsonValue({ models });
      }
      case "set_thinking_level":
        session.setThinkingLevel(readThinkingLevel(command.level));
        return undefined;
      case "cycle_thinking_level": {
        const level = session.cycleThinkingLevel();
        return level ? { level } : null;
      }
      case "set_steering_mode":
        session.setSteeringMode(command.mode);
        return undefined;
      case "set_follow_up_mode":
        session.setFollowUpMode(command.mode);
        return undefined;
      case "compact":
        return cloneToJsonValue(await session.compact(command.customInstructions));
      case "abort_compaction":
        session.abortCompaction();
        return undefined;
      case "set_auto_compaction":
        session.setAutoCompactionEnabled(command.enabled);
        return undefined;
      case "set_auto_retry":
        session.setAutoRetryEnabled(command.enabled);
        return undefined;
      case "abort_retry":
        session.abortRetry();
        return undefined;
      case "bash":
        return cloneToJsonValue(await session.executeBash(command.command, undefined, {
          excludeFromContext: command.excludeFromContext
        }));
      case "abort_bash":
        session.abortBash();
        return undefined;
      case "get_session_stats":
        return normalizeSessionStats(session.getSessionStats());
      case "export_html":
        return { path: await session.exportToHtml(command.outputPath) };
      case "switch_session": {
        const result = await runtime.switchSession(command.sessionPath);
        if (!result.cancelled) {
          this.cwd = runtime.cwd;
          await this.bindCurrentSession();
        }
        return sessionReplacementResult(runtime.session, result);
      }
      case "fork": {
        const sessionManager = session.sessionManager;
        const currentSessionFile = session.sessionFile;
        if (!sessionManager.isPersisted()) return { cancelled: true };
        if (!currentSessionFile) throw new Error("Persisted session is missing a session file");

        const entry = sessionManager.getEntry(command.entryId);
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

        const result = await runtime.switchSession(newSessionFile);
        if (!result.cancelled) {
          this.cwd = runtime.cwd;
          await this.bindCurrentSession();
        }
        const sessionId = runtime.session.sessionId;
        return {
          cancelled: result.cancelled,
          ...(result.cancelled ? {} : { newSessionId: sessionId }),
          sessionId,
          sessionFile: runtime.session.sessionFile ?? ""
        };
      }
      case "clone": {
        const leafId = session.sessionManager.getLeafId();
        if (!leafId) throw new Error("Cannot clone session: no current entry selected");
        const result = await runtime.fork(leafId, { position: "at" });
        if (!result.cancelled) {
          this.cwd = runtime.cwd;
          await this.bindCurrentSession();
        }
        return sessionReplacementResult(runtime.session, result);
      }
      case "navigate_tree": {
        const result = await session.navigateTree(command.targetId, {});
        return {
          cancelled: result.cancelled,
          editorText: result.editorText ?? ""
        };
      }
      case "get_session_tree":
        return {
          tree: cloneToJsonValue(session.sessionManager.getTree()),
          leafId: session.sessionManager.getLeafId(),
          systemPrompt: session.systemPrompt ?? ""
        };
      case "get_branch_messages":
        return getBranchMessages(session);
      case "get_fork_messages":
        return { messages: session.getUserMessagesForForking() };
      case "get_last_assistant_text":
        return { text: session.getLastAssistantText() ?? "" };
      case "get_messages":
        return cloneToJsonValue({ messages: session.messages });
      case "get_commands":
        return getCommands(session);
      case "get_tools":
        return getTools(session);
      case "set_tools":
        session.setActiveToolsByName(command.toolNames);
        return getTools(session);
      case "set_session_name":
        session.setSessionName(command.name);
        return undefined;
    }
  }

  private startPrompt(
    session: AgentSession,
    message: string,
    images: Extract<CommandBody, { type: "prompt" }>["images"],
    streamingBehavior: "steer" | "followUp" | undefined
  ): Promise<void> {
    const options: Parameters<AgentSession["prompt"]>[1] = {};
    if (images && images.length > 0) {
      options.images = images;
    }
    if (streamingBehavior) {
      options.streamingBehavior = streamingBehavior;
    }
    void session.prompt(message, options).catch(() => {});
    return Promise.resolve();
  }

  private getRuntime(): AgentSessionRuntime {
    if (!this.runtime) throw new Error("PiAgent SDK session is not started");
    return this.runtime;
  }

  private emitAgentEvent(event: AgentSessionEvent): void {
    this.emit(event);
  }

  private emit(event: unknown): void {
    const rpcEvent = toRpcEvent(event);
    for (const listener of this.eventListeners) {
      listener(rpcEvent);
    }
  }
}

function createExtensionUiContext(emit: (event: RpcEvent) => void): ExtensionUIContext {
  return {
    async select() {
      return undefined;
    },
    async confirm() {
      return false;
    },
    async input() {
      return undefined;
    },
    notify(message, type) {
      emit({ type: "extension_ui_request", method: "notify", message, notifyType: type ?? "info" });
    },
    onTerminalInput() {
      return () => {};
    },
    setStatus(key, text) {
      emit({ type: "extension_ui_request", method: "setStatus", statusKey: key, statusText: text ?? "" });
    },
    setWorkingMessage() {},
    setWorkingVisible() {},
    setWorkingIndicator() {},
    setHiddenThinkingLabel() {},
    setWidget() {},
    setFooter() {},
    setHeader() {},
    setTitle(title) {
      emit({ type: "extension_ui_request", method: "setTitle", title });
    },
    async custom<T>() {
      return undefined as T;
    },
    pasteToEditor(text) {
      emit({ type: "extension_ui_request", method: "set_editor_text", text });
    },
    setEditorText(text) {
      emit({ type: "extension_ui_request", method: "set_editor_text", text });
    },
    getEditorText() {
      return "";
    },
    async editor() {
      return undefined;
    },
    addAutocompleteProvider() {},
    setEditorComponent() {},
    getEditorComponent() {
      return undefined;
    },
    theme: extensionTheme,
    getAllThemes() {
      return [];
    },
    getTheme() {
      return extensionTheme;
    },
    setTheme(selectedTheme) {
      if (selectedTheme instanceof Theme || selectedTheme === extensionTheme.name) {
        return { success: true };
      }
      return { success: false, error: "Theme switching is not available in PiAgentUI RPC mode" };
    },
    getToolsExpanded() {
      return false;
    },
    setToolsExpanded() {}
  };
}

function getSessionState(session: AgentSession): JsonValue {
  const contextUsage = session.getContextUsage();
  return {
    model: cloneToJsonValue(session.model),
    thinkingLevel: session.thinkingLevel,
    isStreaming: session.isStreaming,
    isCompacting: session.isCompacting,
    steeringMode: session.steeringMode,
    followUpMode: session.followUpMode,
    sessionFile: session.sessionFile ?? "",
    sessionId: session.sessionId,
    sessionName: session.sessionName ?? "",
    systemPrompt: session.systemPrompt ?? "",
    autoCompactionEnabled: session.autoCompactionEnabled,
    autoRetryEnabled: session.autoRetryEnabled,
    messageCount: session.messages.length,
    pendingMessageCount: session.pendingMessageCount,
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

function normalizeSessionStats(stats: ReturnType<AgentSession["getSessionStats"]>): JsonValue {
  const contextUsage = stats.contextUsage;
  return {
    ...cloneJsonRecord(stats),
    contextUsage: contextUsage
      ? {
          ...cloneJsonRecord(contextUsage),
          percentage: contextUsage.percent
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
    description: tool.description ?? "",
    active: activeNames.has(tool.name)
  }));
  return { tools };
}

function readThinkingLevel(value: string): ThinkingLevel {
  if (value === "off" || value === "minimal" || value === "low" || value === "medium" || value === "high" || value === "xhigh") {
    return value;
  }
  throw new Error(`Unsupported thinking level: ${value}`);
}

function sessionReplacementResult(session: AgentSession, result: { cancelled: boolean }): JsonValue {
  return {
    cancelled: result.cancelled,
    sessionId: session.sessionId,
    sessionFile: session.sessionFile ?? ""
  };
}

function createResponse(command: string, success: boolean, data?: JsonValue, error?: string): RpcResponse {
  return {
    type: "response",
    command,
    success,
    ...(data !== undefined ? { data } : {}),
    ...(error ? { error } : {})
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, command: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error(`等待 PiAgent 响应超时：${command}`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}

function toRpcEvent(value: unknown): RpcEvent {
  const cloned = cloneToJsonValue(value);
  if (isJsonRecord(cloned) && typeof cloned.type === "string") {
    return cloned as RpcEvent;
  }
  return { type: "event", value: cloned ?? null };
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

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

import type { HostMcpConnection } from "../../app/core/mcp-client.ts";
import type { UiMcpServerConfig } from "../../app/core/types.ts";

export type BackgroundServiceStopReason = "shutdown" | "reload" | "idle" | "error";

export type BackgroundServiceHandle = {
  status?: string;
  stop: (reason: BackgroundServiceStopReason) => void | Promise<void>;
};

export type BackgroundServiceStartOptions = {
  cwd: string;
  pluginId: string;
  serviceId: string;
  signature: string;
  idleTimeoutMs?: number;
  start: () => BackgroundServiceHandle | Promise<BackgroundServiceHandle>;
};

export type SecurityExecutionRequest = {
  capability:
    | "file-read" | "file-write" | "command-execute" | "network-access" | "mcp-start"
    | "mcp-invoke" | "plugin-run" | "credential-use" | "background-task" | "codemode" | "process-management";
  source?: "pi" | "rpc" | "mcp" | "plugin" | "codemode" | "task" | "system";
  operation?: string;
  resource?: string;
  resourceKind?: "path" | "command" | "network" | "secret" | "mcp" | "plugin" | "task" | "browser" | "generic";
  command?: string;
  networkHost?: string;
  background?: boolean;
  usesSecret?: boolean;
  sessionId?: string;
  taskId?: string;
  parentRequestId?: string;
  signal?: AbortSignal;
	constraints?: {
		cwd?: string;
		roots?: string[];
		network?: "allow" | "deny" | "proxy";
		timeoutMs?: number;
		maxOutputBytes?: number;
		maxMemoryBytes?: number;
		maxProcesses?: number;
		runner?: "local" | "restricted-local" | "linux-cgroup" | "linux-namespace" | "linux-sandbox" | "macos-sandbox" | "container" | "windows-sandbox" | "isolated-strict";
		allowedEnvironment?: string[];
	};
};

export type SecurityCommandRequest = {
	executable: string;
	arguments?: string[];
	cwd?: string;
	env?: Record<string, string>;
	stdin?: string;
	timeoutMs?: number;
	maxOutputBytes?: number;
	capability?: SecurityExecutionRequest["capability"];
	source?: SecurityExecutionRequest["source"];
	operation?: string;
	resource?: string;
	resourceKind?: SecurityExecutionRequest["resourceKind"];
	background?: boolean;
	sessionId?: string;
	taskId?: string;
	signal?: AbortSignal;
	constraints?: SecurityExecutionRequest["constraints"];
};

export type SecurityCommandResult = {
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	truncated: boolean;
	backend: string;
  durationMs: number;
};

export type SecurityCommandHandle = {
  pid: number | undefined;
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  terminate: () => Promise<void>;
  cleanup: () => Promise<void>;
};

export type ChannelRunRecord = Record<string, unknown>;

export type ChannelNotificationTarget = {
  pluginId?: string;
  channelId: string;
  targetId: string;
  participantId: string;
  updatedAt: string;
  groupId?: string;
  contextToken?: string;
  lastMessageId?: string;
  targetLabel?: string;
};

export type ChannelNotifyDelivery = {
  channelId: string;
  status: "sent" | "skipped" | "error";
  message: string;
  targetId?: string;
  targetLabel?: string;
};

export type ChannelNotifyResult = {
  delivered: boolean;
  message: string;
  deliveries: ChannelNotifyDelivery[];
};

export type ChannelAttachment = {
  path: string;
  name?: string;
  mimeType?: string;
};

export type ChannelNotifyRequest = {
  cwd: string;
  text: string;
  attachments?: ChannelAttachment[];
  channelId?: string;
  target?: ChannelNotificationTarget;
  taskId?: string;
  runId?: string;
};

export type ChannelSlashCommandName = "help" | "new" | "reset" | "stop" | "compact";

export type ChannelSlashCommand = {
  name: ChannelSlashCommandName;
  args: string;
};

export type ChannelTextReplyOptions = {
  cwd: string;
  channelId: string;
  participantId: string;
  prompt: string;
  systemPrompt?: string;
  timeoutMs: number;
  modelPatterns?: string[];
  sessionPrefix?: string;
  sessionScope?: string;
  workerEnv?: string;
};

export type ChannelReply = {
  text: string;
  attachments: ChannelAttachment[];
};

export type ChannelControlOptions = {
  cwd: string;
  channelId: string;
  participantId: string;
  timeoutMs: number;
  modelPatterns?: string[];
  sessionPrefix?: string;
  sessionScope?: string;
  workerEnv?: string;
};

export type UiPluginManifest = {
  id: string;
  name?: string;
  description?: string;
  version?: string;
  lifecycle: "static" | "lazy" | "project";
  format: "plugin" | "openclaw" | "none";
  manifestPath?: string;
  skills: string[];
  runtimeEntries: string[];
  projectServices: Record<string, unknown>;
  serverApis: Record<string, unknown>;
  configPanel?: unknown;
  uiPanels: Array<{
    placement: "right";
    id: string;
    label: string;
    entry: string;
    icon?: string;
    order: number;
  }>;
  mcp?: unknown;
  channels: Record<string, unknown>;
  capabilities?: {
    contracts?: Record<string, string[]>;
  };
  configSchema?: JsonValue;
  uiHints: Record<string, unknown>;
};

export type UiPluginConfigState = {
  system: Record<string, JsonValue>;
  global: Record<string, JsonValue>;
  project: Record<string, JsonValue>;
  globalEffective: Record<string, JsonValue>;
  effective: Record<string, JsonValue>;
  globalSettingsPath: string;
  projectSettingsPath: string;
};

export type PluginResource = {
  path: string;
  scope: "system" | "global" | "project";
  enabled: boolean;
};

export type PluginTransactionPhase = {
  name: "preflight" | "stage" | "validate" | "stop_resources" | "backup" | "activate" | "refresh" | "rollback" | "cleanup";
  status: "completed" | "failed" | "skipped";
  error?: string;
};

export type ManagedResourceReplaceResult = {
  targetPath: string;
  transaction: {
    targetPath: string;
    replaced: boolean;
    removed?: boolean;
    rolledBack: boolean;
    phases: PluginTransactionPhase[];
  };
};

export type PiAgentUIHostApi = {
  version: 1;
  pluginId: string;
  cwd: string;
  agentDir: string;
  paths: {
    agentDir: string;
    globalModelsFile: string;
    resourceExtensionsDir: string;
  };
  background: {
    startService: (options: BackgroundServiceStartOptions) => Promise<{ started: boolean; status: string }>;
    getServiceHandle: <T extends BackgroundServiceHandle = BackgroundServiceHandle>(options: {
      cwd: string;
      pluginId: string;
      serviceId: string;
    }) => T | undefined;
    stopServices: (options?: { cwd?: string; pluginId?: string; reason?: BackgroundServiceStopReason }) => Promise<void>;
  };
  security: {
    enforceExecution: (request: SecurityExecutionRequest & { projectDir?: string }) => Promise<void>;
	runCommand: (request: SecurityCommandRequest & { projectDir?: string }) => Promise<SecurityCommandResult>;
    startCommand: (request: SecurityCommandRequest & { projectDir?: string }) => Promise<SecurityCommandHandle>;
    connectMcp: (config: UiMcpServerConfig, options?: {
      projectDir?: string;
      sessionId?: string;
      taskId?: string;
      constraints?: SecurityExecutionRequest["constraints"];
    }) => Promise<HostMcpConnection>;
  };
  browser: { call: (name: string, args?: Record<string, unknown>, options?: { signal?: AbortSignal; sessionId?: string; taskId?: string }) => Promise<import("@modelcontextprotocol/sdk/types.js").CallToolResult> };
  channel: {
    dataDir: (cwd: string, pluginId: string, channelId: string) => string;
    readNotificationTarget: (dir: string) => ChannelNotificationTarget | null;
    writeNotificationTarget: (dir: string, target: ChannelNotificationTarget) => void;
    claimMessage: (dir: string, key: string) => boolean;
    messageKey: (params: { id?: string | number; seq?: string | number; fallback: unknown }) => string;
    appendRun: (dir: string, run: ChannelRunRecord) => void;
    registerNotifyHandler: (options: {
      cwd: string;
      pluginId: string;
      handler: (request: ChannelNotifyRequest) => Promise<ChannelNotifyResult>;
    }) => () => void;
    unregisterNotifyHandler: (options: { cwd: string; pluginId: string }) => void;
    sendNotification: (request: ChannelNotifyRequest) => Promise<ChannelNotifyResult>;
    runTextReply: (options: ChannelTextReplyOptions) => Promise<string>;
    runReply: (options: ChannelTextReplyOptions) => Promise<ChannelReply>;
    runCompact: (options: ChannelControlOptions) => Promise<string>;
    resetSession: (options: ChannelControlOptions) => Promise<boolean>;
    shutdownReplyWorkers: (cwd?: string, workerEnv?: string) => void;
    getTurnContext: () => { systemPrompt?: string } | undefined;
    parseSlashCommand: (text: string) => ChannelSlashCommand | null;
  };
  plugins: {
    discoverResources: (options: { cwd: string; agentDir: string; includeDisabled?: boolean }) => PluginResource[];
    readManifest: (extensionPath: string) => UiPluginManifest;
    readConfigState: (projectDir: string, pluginId: string, manifest?: UiPluginManifest) => UiPluginConfigState;
    replaceResource: (options: {
      projectDir?: string;
      kind: "plugin" | "skill";
      scope: "global" | "project";
      resourceId: string;
      overwrite: boolean;
      writeStage: (stagePath: string) => void | Promise<void>;
    }) => Promise<ManagedResourceReplaceResult>;
  };
  path: {
    key: (pathValue: string) => string;
    isSameOrInsideDirectory: (parentDir: string, targetPath: string) => boolean;
  };
};

export type PluginProjectServiceStartRequest = {
  cwd: string;
  projectDir: string;
  pluginId: string;
  serviceId: string;
  piagentui: PiAgentUIHostApi;
  pinory?: PiAgentUIHostApi;
};

export type PluginProjectServiceStopRequest = PluginProjectServiceStartRequest & {
  reason: "reload" | "shutdown";
};

export type PluginServerApiRequest = {
  body: Record<string, unknown>;
  context: {
    projectDir: string;
    agentDir: string;
    pluginId: string;
    apiId: string;
    piagentui: PiAgentUIHostApi;
    pinory?: PiAgentUIHostApi;
  };
};

type PiAgentUIHostApiRegistry = {
  get: (options: { pluginId: string; cwd?: string }) => PiAgentUIHostApi;
};

declare global {
  var __piAgentUiPluginHostApi: PiAgentUIHostApiRegistry | undefined;
  var __pinoryPluginHostApi: PiAgentUIHostApiRegistry | undefined;
}

export function getPiAgentUIHostApi(pluginId: string, cwd?: string): PiAgentUIHostApi {
  const registry = globalThis.__pinoryPluginHostApi ?? globalThis.__piAgentUiPluginHostApi;
  if (!registry) throw new Error("Pinory plugin host API is not available");
  return registry.get({ pluginId, cwd });
}

export type PinoryHostApi = PiAgentUIHostApi;
export const getPinoryHostApi = getPiAgentUIHostApi;

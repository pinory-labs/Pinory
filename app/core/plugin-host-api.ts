import {
  getBackgroundServiceHandle,
  startBackgroundService,
  stopBackgroundService,
  stopBackgroundServices,
  type BackgroundServiceHandle,
  type BackgroundServiceStartOptions,
  type BackgroundServiceStartResult,
  type BackgroundServiceStopOptions,
  type BackgroundServicesStopOptions
} from "./background-service-host.ts";
import {
  appendChannelRun,
  channelDataDir,
  channelMessageKey,
  claimMessageForProcessing,
  parseChannelSlashCommand,
  readChannelNotificationTarget,
  registerChannelNotifyHandler,
  resetChannelSession,
  runChannelReply,
  runChannelCompact,
  runChannelTextReply,
  sendChannelNotification,
  shutdownChannelReplyWorkers,
  unregisterChannelNotifyHandler,
  writeChannelNotificationTarget,
  type ChannelControlOptions,
  type ChannelNotificationTarget,
  type ChannelNotifyHandler,
  type ChannelNotifyRequest,
  type ChannelNotifyResult,
  type ChannelReply,
  type ChannelRunRecord,
  type ChannelSlashCommand,
  type ChannelTextReplyOptions,
  type ChannelTurnContext
} from "./channel/index.ts";
import { getChannelTurnContext } from "./channel/context.ts";
import { isSameOrInsideDirectory, pathKey } from "./path-utils.ts";
import { agentDir, globalModelsFile, resourceExtensionsDir } from "./paths.ts";
import { discoverPluginResources, type PluginResource } from "./plugin-discovery.ts";
import { discoverAppResources } from "./apps/registry.ts";
import { readAppManifest } from "./apps/manifest.ts";
import type { ExtensionKind } from "../shared/extension-runtime.ts";
import {
  readPluginConfigState,
  readPluginEnableState,
  readPluginManifest,
  type PluginEnableState
} from "./plugin-manifest.ts";
import type { JsonValue, UiMcpServerConfig, UiPluginConfigState, UiPluginManifest } from "./types.ts";
import type { ExecutionRequest } from "./execution-policy.ts";
import { authorizeExecutionAsync } from "./execution-policy.ts";
import { currentSecurityContext, withSecurityContext } from "./security/context.ts";
import { ExecutionRunner } from "./security/runner.ts";
import { getSecurityRuntime } from "./security/runtime.ts";
import type { ExecutionConstraints } from "./security/types.ts";
import { createMcpConnection, type HostMcpConnection } from "./mcp-client.ts";

export type SecurityCommandRequest = {
  executable: string;
  arguments?: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  capability?: ExecutionRequest["capability"];
  source?: ExecutionRequest["source"];
  operation?: string;
  resource?: string;
  resourceKind?: ExecutionRequest["resourceKind"];
  background?: boolean;
  sessionId?: string;
  taskId?: string;
  signal?: AbortSignal;
  constraints?: ExecutionConstraints;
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
import { replaceManagedResource, type ManagedResourceReplaceOptions, type ManagedResourceReplaceResult } from "./plugin-lifecycle-coordinator.ts";

export type PinoryHostApi = {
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
    startService: (options: BackgroundServiceStartOptions) => Promise<BackgroundServiceStartResult>;
    getServiceHandle: <T extends BackgroundServiceHandle = BackgroundServiceHandle>(options: {
      cwd: string;
      pluginId: string;
      serviceId: string;
    }) => T | undefined;
    stopServices: (options?: BackgroundServicesStopOptions) => Promise<void>;
    stopService: (options: BackgroundServiceStopOptions) => Promise<void>;
  };
  security: {
    enforceExecution: (request: Omit<ExecutionRequest, "projectDir"> & { projectDir?: string }) => Promise<void>;
    runCommand: (request: SecurityCommandRequest & { projectDir?: string }) => Promise<SecurityCommandResult>;
    startCommand: (request: SecurityCommandRequest & { projectDir?: string }) => Promise<SecurityCommandHandle>;
    connectMcp: (config: UiMcpServerConfig, options?: {
      projectDir?: string;
      sessionId?: string;
      taskId?: string;
      constraints?: ExecutionConstraints;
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
    registerNotifyHandler: (options: { cwd: string; pluginId: string; handler: ChannelNotifyHandler }) => () => void;
    unregisterNotifyHandler: (options: { cwd: string; pluginId: string }) => void;
    sendNotification: (request: ChannelNotifyRequest) => Promise<ChannelNotifyResult>;
    runTextReply: (options: ChannelTextReplyOptions) => Promise<string>;
    runReply: (options: ChannelTextReplyOptions) => Promise<ChannelReply>;
    runCompact: (options: ChannelControlOptions) => Promise<string>;
    resetSession: (options: ChannelControlOptions) => Promise<boolean>;
    shutdownReplyWorkers: (cwd?: string, workerEnv?: string) => void;
    getTurnContext: () => ChannelTurnContext | undefined;
    parseSlashCommand: (text: string) => ChannelSlashCommand | null;
  };
  plugins: {
    discoverResources: (options: { cwd: string; agentDir: string; includeDisabled?: boolean }) => PluginResource[];
    readManifest: (extensionPath: string) => UiPluginManifest;
    readConfigState: (projectDir: string, pluginId: string, manifest?: UiPluginManifest) => UiPluginConfigState;
    readEnableState: (cwd: string, agentDirPath: string, pluginId: string) => PluginEnableState;
    replaceResource: (options: Omit<ManagedResourceReplaceOptions, "projectDir"> & { projectDir?: string }) => Promise<ManagedResourceReplaceResult>;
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
  serviceId: string;  pinory: PinoryHostApi;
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
    apiId: string;    pinory: PinoryHostApi;
  };
};

export type PluginServerApiHandler = (request: PluginServerApiRequest) => JsonValue | Promise<JsonValue>;

export type PinoryHostApiRegistry = {
  get: (options: { pluginId: string; cwd?: string; extensionKind?: ExtensionKind }) => PinoryHostApi;
};

declare global {
  var __pinoryPluginHostApi: PinoryHostApiRegistry | undefined;
}


export function installPluginHostApi(): void {
  globalThis.__pinoryPluginHostApi = {
    get: createPluginHostApi
  };
}

export function createPluginHostApi(options: { pluginId: string; cwd?: string; extensionKind?: ExtensionKind }): PinoryHostApi {
  const cwd = options.cwd ?? process.cwd();
  const extensionKind = options.extensionKind ?? "plugin";
  const pluginResource = extensionKind === "plugin" ? [...discoverPluginResources({ cwd, agentDir, includeDisabled: true, tolerateInvalid: true })]
    .reverse().find(resource => { try { return readPluginManifest(resource.path).id === options.pluginId; } catch { return false; } }) : undefined;
  const appResource = extensionKind === "app" ? [...discoverAppResources(cwd, agentDir)].reverse().find(resource => resource.manifest.id === options.pluginId) : undefined;
  const pluginManifest = pluginResource ? readPluginManifest(pluginResource.path) : undefined;
  const appManifest = appResource?.manifest;
  const directoryAccess = pluginManifest?.directoryAccess ?? appManifest?.directoryAccess ?? "unrestricted";
  const extensionDataScopes = pluginManifest?.dataScopes ?? appManifest?.dataScopes;
  const extensionInstallationScope = pluginResource?.scope ?? appResource?.scope ?? "project";
  const authorizePluginExecution = (request: ExecutionRequest) => {
    const parent = currentSecurityContext();
    const chain = [...(parent?.chain ?? request.chain ?? [{ kind: "project" as const, id: request.projectDir }])];
    if (chain.at(-1)?.kind !== extensionKind || chain.at(-1)?.id !== options.pluginId) chain.push({ kind: extensionKind, id: options.pluginId });
    const attributed: ExecutionRequest = { ...request, chain, enabledPluginServiceStart: false,
      directoryAccess, extensionId: options.pluginId, extensionKind,
      extensionDataScopes, extensionInstallationScope };
    return parent ? withSecurityContext({ ...parent, chain }, () => authorizeExecutionAsync(attributed)) : authorizeExecutionAsync(attributed);
  };
  return {
    version: 1,
    pluginId: options.pluginId,
    cwd,
    agentDir,
    paths: {
      agentDir,
      globalModelsFile,
      resourceExtensionsDir
    },
    background: {
      startService: startBackgroundService,
      getServiceHandle: getBackgroundServiceHandle,
      stopServices: stopBackgroundServices,
      stopService: stopBackgroundService
    },
    security: {
      enforceExecution: async (request) => { await authorizePluginExecution({ ...request, projectDir: request.projectDir ?? cwd }); },
      runCommand: async (request) => {
        const projectDir = request.projectDir ?? cwd;
        const authorization = await authorizePluginExecution({
          projectDir,
          capability: request.capability ?? "command-execute",
          source: request.source ?? "plugin",
          operation: request.operation ?? "plugin.command",
          resourceKind: request.resourceKind ?? "command",
          resource: request.resource ?? request.executable,
          command: request.resource ?? request.executable,
          background: request.background,
          sessionId: request.sessionId,
          taskId: request.taskId,
          signal: request.signal,
          constraints: {
            ...request.constraints,
            ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
            ...(request.maxOutputBytes === undefined ? {} : { maxOutputBytes: request.maxOutputBytes }),
            cwd: request.cwd ?? projectDir,
            roots: request.constraints?.roots ?? [projectDir]
          }
        });
        return await new ExecutionRunner(getSecurityRuntime(projectDir).broker).run({
          executable: request.executable,
          arguments: request.arguments,
          cwd: request.cwd ?? projectDir,
          env: request.env,
          stdin: request.stdin,
          signal: request.signal,
          authorization,
          constraints: authorization.result.snapshot.effectiveConstraints
        });
      },
      startCommand: async (request) => {
        const projectDir = request.projectDir ?? cwd;
        const constraints = {
          ...request.constraints,
          ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
          ...(request.maxOutputBytes === undefined ? {} : { maxOutputBytes: request.maxOutputBytes }),
          cwd: request.cwd ?? projectDir,
          roots: request.constraints?.roots ?? [projectDir]
        };
        const authorization = await authorizePluginExecution({
          projectDir,
          capability: request.capability ?? "command-execute",
          source: request.source ?? "plugin",
          operation: request.operation ?? "plugin.command.start",
          resourceKind: request.resourceKind ?? "command",
          resource: request.resource ?? request.executable,
          command: request.resource ?? request.executable,
          background: request.background,
          sessionId: request.sessionId,
          taskId: request.taskId,
          signal: request.signal,
          constraints
        });
        const managed = await new ExecutionRunner(getSecurityRuntime(projectDir).broker).start({
          executable: request.executable,
          arguments: request.arguments,
          cwd: request.cwd ?? projectDir,
          env: request.env,
          stdin: request.stdin,
          signal: request.signal,
          authorization,
          constraints: authorization.result.snapshot.effectiveConstraints
        });
        return {
          pid: managed.processPid ?? managed.child.pid,
          stdin: managed.child.stdin,
          stdout: managed.child.stdout,
          stderr: managed.child.stderr,
          terminate: managed.terminate,
          cleanup: managed.cleanup
        };
      },
      connectMcp: async (config, options) => await createMcpConnection(config, undefined, {
        projectDir: options?.projectDir ?? cwd,
        sessionId: options?.sessionId,
        taskId: options?.taskId,
        constraints: options?.constraints
      })
    },
    browser: { call: async (name, args, callOptions) => {
      const { browserCall } = await import("./browser/service.ts");
      const context = currentSecurityContext();
      return browserCall(cwd, name, args, { pluginId: options.pluginId, sessionId: context?.sessionId, taskId: context?.taskId }, { signal: callOptions?.signal });
    } },
    channel: {
      dataDir: channelDataDir,
      readNotificationTarget: readChannelNotificationTarget,
      writeNotificationTarget: writeChannelNotificationTarget,
      claimMessage: claimMessageForProcessing,
      messageKey: channelMessageKey,
      appendRun: appendChannelRun,
      registerNotifyHandler: registerChannelNotifyHandler,
      unregisterNotifyHandler: unregisterChannelNotifyHandler,
      sendNotification: sendChannelNotification,
      runTextReply: runChannelTextReply,
      runReply: runChannelReply,
      runCompact: runChannelCompact,
      resetSession: resetChannelSession,
      shutdownReplyWorkers: shutdownChannelReplyWorkers,
      getTurnContext: getChannelTurnContext,
      parseSlashCommand: parseChannelSlashCommand
    },
    plugins: {
      discoverResources: discoverPluginResources,
      readManifest: readPluginManifest,
      readConfigState: readPluginConfigState,
      readEnableState: readPluginEnableState,
      replaceResource: (replaceOptions) => replaceManagedResource({
        ...replaceOptions,
        projectDir: replaceOptions.projectDir ?? cwd
      })
    },
    path: {
      key: pathKey,
      isSameOrInsideDirectory
    }
  };
}

installPluginHostApi();

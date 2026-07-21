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
import {
  readPluginConfigState,
  readPluginEnableState,
  readPluginManifest,
  type PluginEnableState
} from "./plugin-manifest.ts";
import type { JsonValue, UiPluginConfigState, UiPluginManifest } from "./types.ts";
import { replaceManagedResource, type ManagedResourceReplaceOptions, type ManagedResourceReplaceResult } from "./plugin-lifecycle-coordinator.ts";

export type PiAgentUIPluginHostApi = {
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
  serviceId: string;
  piagentui: PiAgentUIPluginHostApi;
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
    piagentui: PiAgentUIPluginHostApi;
  };
};

export type PluginServerApiHandler = (request: PluginServerApiRequest) => JsonValue | Promise<JsonValue>;

export type PiAgentUIPluginHostApiRegistry = {
  get: (options: { pluginId: string; cwd?: string }) => PiAgentUIPluginHostApi;
};

declare global {
  var __piAgentUiPluginHostApi: PiAgentUIPluginHostApiRegistry | undefined;
}

export function installPluginHostApi(): void {
  globalThis.__piAgentUiPluginHostApi = {
    get: createPluginHostApi
  };
}

export function createPluginHostApi(options: { pluginId: string; cwd?: string }): PiAgentUIPluginHostApi {
  const cwd = options.cwd ?? process.cwd();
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

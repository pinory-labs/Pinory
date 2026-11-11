/** Shared extension SDK: App and plugin runtimes use the same host registry. */
export type * from "./platform-contract.ts";
export type * from "./background-contract.ts";
export { withExtensionLock } from "./extension-lock.ts";
export { readLayeredExtensionSettings, writeLayeredExtensionSettings } from "./layered-settings.ts";
export type { AgentRequestOptions, AgentStartOptions, AgentSessionTarget, AgentWork, AgentToolCall, AgentWorkProgress } from "./agent-contract.ts";
export type {
  PinoryHostApi, ExtensionProjectServiceStartRequest, ExtensionProjectServiceStopRequest,
  ExtensionServerApiRequest, SecurityCommandRequest, SecurityCommandResult, SecurityCommandHandle
} from "./host-api-contract.ts";
export type { JsonValue, UiExtensionManifest, UiExtensionConfigState, UiMcpServerConfig } from "./host-api-contract.ts";
export type { ExecutionRequest as SecurityExecutionRequest } from "./host-api-contract.ts";
export type { BackgroundServiceHandle, BackgroundServiceStartOptions, BackgroundServiceStopReason } from "./host-api-contract.ts";
export type {
  ChannelRunRecord, ChannelNotificationTarget, ChannelNotifyDelivery, ChannelNotifyResult,
  ChannelAttachment, ChannelNotifyRequest, ChannelSlashCommandName, ChannelSlashCommand,
  ChannelTextReplyOptions, ChannelReply, ChannelControlOptions
} from "./host-api-contract.ts";
export type { PluginResource } from "./host-api-contract.ts";
export type { PluginTransactionPhase } from "./host-api-contract.ts";
import type { PinoryHostApi } from "./host-api-contract.ts";

export function getPinoryHostApi(extensionId: string, cwd?: string, extensionKind: "app" | "plugin" = "plugin"): PinoryHostApi {
  const registry = globalThis.__pinoryExtensionHostApi;
  if (!registry) throw new Error("Pinory extension host API is not available");
  return registry.get({ extensionId, cwd, extensionKind });
}
export type { FileSource, FileSourceCapabilities, FileSourceRequest, FileSourceEntry, FileSourceProvider } from "./file-source-contract.ts";

declare global {
  var __pinoryExtensionHostApi: import('./host-api-contract.ts').PinoryHostApiRegistry | undefined;
}

export type * from "./file-source-management.ts";

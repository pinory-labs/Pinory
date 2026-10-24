/** Shared extension SDK: App and plugin runtimes use the same host registry. */
export type * from "./platform-contract.ts";
export type * from "./background-contract.ts";
export { withExtensionLock } from "./extension-lock.ts";
export { readLayeredExtensionSettings, writeLayeredExtensionSettings } from "./layered-settings.ts";
export type { AgentRequestOptions, AgentStartOptions, AgentSessionTarget, AgentWork, AgentToolCall, AgentWorkProgress } from "./agent-contract.ts";
export type {
  PinoryHostApi, ExtensionProjectServiceStartRequest, ExtensionProjectServiceStopRequest,
  ExtensionServerApiRequest, SecurityCommandRequest, SecurityCommandResult, SecurityCommandHandle
} from "../../app/core/extension-host-api.ts";
export type { JsonValue, UiExtensionManifest, UiExtensionConfigState, UiMcpServerConfig } from "../../app/core/types.ts";
export type { ExecutionRequest as SecurityExecutionRequest } from "../../app/core/execution-policy.ts";
export type { BackgroundServiceHandle, BackgroundServiceStartOptions, BackgroundServiceStopReason } from "../../app/core/background-service-host.ts";
export type {
  ChannelRunRecord, ChannelNotificationTarget, ChannelNotifyDelivery, ChannelNotifyResult,
  ChannelAttachment, ChannelNotifyRequest, ChannelSlashCommandName, ChannelSlashCommand,
  ChannelTextReplyOptions, ChannelReply, ChannelControlOptions
} from "../../app/core/channel/index.ts";
export type { PluginResource } from "../../app/core/plugin-discovery.ts";
export type { PluginTransactionPhase } from "../../app/core/plugin-transaction.ts";
export type { ManagedResourceReplaceResult } from "../../app/core/extension-lifecycle-coordinator.ts";
import type { PinoryHostApi } from "../../app/core/extension-host-api.ts";

export function getPinoryHostApi(extensionId: string, cwd?: string, extensionKind: "app" | "plugin" = "plugin"): PinoryHostApi {
  const registry = globalThis.__pinoryExtensionHostApi;
  if (!registry) throw new Error("Pinory extension host API is not available");
  return registry.get({ extensionId, cwd, extensionKind });
}

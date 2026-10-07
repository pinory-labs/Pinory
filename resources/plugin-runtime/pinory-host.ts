/** Plugin SDK: types come from the host contract, and runtime access uses one registry. */
export type {
  PinoryHostApi, PluginProjectServiceStartRequest, PluginProjectServiceStopRequest,
  PluginServerApiRequest, SecurityCommandRequest, SecurityCommandResult, SecurityCommandHandle
} from "../../app/core/plugin-host-api.ts";
export type { JsonValue, UiPluginManifest, UiPluginConfigState, UiMcpServerConfig } from "../../app/core/types.ts";
export type { ExecutionRequest as SecurityExecutionRequest } from "../../app/core/execution-policy.ts";
export type { BackgroundServiceHandle, BackgroundServiceStartOptions, BackgroundServiceStopReason } from "../../app/core/background-service-host.ts";
export type {
  ChannelRunRecord, ChannelNotificationTarget, ChannelNotifyDelivery, ChannelNotifyResult,
  ChannelAttachment, ChannelNotifyRequest, ChannelSlashCommandName, ChannelSlashCommand,
  ChannelTextReplyOptions, ChannelReply, ChannelControlOptions
} from "../../app/core/channel/index.ts";
export type { PluginResource } from "../../app/core/plugin-discovery.ts";
export type { PluginTransactionPhase } from "../../app/core/plugin-transaction.ts";
export type { ManagedResourceReplaceResult } from "../../app/core/plugin-lifecycle-coordinator.ts";
import type { PinoryHostApi } from "../../app/core/plugin-host-api.ts";

export function getPinoryHostApi(pluginId: string, cwd?: string, extensionKind: "app" | "plugin" = "plugin"): PinoryHostApi {
  const registry = globalThis.__pinoryPluginHostApi;
  if (!registry) throw new Error("Pinory plugin host API is not available");
  return registry.get({ pluginId, cwd, extensionKind });
}

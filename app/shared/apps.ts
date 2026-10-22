import type { ExtensionDataScope, ExtensionInstallationScope } from "./extension-scope.ts";
import type { ExtensionConfigDeclaration, ExtensionConfigState } from "./extension-config.ts";
import type { UiExtensionManifest } from "../core/types.ts";
export type AppPresentation = {
  layout?: "safe" | "immersive";
  mobile?: "workspace" | "mobile-immersive";
  preferredOrientation?: "any" | "portrait" | "landscape";
  browserFullscreen?: "never" | "optional";
};
export type AppRuntimeCapability = "viewport" | "pauseResume";
export type AppRuntimeDeclaration = {
  contractVersion: "1.0";
  preferred: "web"[];
  minimum: "web";
  requiredCapabilities: AppRuntimeCapability[];
};
export type AppDeclaration = {
  /** Omit for existing MCP Apps. Page mode needs no MCP server. */
  connection?: "mcp" | "page";
  /** Opt in only when entry is the complete static UI, without resource metadata. */
  uiSource?: "entry" | "resource";
  /** Relative to the HTML entry directory. */
  iconAsset?: string;
  hostCapabilities?: { required?: import("../../resources/extension-runtime/platform-contract.ts").PlatformCapability[]; optional?: import("../../resources/extension-runtime/platform-contract.ts").PlatformCapability[] };
  id: string; label: string; icon?: "app" | "folder" | "document" | "code" | "image" | "chart";
  entry: string; server: string; resourceUri: string; instanceScope: "project" | "global"; acceptsFiles?: boolean;
  dataScopes?: ExtensionDataScope[]; presentation?: AppPresentation; runtime?: AppRuntimeDeclaration;
};
export type AppManifest = Omit<UiExtensionManifest, "name" | "format"> & {
  name: string; format: "app"; apps: AppDeclaration[];
};
export type AppDefinition = AppDeclaration & ExtensionConfigDeclaration & {
  key: string; packageId: string; packageName: string; packageVersion?: string; description?: string;
  skills: string[]; config: ExtensionConfigState; uiPanels: UiExtensionManifest["uiPanels"];
  installationScope: ExtensionInstallationScope; enabled: boolean; globalEnabled: boolean; projectEnabled: boolean;
  globalConfigured: boolean; projectConfigured: boolean; available: boolean; error?: string;
};
export type AppNavigation = Record<string, unknown> & { revision?: number };
export type AppFileDelivery = { handoffId: string; signal: AbortSignal; complete: (error?: Error) => void };
export type AppWorkspaceTab = { id: string; definition: AppDefinition; connection?: AppConnection; viewRevision?: number; navigation?: AppNavigation; fileDeliveries?: AppFileDelivery[]; mobileDisplayMode?: "inline" | "fullscreen"; unavailable?: boolean; operationError?: string; transition?: "refresh" | "reload" };
export type AppConnection = { token: string; instanceId: string; revision?: string; resumeToken?: string; definition: AppDefinition; sourceUrl: string; assetUrl: string;
  startup?: { capabilities: import("../../resources/extension-runtime/platform-contract.ts").PlatformCapabilities; html?: string } };
export type AppNotification = { method: string; params?: Record<string, unknown> };
export type AppHostEvent = { type: "invalidated" } | { type: "notification"; notification: AppNotification }
  | { type: "ui-call"; requestId: string; name: string; arguments: Record<string, unknown> }
  | { type: "agent-work"; work: Record<string, unknown> };
export type AppFileHandoffOpen = { targetKey: string; handoffId: string };
export type AppShareTarget = Pick<AppDefinition, "key" | "label" | "icon">;
export type AppSharePrompt = {
  requestId: string;
  sourceKey: string;
  file: { name: string; mimeType: string; size?: number };
  targets: AppShareTarget[];
  resolve: (targetKey: string | null) => void;
};

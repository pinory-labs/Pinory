import type { ExtensionDataScope, ExtensionInstallationScope } from "./extension-scope.ts";
import type { DependencyPreparation } from "./extension-runtime.ts";
import type { ExtensionConfigDeclaration, ExtensionConfigState } from "./extension-config.ts";
import type { UiExtensionManifest } from "../core/types.ts";
import type { AppRuntimeDeclaration } from "../../resources/extension-runtime/app-runtime-contract.ts";
import type { AppIconName } from "./app-icons.ts";
export type { AppRuntimeCapability, AppRuntimeCapabilityState, AppRuntimeDeclaration, AppRuntimeReasonCode, AppRuntimeSnapshot } from "../../resources/extension-runtime/app-runtime-contract.ts";
export type AppPresentation = {
  layout?: "safe" | "immersive";
  mobile?: "workspace" | "mobile-immersive";
  preferredOrientation?: "any" | "portrait" | "landscape";
  browserFullscreen?: "never" | "optional";
};
export type AppDeclaration = {
  displayLocales?: import("./extension-display.ts").DisplayLocales;
  /** Omit for existing MCP Apps. Page mode needs no MCP server. */
  connection?: "mcp" | "page";
  /** Opt in only when entry is the complete static UI, without resource metadata. */
  uiSource?: "entry" | "resource";
  /** Relative to the HTML entry directory. */
  iconAsset?: string;
  hostCapabilities?: { required?: import("../../resources/extension-runtime/platform-contract.ts").PlatformCapability[]; optional?: import("../../resources/extension-runtime/platform-contract.ts").PlatformCapability[] };
  id: string; label: string;
  entry: string; server: string; resourceUri: string; instanceScope: "project" | "global"; acceptsFiles?: boolean;
  /** Reference viewers navigate to an existing server path instead of importing a copy. */
  fileOpenMode?: "copy" | "reference";
  fileTypes?: string[];
  preview?: import("../../resources/extension-runtime/document-preview.ts").DocumentPreviewDeclaration<AppIconName>;
  dataScopes?: ExtensionDataScope[]; presentation?: AppPresentation; runtime?: AppRuntimeDeclaration;
};
export type AppManifest = Omit<UiExtensionManifest, "name" | "format"> & {
  name: string; format: "app"; apps: AppDeclaration[];
  browserProvider?: { version: 1; view: string; entry?: string };
};
export type AppDefinition = AppDeclaration & ExtensionConfigDeclaration & {
  languages?: string[];
  iconRevision?: string;
  mcpServerNames?: string[];
  toolDisplayLocales?: Record<string, import("./extension-display.ts").DisplayLocales>;
  packageDisplayLocales?: import("./extension-display.ts").DisplayLocales;
  key: string; packageId: string; packageName: string; packageVersion?: string; description?: string;
  displayPath: string;
  skills: string[]; config: ExtensionConfigState; uiPanels: UiExtensionManifest["uiPanels"];
  installationScope: ExtensionInstallationScope; enabled: boolean; globalEnabled: boolean; projectEnabled: boolean;
  globalConfigured: boolean; projectConfigured: boolean; available: boolean; error?: string; compatibilityError?: string;
  hasBackgroundServices?: boolean; globalBackgroundEnabled?: boolean; projectBackgroundEnabled?: boolean; projectBackgroundConfigured?: boolean;
};
export type AppNavigation = Record<string, unknown> & { revision?: number };
export type AppFileDelivery = { handoffId: string; document?: { path: string; type: "file" | "folder"; fragment?: string; line?: number }; signal: AbortSignal; complete: (error?: Error) => void };
export type AppWorkspaceTab = { id: string; definition: AppDefinition; connection?: AppConnection; viewRevision?: number; uiReady?: boolean; startupError?: string; navigation?: AppNavigation; fileDeliveries?: AppFileDelivery[]; mobileDisplayMode?: "inline" | "fullscreen"; unavailable?: boolean; operationError?: string; transition?: "refresh" | "reload"; discardOnReload?: boolean };
export type AppConnection = { token: string; instanceId: string; revision?: string; resumeToken?: string; definition: AppDefinition; sourceUrl: string; assetUrl: string;
  startup?: { capabilities: import("../../resources/extension-runtime/platform-contract.ts").PlatformCapabilities; html?: string } };
export type AppNotification = { method: string; params?: Record<string, unknown> };
export type AppHostEvent = { type: "invalidated" } | { type: "notification"; notification: AppNotification }
  | { type: "dependency-preparation"; preparation?: DependencyPreparation }
  | { type: "ui-call"; requestId: string; name: string; arguments: Record<string, unknown> }
  | { type: "agent-work"; work: Record<string, unknown> };
export type AppFileHandoffOpen = { targetKey: string; handoffId: string };
export type AppShareTarget = Pick<AppDefinition, "key" | "label">;
export type AppDocumentOpen = { path: string; name: string; mimeType: string; size: number; type: "file" | "folder"; associationType: string; defaultKey?: string; targets: AppShareTarget[]; fragment?: string; line?: number; chooseApp?: boolean; intent?: "open" | "preview"; siteEntry?: string; sourceConnection?: string; placement?: import("../../resources/extension-runtime/document-preview.ts").PreviewPlacement };
export type AppSharePrompt = {
  title?: string;
  downloadUrl?: string;
  preview?: () => void;
  remember?: boolean;
  onRemember?: (targetKey: string) => void;
  requestId: string;
  sourceKey: string;
  file: { name: string; mimeType: string; size?: number };
  targets: AppShareTarget[];
  resolve: (targetKey: string | null) => void;
};

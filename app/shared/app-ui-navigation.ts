import type { AppOpenTarget } from "../../resources/extension-runtime/platform-contract.ts";

// Unversioned workspaces only understand open and ordinary close. V2 still prompts on reload.
export const appUiNavigationVersion = "3";
export const appUiNavigationPreviousVersion = "2";
export const appUiNavigationVersionQuery = "appUiVersion";

/** Ephemeral foreground request. Never included in conversation replay or model prompts. */
export type AppUiOpenEvent = {
  type: "app_ui_open";
  requestId: string;
  sessionId: string;
  agentId: string;
  expiresAt: number;
  target: AppOpenTarget;
};
export type AppUiOpenReceipt = { status: "ready"; instanceId: string; packageId: string; viewId: string };
export type AppUiViewTarget = Pick<AppOpenTarget, "projectId" | "packageId" | "viewId">;
type AppUiViewEvent = Omit<AppUiOpenEvent, "type" | "target"> & { target: AppUiViewTarget };
export type AppUiStatusEvent = AppUiViewEvent & { type: "app_ui_status" };
export type AppUiReloadEvent = AppUiViewEvent & { type: "app_ui_reload" };
export type AppUiReloadOrigin = Pick<AppUiReloadEvent, "requestId" | "sessionId" | "agentId"> & { clientId: string };
const appUiViewStatuses = ["closed", "starting", "ready", "refreshing", "reloading", "reload_required", "failed"] as const;
export type AppUiViewState = { status: typeof appUiViewStatuses[number]; dirty: boolean; busy: boolean };
export function isAppUiViewState(value: unknown): value is AppUiViewState {
  if (!value || typeof value !== "object") return false;
  const { status, dirty, busy } = value as AppUiViewState;
  return (appUiViewStatuses as readonly unknown[]).includes(status) && typeof dirty === "boolean" && typeof busy === "boolean";
}
const appUiReloadStatuses = ["not_open", "confirmation_required", "busy"] as const;
export type AppUiReloadStatus = typeof appUiReloadStatuses[number];
export function isAppUiReloadStatus(value: unknown): value is AppUiReloadStatus {
  return (appUiReloadStatuses as readonly unknown[]).includes(value);
}
export type AppUiReloadResult = { instanceId: string } | { status: AppUiReloadStatus };
type AppUiReceiptTarget = { packageId: string; viewId: string };
export type AppUiStatusReceipt = AppUiViewState & AppUiReceiptTarget;
export type AppUiReloadReceipt = AppUiOpenReceipt | ({ status: AppUiReloadStatus } & AppUiReceiptTarget);
export const appUiCloseModes = ["normal", "save", "discard"] as const;
export type AppUiCloseMode = typeof appUiCloseModes[number];
export const appUiCloseStatuses = ["closed", "already_closed", "confirmation_required", "save_unsupported", "save_failed",
  "conflict", "needs_save_as", "cancelled", "draft_changed", "view_changed", "busy"] as const;
export type AppUiCloseStatus = typeof appUiCloseStatuses[number];
export function isAppUiCloseStatus(value: unknown): value is AppUiCloseStatus {
  return (appUiCloseStatuses as readonly unknown[]).includes(value);
}
export const appUiDiscardIntentHeader = "x-pinory-app-discard-intent";
export const appUiDiscardIntentMs = 120_000;
export function isAppUiDiscardIntentId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
}
export type AppUiCloseOptions = { mode?: AppUiCloseMode; discardIntentId?: string };
export type AppUiCloseEvent = AppUiViewEvent & { type: "app_ui_close" } & AppUiCloseOptions;
export type AppUiCloseReceipt = { status: AppUiCloseStatus; packageId: string; viewId: string };
export type AppUiNavigationReceipt = AppUiOpenReceipt | AppUiCloseReceipt | AppUiStatusReceipt | AppUiReloadReceipt;
export type AppUiNavigationReply = { requestId: string; instanceId?: string; status?: AppUiCloseStatus | AppUiReloadStatus; view?: AppUiViewState; error?: string };
export type AppUiRequestEvent = AppUiOpenEvent | AppUiCloseEvent | AppUiStatusEvent | AppUiReloadEvent;
export type AppUiCancelEvent = Pick<AppUiOpenEvent, "requestId" | "sessionId" | "agentId"> & { type: "app_ui_cancel" };
export type AppUiNavigationEvent = AppUiRequestEvent | AppUiCancelEvent;
export function isAppUiNavigationEventType(value: unknown): value is AppUiNavigationEvent["type"] {
  return value === "app_ui_open" || value === "app_ui_close" || value === "app_ui_status" || value === "app_ui_reload" || value === "app_ui_cancel";
}

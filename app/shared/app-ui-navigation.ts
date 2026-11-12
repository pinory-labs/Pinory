import type { AppOpenTarget } from "../../resources/extension-runtime/platform-contract.ts";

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
export type AppUiCloseStatus = "closed" | "already_closed" | "confirmation_required";
export type AppUiCloseEvent = Omit<AppUiOpenEvent, "type" | "target"> & {
  type: "app_ui_close";
  target: Pick<AppOpenTarget, "projectId" | "packageId" | "viewId">;
};
export type AppUiCloseReceipt = { status: AppUiCloseStatus; packageId: string; viewId: string };
export type AppUiNavigationReceipt = AppUiOpenReceipt | AppUiCloseReceipt;
export type AppUiNavigationReply = { requestId: string; instanceId?: string; status?: AppUiCloseStatus; error?: string };
export type AppUiRequestEvent = AppUiOpenEvent | AppUiCloseEvent;
export type AppUiCancelEvent = Pick<AppUiOpenEvent, "requestId" | "sessionId" | "agentId"> & { type: "app_ui_cancel" };
export type AppUiNavigationEvent = AppUiRequestEvent | AppUiCancelEvent;

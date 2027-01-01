import type { App } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import { defaultAppCallTimeoutMs } from "./app-operation.ts";

export const appDraftStateMethod = "pinory/notifications/draft";
export const appDraftPrepareMethod = "pinory/prepare-close";
export const appDraftReleaseMethod = "pinory/notifications/release-close";
const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const appDraftStateSchema = z.object({ revision: revisionSchema, dirty: z.boolean() });
const requestIdSchema = z.string().min(1).max(80);
const appDraftPrepareSchema = z.object({
  requestId: requestIdSchema, revision: revisionSchema, mode: z.enum(["save", "discard"]), expiresAt: z.number().int(),
});
const appDraftReleaseSchema = z.object({ requestId: requestIdSchema });
export const appDraftCloseReplySchema = z.object({
  status: z.enum(["ready", "save_unsupported", "save_failed", "conflict", "needs_save_as", "cancelled", "draft_changed", "busy"]),
});
export type AppDraftState = z.infer<typeof appDraftStateSchema>;
export type AppDraftCloseRequest = z.infer<typeof appDraftPrepareSchema>;
export type AppDraftCloseStatus = z.infer<typeof appDraftCloseReplySchema>["status"];
export type AppDraftSaveStatus = "saved" | "save_failed" | "conflict" | "needs_save_as" | "cancelled" | "busy";
export type AppDraftOptions = {
  /** Increase the revision on every edit or document change, not when saving that same revision. */
  read: () => AppDraftState;
  /** Save to the existing destination only. Never discard or open a destination picker here. */
  save?: (request: { revision: number; signal: AbortSignal }) => AppDraftSaveStatus | Promise<AppDraftSaveStatus>;
  /** Synchronously prevent both UI and programmatic mutations until released or the view unmounts. */
  freeze: (frozen: boolean) => void;
};

/** The App owns both its draft and the short reservation between approval and actual removal. */
export function bindAppDraft(app: App, options: AppDraftOptions) {
  let disposed = false;
  let pending: { id: string; controller: AbortController } | undefined;
  let reservation: { id: string; timer: ReturnType<typeof setTimeout> } | undefined;
  const release = (id: string) => {
    if (pending?.id === id) pending.controller.abort();
    if (reservation?.id !== id) return;
    clearTimeout(reservation.timer);
    reservation = undefined;
    options.freeze(false);
  };
  const publish = async () => {
    if (!disposed) await app.notification({ method: appDraftStateMethod, params: appDraftStateSchema.parse(options.read()) });
  };
  app.setNotificationHandler(appDraftReleaseMethod, { params: appDraftReleaseSchema }, ({ requestId }) => release(requestId));
  app.setRequestHandler(appDraftPrepareMethod, { params: appDraftPrepareSchema }, async (request, extra): Promise<{ status: AppDraftCloseStatus }> => {
    const { requestId, mode, revision, expiresAt } = request;
    if (pending || reservation) return { status: "busy" };
    const controller = new AbortController();
    const signal = AbortSignal.any([extra.mcpReq.signal, controller.signal]);
    const current = () => !disposed && !signal.aborted && Date.now() < expiresAt;
    if (!current()) return { status: "cancelled" };
    const before = options.read();
    if (before.revision !== revision) return { status: "draft_changed" };
    pending = { id: requestId, controller };
    try {
      if (mode === "save" && before.dirty) {
        if (!options.save) return { status: "save_unsupported" };
        const result = await options.save({ revision, signal });
        if (result !== "saved") return { status: result };
      }
      if (!current()) return { status: "cancelled" };
      const after = options.read();
      if (after.revision !== revision) return { status: "draft_changed" };
      if (mode === "save" && after.dirty) return { status: "save_failed" };
      const remaining = Math.min(defaultAppCallTimeoutMs, expiresAt - Date.now());
      if (remaining <= 0) return { status: "cancelled" };
      reservation = { id: requestId, timer: setTimeout(() => release(requestId), remaining) };
      options.freeze(true);
      await publish();
      if (!current() || reservation?.id !== requestId) { release(requestId); return { status: "cancelled" }; }
      const frozen = options.read();
      if (frozen.revision !== revision || mode === "save" && frozen.dirty) { release(requestId); return { status: "draft_changed" }; }
      return { status: "ready" };
    } catch {
      const status = current() ? "save_failed" : "cancelled";
      release(requestId);
      return { status };
    } finally { pending = undefined; }
  });
  return { publish, dispose: () => {
    disposed = true;
    if (pending) release(pending.id);
    if (reservation) release(reservation.id);
  } };
}

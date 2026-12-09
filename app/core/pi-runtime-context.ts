import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { projectPiSessionState } from "../../resources/extension-runtime/pi-session-state.ts";

export function readPiContextRequest(value: unknown) {
  const input = value as { callId?: unknown; operation?: unknown; args?: unknown } | null;
  if (typeof input?.callId !== "string" || input.callId.length > 64 ||
    typeof input.operation !== "string" || input.operation.length > 64 ||
    !Array.isArray(input.args) || input.args.length > 2)
    throw new Error("Invalid Pi context request");
  return { callId: input.callId, operation: input.operation, args: input.args as unknown[] };
}

/** Dispatch the same validated Pi operations within the caller's bound context.
 * The backend supplies its session authorization and interactive UI policy. */
export async function invokePiContextOperation(ctx: ExtensionContext | ExtensionCommandContext,
  operation: string, args: unknown[], options: {
    signal?: AbortSignal;
    ui: boolean;
    authorizeSession: () => void | Promise<void>;
  }) {
  options.signal?.throwIfAborted();
  if (operation === "session.state" && args.length === 1) {
    await options.authorizeSession();
    options.signal?.throwIfAborted();
    return projectPiSessionState(ctx, args[0]);
  }
  const [value, detail] = args;
  if (operation === "ui.notify" && args.length <= 2 && typeof value === "string" && value.length <= 8192
    && (detail == null || detail === "info" || detail === "warning" || detail === "error")) {
    if (options.ui) ctx.ui.notify(value, detail ?? undefined);
    return;
  }
  if (operation === "ui.setStatus" && args.length <= 2 && typeof value === "string" && value.length <= 128
    && (detail == null || typeof detail === "string" && detail.length <= 8192)) {
    if (options.ui) ctx.ui.setStatus(value, detail ?? undefined);
    return;
  }
  if (operation === "waitForIdle" && options.ui && !args.length && "waitForIdle" in ctx) return ctx.waitForIdle();
  throw new Error("Pi context operation is unavailable or invalid: " + operation);
}

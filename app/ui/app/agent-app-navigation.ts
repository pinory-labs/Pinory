import { currentInterfaceText } from "./interface-messages.ts";
import type { AppUiRequestEvent, AppUiNavigationReply, AppUiCloseStatus } from "../../shared/app-ui-navigation.ts";
import type { AppOpenTarget } from "../../../resources/extension-runtime/platform-contract.ts";
import { defaultAppCallTimeoutMs } from "../../../resources/extension-runtime/app-operation.ts";

/** A single workspace's ephemeral navigation. Cancels waits on conversation/window changes. */
export class AgentAppNavigation {
  private active = new Map<string, AbortController>();
  private seen = new Set<string>();
  constructor(privateOptions: {
    open: (target: AppOpenTarget, signal: AbortSignal) => Promise<string>;
    close: (target: AppOpenTarget, signal: AbortSignal) => Promise<AppUiCloseStatus>;
    reply: (value: AppUiNavigationReply, event: AppUiRequestEvent) => Promise<void>;
  }) { this.options = privateOptions; }
  private options: { open: (target: AppOpenTarget, signal: AbortSignal) => Promise<string>;
    close: (target: AppOpenTarget, signal: AbortSignal) => Promise<AppUiCloseStatus>;
    reply: (value: AppUiNavigationReply, event: AppUiRequestEvent) => Promise<void> };
  handle = async (event: AppUiRequestEvent) => {
    if (this.seen.has(event.requestId)) return;
    this.seen.add(event.requestId);
    if (this.seen.size > 64) this.seen.delete(this.seen.values().next().value!);
    const controller = new AbortController();
    this.active.set(event.requestId, controller);
    const timeout = setTimeout(() => controller.abort(), Math.max(0, Math.min(defaultAppCallTimeoutMs, event.expiresAt - Date.now())));
    let reply: AppUiNavigationReply;
    try {
      if (event.expiresAt <= Date.now()) throw new Error(currentInterfaceText()("appRequestExpired"));
      const result = event.type === "app_ui_close"
        ? { status: await this.options.close(event.target, controller.signal) }
        : { instanceId: await this.options.open(event.target, controller.signal) };
      controller.signal.throwIfAborted();
      reply = { requestId: event.requestId, ...result };
    } catch (error) { reply = { requestId: event.requestId, error: error instanceof Error ? error.message : String(error) }; }
    finally { clearTimeout(timeout); this.active.delete(event.requestId); }
    try { await this.options.reply(reply, event); } catch { /* Disconnected/revoked source cannot accept a receipt. Never repeat navigation. */ }
  };
  cancelRequest = (requestId: string) => { this.active.get(requestId)?.abort(); };
  cancel = () => { for (const controller of this.active.values()) controller.abort(); };
}

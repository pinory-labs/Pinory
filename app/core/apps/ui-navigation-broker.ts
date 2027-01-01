import { randomUUID } from "node:crypto";
import { defaultAppCallTimeoutMs } from "../../../resources/extension-runtime/app-operation.ts";
import type { AppOpenTarget } from "../../../resources/extension-runtime/platform-contract.ts";
import { appUiNavigationPreviousVersion, appUiNavigationVersion, isAppUiCloseStatus, isAppUiReloadStatus, isAppUiViewState, type AppUiCloseOptions, type AppUiNavigationEvent,
  type AppUiNavigationReceipt, type AppUiNavigationReply, type AppUiOpenReceipt, type AppUiCloseReceipt,
  type AppUiStatusReceipt, type AppUiReloadReceipt, type AppUiViewTarget } from "../../shared/app-ui-navigation.ts";

export type AppUiScope = {
  instanceId: string; userId: string; ownerSessionId: string;
  projectId: string; agentId: string; sessionId: string; clientId: string;
};
type Client = { scope: AppUiScope; send: (event: AppUiNavigationEvent) => void; pending: Map<string, Pending>; version: string | null };
type Action = "open" | "close" | "status" | "reload";
type Pending = { id: string; key: string; action: Action; target: AppOpenTarget; expiresAt: number; promise: Promise<AppUiNavigationReceipt>;
  reloadClaimed?: boolean; finish: (error?: Error, result?: AppUiNavigationReceipt) => void };
const scopeKey = (scope: AppUiScope) => JSON.stringify([scope.instanceId, scope.userId, scope.ownerSessionId,
  scope.projectId, scope.agentId, scope.sessionId, scope.clientId]);

/** Live SSE subscriptions own all state. No replay, polling or durable foreground queue. */
export class AppUiNavigationBroker {
  private clients = new Map<string, Client>();
  private connecting = new Map<string, Set<() => void>>();
  /** A new conversation's HTTP command may beat its SSE handshake. Only UI calls wait. */
  waitForClient(scope: AppUiScope, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const key = scopeKey(scope);
    if (this.clients.has(key)) return Promise.resolve();
    if (this.connecting.size >= 128) return Promise.reject(new Error("等待连接的界面请求过多"));
    return new Promise((resolve, reject) => {
      const waiting = this.connecting.get(key) ?? new Set<() => void>();
      const finish = (error?: Error) => {
        clearTimeout(timer); signal?.removeEventListener("abort", abort);
        waiting.delete(connected); if (!waiting.size) this.connecting.delete(key);
        if (error) reject(error); else resolve();
      };
      const connected = () => finish();
      const abort = () => finish(new Error("App 界面请求已取消"));
      const timer = setTimeout(() => finish(new Error("发起请求的界面未连接；未操作 App")), 5_000);
      waiting.add(connected); this.connecting.set(key, waiting);
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  register(scope: AppUiScope, send: Client["send"], version: Client["version"] = null): () => void {
    const key = scopeKey(scope), previous = this.clients.get(key);
    if (previous) this.disconnect(previous);
    const client: Client = { scope, send, pending: new Map(), version };
    this.clients.set(key, client);
    for (const connected of this.connecting.get(key) ?? []) connected();
    return () => { if (this.clients.get(key) === client) this.clients.delete(key); this.disconnect(client); };
  }
  private disconnect(client: Client) {
    for (const pending of client.pending.values()) pending.finish(new Error("发起请求的界面已断开；未确认 App 界面操作结果"));
  }
  open(scope: AppUiScope, target: AppOpenTarget, signal?: AbortSignal, timeoutMs = defaultAppCallTimeoutMs): Promise<AppUiOpenReceipt> {
    return this.request(scope, "open", target, signal, timeoutMs) as Promise<AppUiOpenReceipt>;
  }
  close(scope: AppUiScope, target: AppOpenTarget, signal?: AbortSignal, timeoutMs = defaultAppCallTimeoutMs, options?: AppUiCloseOptions): Promise<AppUiCloseReceipt> {
    return this.request(scope, "close", target, signal, timeoutMs, options) as Promise<AppUiCloseReceipt>;
  }
  status(scope: AppUiScope, target: AppUiViewTarget, signal?: AbortSignal): Promise<AppUiStatusReceipt> {
    return this.request(scope, "status", target, signal, 5_000) as Promise<AppUiStatusReceipt>;
  }
  reload(scope: AppUiScope, target: AppUiViewTarget, signal?: AbortSignal): Promise<AppUiReloadReceipt> {
    return this.request(scope, "reload", target, signal, defaultAppCallTimeoutMs) as Promise<AppUiReloadReceipt>;
  }
  claimReload(scope: AppUiScope, requestId: string, target: AppUiViewTarget): boolean {
    const pending = this.clients.get(scopeKey(scope))?.pending.get(requestId);
    if (pending?.action !== "reload" || pending.reloadClaimed || Date.now() >= pending.expiresAt || pending.target.projectId !== target.projectId
      || pending.target.packageId !== target.packageId || pending.target.viewId !== target.viewId) return false;
    pending.reloadClaimed = true;
    return true;
  }
  private request(scope: AppUiScope, action: Action, target: AppOpenTarget, signal: AbortSignal | undefined, timeoutMs: number, options?: AppUiCloseOptions): Promise<AppUiNavigationReceipt> {
    signal?.throwIfAborted();
    const client = this.clients.get(scopeKey(scope));
    if (!client) return Promise.reject(new Error("没有可用的发起请求界面；后台工具可继续使用，未操作 App"));
    const legacyAction = action === "open" || action === "close" && (options?.mode ?? "normal") === "normal";
    const supported = client.version === appUiNavigationVersion
      || client.version === appUiNavigationPreviousVersion && action !== "reload"
      || client.version === null && legacyAction;
    if (!supported) {
      return Promise.reject(new Error("当前 Pinory 网页不支持此 App 界面操作；未操作 App。请先保存修改，刷新 Pinory 网页后再试。"));
    }
    const key = JSON.stringify([action, target, options?.mode ?? "normal", options?.discardIntentId]);
    const existing = [...client.pending.values()].find(item => item.key === key);
    if (existing) return existing.promise;
    if (client.pending.size >= 8) return Promise.reject(new Error("界面操作请求过多，请等待当前请求结束"));
    const id = randomUUID(), expiresAt = Date.now() + timeoutMs;
    let finish!: Pending["finish"];
    const promise = new Promise<AppUiNavigationReceipt>((resolve, reject) => {
      const abort = () => finish(new Error("App 界面请求已取消"));
      const timer = setTimeout(() => finish(new Error("等待 App 界面回执超时；未确认操作结果")), timeoutMs);
      finish = (error, result) => {
        if (!client.pending.delete(id)) return;
        clearTimeout(timer); signal?.removeEventListener("abort", abort);
        if (error) {
          try { client.send({ type: "app_ui_cancel", requestId: id, sessionId: scope.sessionId, agentId: scope.agentId }); } catch { /* Already disconnected. */ }
          reject(error);
        } else resolve(result!);
      };
      signal?.addEventListener("abort", abort, { once: true });
    });
    client.pending.set(id, { id, key, action, target, expiresAt, promise, finish });
    const event = { requestId: id, sessionId: scope.sessionId, agentId: scope.agentId, expiresAt, target };
    try { client.send(action === "close" ? { type: "app_ui_close", ...event, ...options } : { type: `app_ui_${action}`, ...event }); }
    catch { finish(new Error("无法向发起请求的界面发送 App 操作请求")); }
    return promise;
  }
  acknowledge(scope: AppUiScope, reply: AppUiNavigationReply,
    validate: (instanceId: string, target: AppOpenTarget) => void): boolean {
    const pending = this.clients.get(scopeKey(scope))?.pending.get(reply.requestId);
    if (!pending) return false;
    const { packageId, viewId } = pending.target;
    if (reply.error) pending.finish(new Error(reply.error.slice(0, 1000)));
    else if (pending.action === "status") {
      if (!isAppUiViewState(reply.view) || reply.instanceId || reply.status) throw new Error("App 状态回执不正确");
      const { status, dirty, busy } = reply.view;
      pending.finish(undefined, { status, dirty, busy, packageId, viewId });
    }
    else if (pending.action === "close") {
      if (!isAppUiCloseStatus(reply.status) || reply.instanceId || reply.view)
        throw new Error("App 关闭回执状态不正确");
      pending.finish(undefined, { status: reply.status, packageId, viewId });
    } else if (pending.action === "reload" && reply.status) {
      if (!isAppUiReloadStatus(reply.status) || reply.instanceId || reply.view) throw new Error("App 重载回执不正确");
      pending.finish(undefined, { status: reply.status, packageId, viewId });
    } else {
      if (reply.status || reply.view) throw new Error("App 打开回执不正确");
      if (!reply.instanceId) throw new Error("缺少已就绪的 App 实例");
      if (pending.action === "reload" && !pending.reloadClaimed) throw new Error("App 重载尚未开始");
      validate(reply.instanceId, pending.target);
      pending.finish(undefined, { status: "ready", instanceId: reply.instanceId, packageId, viewId });
    }
    return true;
  }
}

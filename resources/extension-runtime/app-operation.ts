export type AppCallState = "pending" | "succeeded" | "failed" | "cancelled";
export const defaultAppCallTimeoutMs = 120_000;
export type AppCallOptions = { timeout?: number; maxTotalTimeout?: number; signal?: AbortSignal; onstate?: (state: AppCallState) => void;
  onprogress?: (progress: { message?: string; progress: number; total?: number }) => void };
export class AppCallError extends Error {
  readonly code: "TIMEOUT" | "CANCELLED" | "CLOSED" | "REMOTE_ERROR";
  constructor(code: AppCallError["code"], message: string, options?: ErrorOptions) { super(message, options); this.name = "AppCallError"; this.code = code; }
}
/** Bound readiness and the request together. Cancelled writes can have an unknown outcome. */
export async function runAppCall<T>(ready: Promise<unknown>, execute: (options: AppCallOptions & { signal: AbortSignal }) => Promise<T>, options: AppCallOptions = {}, closed?: AbortSignal): Promise<T> {
  const timeout = options.timeout ?? defaultAppCallTimeoutMs, total = options.maxTotalTimeout ?? timeout;
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647 || !Number.isFinite(total) || total <= 0 || total > 2_147_483_647) throw new RangeError("App call timeout must be a positive duration in milliseconds");
  const controller = new AbortController(), started = Date.now();
  const signal = AbortSignal.any([controller.signal, ...[options.signal, closed].filter((value): value is AbortSignal => Boolean(value))]);
  const state = (value: AppCallState) => { try { options.onstate?.(value); } catch { /* Observers cannot change the operation result. */ } };
  const reason = () => controller.signal.aborted ? controller.signal.reason : closed?.aborted ? new AppCallError("CLOSED", "应用已关闭，操作结果尚未确认") : new AppCallError("CANCELLED", "操作已取消，结果尚未确认", { cause: signal.reason });
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => { abort = () => reject(reason()); if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true }); });
  const timer = setTimeout(() => controller.abort(new AppCallError("TIMEOUT", "操作超时，结果尚未确认")), total);
  state("pending");
  try {
    await Promise.race([ready, cancelled]);
    signal.throwIfAborted();
    const remaining = Math.max(1, total - (Date.now() - started));
    const result = await Promise.race([execute({ ...options, timeout: Math.min(timeout, remaining), maxTotalTimeout: remaining, signal }), cancelled]);
    state("succeeded"); return result;
  } catch (error) {
    const sdkCode = (error as { code?: unknown } | null)?.code;
    const failure = signal.aborted ? reason() : error instanceof AppCallError ? error
      : sdkCode === "REQUEST_TIMEOUT" ? new AppCallError("TIMEOUT", "操作超时，结果尚未确认", { cause: error })
      : sdkCode === "CONNECTION_CLOSED" ? new AppCallError("CLOSED", "应用连接已关闭，操作结果尚未确认", { cause: error })
      : new AppCallError("REMOTE_ERROR", error instanceof Error ? error.message : String(error), { cause: error });
    state(failure.code === "CANCELLED" || failure.code === "CLOSED" ? "cancelled" : "failed"); throw failure;
  } finally { clearTimeout(timer); if (abort) signal.removeEventListener("abort", abort); }
}

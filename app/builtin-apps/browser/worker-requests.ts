import { activeTimer, ExecutionTimeoutError } from "../../core/user-wait.ts";
import type { McpCallOptions } from "../../core/mcp-client.ts";

type Pending = {
  resolve: (value: any) => void; reject: (error: Error) => void;
  timer: ReturnType<typeof activeTimer>; cleanup: () => void;
  progress?: McpCallOptions["onprogress"]; cancellation?: Error;
};

/** Own one Worker RPC lifetime, including a bounded cancellation acknowledgement. */
export class BrowserWorkerRequests {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private send: (message: unknown) => void;
  constructor(send: (message: unknown) => void) { this.send = send; }
  get size() { return this.pending.size; }
  progress(params: any) { this.pending.get(Number(params.progressToken))?.progress?.(params); }

  receive(message: any): void {
    const id = Number(message.id), pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id); pending.timer.dispose(); pending.cleanup();
    if (message.error) {
      const error = pending.cancellation ?? new Error(message.error.message);
      if (pending.cancellation) {
        error.message += `\n${message.error.message}`;
        Object.assign(error, { cancellationAcknowledged: true });
      }
      const report = message.error.data;
      if (report?.kind === "browser_tool_failure") Object.assign(error, {
        toolReport: report, runId: report.runId, completedSteps: report.completedSteps, totalSteps: report.totalSteps
      });
      pending.reject(error);
    } else if (pending.cancellation) {
      pending.cancellation.message += "；Worker 已返回结果，取消前的动作可能已经完成，不能视为已回滚";
      pending.reject(pending.cancellation);
    } else pending.resolve(message.result);
  }

  request(method: string, params: Record<string, unknown>, options: McpCallOptions = {}): Promise<any> {
    options.signal?.throwIfAborted();
    const id = this.nextId++, timeoutMs = options.maxTotalTimeout ?? options.timeout ?? 120000;
    return new Promise((resolve, reject) => {
      let acknowledgement: NodeJS.Timeout | undefined;
      const cancel = (source: "timeout" | "upstream") => {
        const pending = this.pending.get(id);
        if (!pending || pending.cancellation) return;
        const timedOut = source === "timeout" || options.signal?.reason instanceof ExecutionTimeoutError;
        pending.cancellation = timedOut ? new ExecutionTimeoutError(timeoutMs)
          : Object.assign(new Error("浏览器操作已取消；已请求停止，取消前的动作不会自动回滚"), { name: "AbortError" });
        Object.assign(pending.cancellation, { cancellationSource: timedOut ? "timeout" : "upstream" });
        pending.timer.dispose();
        // The Worker stops immediately; this grace is only for its persisted terminal report.
        acknowledgement = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          pending.cleanup();
          pending.cancellation!.message += "；未收到 Worker 终止确认，运行状态未知，请查看运行记录；未自动重试";
          reject(pending.cancellation!);
        }, 2000);
        try {
          this.send({ jsonrpc: "2.0", method: "notifications/cancelled",
            params: { requestId: id, cancellationSource: timedOut ? "timeout" : "upstream" } });
        } catch { /* Keep the bounded wait: a broken pipe is not a terminal receipt. */ }
      };
      const onAbort = () => cancel("upstream");
      const timer = activeTimer(() => cancel("timeout"), timeoutMs);
      this.pending.set(id, { resolve, reject, timer, progress: options.onprogress,
        cleanup: () => { clearTimeout(acknowledgement); options.signal?.removeEventListener("abort", onAbort); } });
      options.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.send({ jsonrpc: "2.0", id, method,
          params: { ...params, _meta: { ...(params._meta as object ?? {}), progressToken: id } } });
      } catch (error) {
        const pending = this.pending.get(id);
        this.pending.delete(id); pending?.timer.dispose(); pending?.cleanup(); reject(error);
      }
    });
  }

  disconnect(): void {
    for (const pending of this.pending.values()) {
      pending.timer.dispose(); pending.cleanup();
      const error = pending.cancellation ?? new Error("浏览器服务已断开；任务未自动重试");
      if (pending.cancellation) error.message += "；Worker 已断开，终止状态未确认";
      pending.reject(error);
    }
    this.pending.clear();
  }
}

import type { IncomingMessage, ServerResponse } from "node:http";

export const extensionHttpTimeoutMs = 120_000;
export const extensionPreparationTimeoutMs = 10 * 60_000;

/** App MCP reads share the extension request deadline; tools may narrow it per method. */
export function resolveExtensionRequestTimeout(options: { method: string; requestTimeoutMs?: number; toolTimeoutMs?: number }): number {
  return (options.method === "tools/call" ? options.toolTimeoutMs : undefined)
    ?? options.requestTimeoutMs
    ?? extensionHttpTimeoutMs;
}

export function createRequestLifetime(request: IncomingMessage, response: ServerResponse, timeoutMs = extensionHttpTimeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => { if (!controller.signal.aborted) controller.abort(new Error("Extension HTTP request ended")); };
  const onRequestAborted = () => abort();
  const onResponseClosed = () => { if (!response.writableFinished) abort(); };
  let timeout: ReturnType<typeof setTimeout>;
  const resetTimeout = (durationMs: number) => {
    clearTimeout(timeout);
    if (controller.signal.aborted) return;
    timeout = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error("Extension HTTP request timed out"));
    }, durationMs);
  };
  resetTimeout(timeoutMs);

  request.once("aborted", onRequestAborted);
  response.once("close", onResponseClosed);
  if (request.aborted || response.destroyed) abort();

  return {
    signal: controller.signal,
    resetTimeout,
    get timedOut() { return timedOut; },
    dispose() {
      clearTimeout(timeout);
      request.off("aborted", onRequestAborted);
      response.off("close", onResponseClosed);
    }
  };
}

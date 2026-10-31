import type { IncomingMessage, ServerResponse } from "node:http";

export const extensionHttpTimeoutMs = 120_000;

export function createRequestLifetime(request: IncomingMessage, response: ServerResponse, timeoutMs = extensionHttpTimeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => { if (!controller.signal.aborted) controller.abort(new Error("Extension HTTP request ended")); };
  const onRequestAborted = () => abort();
  const onResponseClosed = () => { if (!response.writableFinished) abort(); };
  const timeout = setTimeout(() => {
    timedOut = true;
    if (!controller.signal.aborted) controller.abort(new Error("Extension HTTP request timed out"));
  }, timeoutMs);

  request.once("aborted", onRequestAborted);
  response.once("close", onResponseClosed);
  if (request.aborted || response.destroyed) abort();

  return {
    signal: controller.signal,
    get timedOut() { return timedOut; },
    dispose() {
      clearTimeout(timeout);
      request.off("aborted", onRequestAborted);
      response.off("close", onResponseClosed);
    }
  };
}

import { AppCallError, type AppCallOptions } from "./app-operation.ts";

/** A dispatched write is never replayed after cancellation or a lost response. */
export async function requestAppApi<T>(url: string, body: Record<string, unknown>, options: AppCallOptions): Promise<T> {
  const response = await fetch(url, { method: "POST", signal: options.signal,
    headers: { "Content-Type": "application/json", Accept: options.onprogress ? "application/x-ndjson" : "application/json" },
    body: JSON.stringify(body) });
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) {
    const payload = await response.json() as { result: T; error?: string };
    if (!response.ok || payload.error) throw new AppCallError("REMOTE_ERROR", payload.error ?? `HTTP ${response.status}`);
    return payload.result;
  }
  if (!response.ok || !response.body) throw new AppCallError("REMOTE_ERROR", `HTTP ${response.status}`);
  const reader = response.body.getReader(), decoder = new TextDecoder(); let pending = "";
  let completed = false, result: T | undefined;
  const line = (text: string) => {
    if (!text.trim()) return;
    const event = JSON.parse(text);
    if (completed) throw new Error("App returned data after its result");
    if (event.type === "progress") { try { options.onprogress?.(event); } catch { /* Observers cannot change a write result. */ } }
    else if (event.type === "error") throw new AppCallError("REMOTE_ERROR", event.message);
    else if (event.type === "result") { completed = true; result = event.result; }
    else throw new Error("Invalid App response event");
  };
  try {
    while (true) {
      const chunk = await reader.read(); pending += decoder.decode(chunk.value, { stream: !chunk.done });
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) { line(pending.slice(0, end)); pending = pending.slice(end + 1); }
      if (pending.length > 16 * 1024 * 1024) throw new Error("App response event exceeds limit");
      if (chunk.done) { line(pending); break; }
    }
    if (!completed) throw new AppCallError("REMOTE_ERROR", "应用响应中断，操作结果尚未确认");
    return result as T;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

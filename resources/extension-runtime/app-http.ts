import type { ExtensionServerApiRequest } from "./pinory-host.ts";
import type { AppCallOptions } from "./app-operation.ts";

/** Ordinary App business requests. This transport never starts an MCP client. */
export async function serveAppApi(request: ExtensionServerApiRequest,
  execute: (body: Record<string, unknown>, progress: NonNullable<AppCallOptions["onprogress"]>) => unknown | Promise<unknown>): Promise<void> {
  const incoming = request.context.request, outgoing = request.context.response;
  if (!incoming || !outgoing) throw new Error("App HTTP context is unavailable");
  if (incoming.method !== "POST") { outgoing.writeHead(405, { Allow: "POST" }).end(); return; }
  const streaming = incoming.headers.accept?.includes("application/x-ndjson") === true;
  const send = (value: unknown) => { if (!outgoing.destroyed) outgoing.write(JSON.stringify(value) + "\n"); };
  try {
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) throw new Error("App request exceeds the 16 MB limit");
      chunks.push(Buffer.from(chunk));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid App request");
    if (streaming) {
      outgoing.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
      outgoing.flushHeaders();
    }
    const result = await execute(body, progress => { if (streaming) send({ type: "progress", ...progress }); });
    if (streaming) { send({ type: "result", result }); outgoing.end(); }
    else outgoing.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify({ result }));
  } catch (error) {
    const message = error instanceof Error ? error.message : "App request failed";
    if (outgoing.destroyed) return;
    if (outgoing.headersSent) { send({ type: "error", message }); outgoing.end(); }
    else outgoing.writeHead(400, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }).end(JSON.stringify({ error: message }));
  }
}

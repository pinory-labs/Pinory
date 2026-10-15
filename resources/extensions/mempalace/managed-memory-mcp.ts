import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { Server, createMcpHandler } from "@modelcontextprotocol/server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { SecurityCommandHandle } from "../../extension-runtime/pinory-host.ts";

/** Package-owned modern MCP adapter around the secured Python business worker. */
export async function createManagedMemoryConnection(worker: SecurityCommandHandle, timeoutMs: number) {
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let sequence = 0, closed = false, diagnostics = "";
  let failure: Error | undefined;
  const lines = createInterface({ input: worker.stdout as Readable, crlfDelay: Infinity });
  worker.stderr.on("data", chunk => { diagnostics = (diagnostics + String(chunk)).slice(-4000); });
  const fail = (error: Error) => { failure ??= error; for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(error); } pending.clear(); };
  worker.stdin.on("error", fail);
  worker.stdout.on("error", fail);
  worker.stderr.on("error", fail);
  lines.on("line", line => {
    try {
      const message = JSON.parse(line), waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id); clearTimeout(waiter.timer);
      message.error ? waiter.reject(new Error(message.error.message)) : waiter.resolve(message.result);
    } catch { /* Third-party diagnostics cannot be mistaken for a response. */ }
  });
  lines.once("close", () => fail(new Error(`MemPalace worker closed: ${diagnostics}`)));
  async function stop() {
    if (closed) return; closed = true;
    fail(new Error("MemPalace worker stopped")); lines.close();
    try { await worker.terminate(); } finally { await worker.cleanup(); }
  }
  function request(method: string, params: unknown, signal?: AbortSignal) {
    return new Promise<any>((resolve, reject) => {
      if (failure || closed || signal?.aborted) { reject(failure ?? new Error("MemPalace worker unavailable or request cancelled")); return; }
      const id = ++sequence;
      const abort = () => { fail(new Error("MemPalace request cancelled")); void stop().catch(() => {}); };
      const finish = (action: (value: any) => void) => (value: any) => { signal?.removeEventListener("abort", abort); action(value); };
      const timer = setTimeout(() => { fail(new Error(`MemPalace request timed out after ${timeoutMs}ms`)); void stop().catch(() => {}); }, timeoutMs);
      pending.set(id, { resolve: finish(resolve), reject: finish(reject), timer });
      signal?.addEventListener("abort", abort, { once: true });
      try { worker.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); }
      catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
    });
  }
  const handler = createMcpHandler(() => {
    const server = new Server({ name: "mempalace", version: "2.0.0" }, { supportedProtocolVersions: ["2026-07-28"], capabilities: { tools: {} } });
    server.setRequestHandler("tools/list", (_request, ctx) => request("tools/list", {}, ctx.mcpReq.signal));
    server.setRequestHandler("tools/call", async ({ params }, ctx) => server.projectCallToolResult(await request("tools/call", params, ctx.mcpReq.signal), undefined));
    return server;
  }, { legacy: "reject", keepAliveMs: 0 });
  const client = new Client({ name: "pinory-memory", version: "1.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  return {
    async connect() {
      try { await client.connect(new StreamableHTTPClientTransport(new URL("http://memory.internal/mcp"), { fetch: (input, init) => handler.fetch(new Request(input, init)) })); }
      catch (error) { await stop(); throw error; }
    },
    callTool: client.callTool.bind(client),
    async close() { try { await client.close(); } finally { await stop(); } },
  };
}

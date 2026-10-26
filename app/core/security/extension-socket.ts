import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";

export function businessSocketHeaders(input: IncomingHttpHeaders): Record<string, string | string[]> {
  const blocked = new Set(["host", "authorization", "cookie", "proxy-authorization", "x-pinory-context", "x-pinory-token",
    "transfer-encoding", "content-length", "keep-alive", "te", "trailer", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"]);
  for (const name of String(input.connection ?? "").toLowerCase().split(",")) if (name.trim() !== "upgrade") blocked.add(name.trim());
  const headers = Object.fromEntries(Object.entries(input).filter(([name, value]) => value !== undefined && !blocked.has(name))) as Record<string, string | string[]>;
  headers.connection = "Upgrade"; headers.upgrade = "websocket";
  return headers;
}

/** Connect only to a runtime-owned loopback endpoint, never a browser supplied URL. */
export function openBusinessSocket(origin: string, path: string, headers: IncomingHttpHeaders, signal: AbortSignal, contextId?: string): Promise<{ socket: Duplex; head: Buffer; headers: IncomingHttpHeaders }> {
  signal.throwIfAborted();
  const url = new URL(path, origin);
  if (url.origin !== origin || !["http:"].includes(url.protocol)) throw new Error("Invalid business WebSocket URL");
  return new Promise((resolve, reject) => {
    const forwarded = businessSocketHeaders(headers);
    if (contextId) forwarded["x-pinory-context"] = contextId;
    const request = httpRequest(url, { headers: forwarded, signal });
    const timer = setTimeout(() => request.destroy(new Error("Business WebSocket handshake timed out")), 15_000);
    request.once("error", error => { clearTimeout(timer); reject(error); });
    request.once("response", response => { clearTimeout(timer); response.destroy(); reject(new Error(`Business WebSocket returned HTTP ${response.statusCode}`)); });
    request.once("upgrade", (response, upgraded, head) => {
      clearTimeout(timer);
      upgraded.setNoDelay(true);
      const expected = createHash("sha1").update(String(headers["sec-websocket-key"]) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      if (response.statusCode !== 101 || response.headers["sec-websocket-accept"] !== expected) {
        upgraded.destroy(); reject(new Error("Invalid business WebSocket handshake")); return;
      }
      const abort = () => upgraded.destroy();
      signal.addEventListener("abort", abort, { once: true });
      upgraded.once("close", () => signal.removeEventListener("abort", abort));
      upgraded.on("error", () => {});
      if (signal.aborted) { abort(); reject(new Error("Business WebSocket aborted")); return; }
      resolve({ socket: upgraded, head, headers: response.headers });
    });
    request.end();
  });
}

/** Paused streams plus awaited writes bound memory without parsing or buffering whole messages. */
export function socketChunks(socket: Duplex, head: Buffer) {
  let first = head;
  return {
    async read(): Promise<{ data?: string; done?: boolean }> {
      if (first.length) { const chunk = first.subarray(0, 48 * 1024); first = first.subarray(chunk.length); return { data: chunk.toString("base64") }; }
      for (;;) {
        const chunk: Buffer | null = socket.read() as Buffer | null;
        if (chunk) {
          const piece = chunk.subarray(0, 48 * 1024);
          if (chunk.length > piece.length) first = chunk.subarray(piece.length);
          return { data: piece.toString("base64") };
        }
        if (socket.destroyed || socket.readableEnded) return { done: true };
        await new Promise<void>(resolve => {
          const done = () => { socket.off("readable", done); socket.off("close", done); socket.off("end", done); resolve(); };
          socket.once("readable", done); socket.once("close", done); socket.once("end", done);
        });
      }
    },
    async write(data: string) {
      if (data.length > 65536) throw new Error("Business socket chunk exceeds limit");
      const chunk = Buffer.from(data, "base64");
      if (socket.destroyed) throw new Error("Business socket closed");
      await new Promise<void>((resolve, reject) => socket.write(chunk, error => error ? reject(error) : resolve()));
    },
    close() { socket.destroy(); }
  };
}

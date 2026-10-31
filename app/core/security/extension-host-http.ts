import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PinoryHostApi, SecurityCommandHandle } from "../extension-host-api.ts";
import { withSecurityContext, type SecurityExecutionContext } from "./context.ts";

export const HOST_API_VERSION = 1;

/** Public HTTP contract. The private worker RPC protocol is deliberately not exposed. */
export function createExtensionHostHttp(options: {
  api: PinoryHostApi;
  token: string;
  context: (key: string | undefined) => SecurityExecutionContext;
  onActivity?: () => void;
}) {
  const { api } = options;
  const clients = new Set<ServerResponse>();
  const commands = new Map<string, SecurityCommandHandle>();
  const startingCommands = new Set<string>();
  const replay: Array<{ id: number; text: string }> = [];
  let serial = 0, replayBytes = 0, closed = false, activeCalls = 0;
  const writeEvent = (response: ServerResponse, event: string, value: unknown, id?: number) => {
    if (response.destroyed || response.writableEnded) return;
    if (response.writableLength > 1024 * 1024) { response.destroy(); return; }
    response.write(`${id === undefined ? "" : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(value ?? null)}\n\n`);
  };
  const emit = (event: string, value: unknown) => {
    const id = ++serial, text = `id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(value ?? null)}\n\n`;
    if (Buffer.byteLength(text) > 256 * 1024) return;
    replay.push({ id, text }); replayBytes += Buffer.byteLength(text);
    while (replay.length > 256 || replayBytes > 1024 * 1024) replayBytes -= Buffer.byteLength(replay.shift()!.text);
    for (const response of clients) {
      if (response.writableLength > 1024 * 1024) response.destroy(); else response.write(text);
    }
  };
  const invoke = async (method: string, value: any, signal: AbortSignal, text: (value: string) => void) => {
    switch (method) {
      case "files.request": return api.files.request(value);
      case "collaboration.start": return api.collaboration.start(value);
      case "collaboration.read": return api.collaboration.read(value.taskId);
      case "collaboration.dispatch": return api.collaboration.dispatch(value.taskId,value.assignments);
      case "collaboration.cancel": return api.collaboration.cancel(value.taskId,value.branchId);
      case "locks.acquire": return api.locks.acquire(value.key, { signal, wait: value.wait });
      case "locks.release": return api.locks.release(value.lease);
      case "platform.capabilities": return api.capabilities();
      case "config.read": return api.extensions.readConfigState(api.cwd, api.extensionId, undefined, api.extensionKind);
      case "data.changed": return api.extensions.notifyDataChanged(value);
      case "activity.update": return api.activity.update(value.item, value.cancellationId ? { onCancel: () => emit("activity.cancel", { id: value.cancellationId }) } : undefined);
      case "activity.list": return api.activity.list();
      case "activity.read": return api.activity.markRead(value.key);
      case "activity.cancel": return api.activity.cancel(value.key);
      case "background.schedule": return api.background.schedule(value);
      case "background.cancel": return api.background.cancel(value);
      case "background.bindAccount": return api.background.bindAccount(value);
      case "background.unbindAccount": return api.background.unbindAccount(value);
      case "agent.capture": return api.agent.capture(value);
      case "agent.release": return api.agent.release(value.originId);
      case "agent.start": return api.agent.start({ ...value, onUpdate: work => emit("agent.update", work) });
      case "agent.read": return api.agent.read(value.requestId);
      case "agent.cancel": return api.agent.cancel(value.requestId);
      case "ai.capture": return api.ai.capture(value);
      case "ai.generate": return api.ai.generate({ ...value, signal, onText: text });
      case "ai.fork": return api.ai.fork({ ...value, signal });
      case "browser.call": return api.browser.call(value.name, value.args, { ...value.options, signal });
      case "browser.panel": return api.browser.panel(value.action, value.viewerId, value.payload, { signal });
      case "browser.openDisplay": return api.browser.openDisplay(value.ticket);
      case "browser.readDisplay": return api.browser.readDisplay(value.id);
      case "browser.writeDisplay": return api.browser.writeDisplay(value.id, value.data);
      case "browser.closeDisplay": return api.browser.closeDisplay(value.id);
      case "interaction.request": return api.interaction.request({ ...value, signal });
      case "secrets.unlock": return api.secrets.unlock({ ...value, signal });
      case "command.run": return api.security.runCommand({ ...value, projectDir: api.cwd, signal });
      case "command.start": {
        if (commands.size + startingCommands.size >= 32 || typeof value.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.id) || commands.has(value.id) || startingCommands.has(value.id)) throw new Error("Invalid command handle");
        const id = value.id;
        startingCommands.add(id);
        let handle: SecurityCommandHandle;
        try { handle = await api.security.startCommand({ ...value.request, projectDir: api.cwd, signal }); }
        finally { startingCommands.delete(id); }
        if (closed) { await handle.terminate(); throw new Error("Host API stopped"); }
        commands.set(id, handle);
        let streams = 2;
        for (const stream of ["stdout", "stderr"] as const) void (async () => {
          try { for await (const chunk of handle[stream]) emit("command.output", { id, stream, data: Buffer.from(chunk).toString("base64") }); }
          finally { if (--streams === 0) { commands.delete(id); await withSecurityContext(options.context(undefined), () => handle.cleanup()); emit("command.end", { id }); } }
        })().catch(() => { void withSecurityContext(options.context(undefined), () => handle.terminate()); });
        return { id, pid: handle.pid };
      }
      case "command.stop": { const handle = commands.get(value.id); if (handle) { await withSecurityContext(options.context(undefined), () => handle.terminate()); commands.delete(value.id); } return; }
      case "command.write": {
        const handle = commands.get(value.id);
        if (!handle || typeof value.data !== "string" || value.data.length > 256 * 1024) throw new Error("Invalid command input");
        await withSecurityContext(options.context(undefined), () => new Promise<void>((done, reject) => handle.stdin.write(Buffer.from(value.data, "base64"), error => error ? reject(error) : done()))); return;
      }
      default: throw new Error("Unknown Host API v1 operation: " + method);
    }
  };
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    activeCalls++; options.onActivity?.();
    const controller = new AbortController();
    response.once("close", () => { if (!response.writableFinished) controller.abort(); });
    try {
      const expected = Buffer.from(`Bearer ${options.token}`), actual = Buffer.from(request.headers.authorization ?? "");
      if (closed || actual.length !== expected.length || !timingSafeEqual(actual, expected)) { response.writeHead(401).end(); return; }
      const key = request.headers["x-pinory-context"];
      const context = options.context(typeof key === "string" ? key : undefined);
      const signal = context.signal ? AbortSignal.any([controller.signal, context.signal]) : controller.signal;
      const url = new URL(request.url ?? "/", "http://host.invalid");
      if (request.method === "GET" && url.pathname === "/v1/context") {
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ version: HOST_API_VERSION,
          extensionId: api.extensionId, extensionKind: api.extensionKind, projectDir: api.cwd, data: api.data })); return;
      }
      if (request.method === "GET" && url.pathname === "/v1/events") {
        if (clients.size >= 16) throw new Error("Too many Host API event streams");
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }); response.flushHeaders();
        const last = Number(request.headers["last-event-id"] ?? serial);
        if (!Number.isSafeInteger(last) || last > serial || last < (replay[0]?.id ?? serial) - 1) writeEvent(response, "reset", { reason: "Refresh activity and Agent work state" });
        else for (const item of replay) if (item.id > last) response.write(item.text);
        clients.add(response);
        const timer = setInterval(() => { if (response.writableLength > 1024 * 1024) response.destroy(); else response.write(": ping\n\n"); }, 20000); timer.unref();
        const abort = () => response.destroy(); signal.addEventListener("abort", abort, { once: true });
        response.once("close", () => { clearInterval(timer); clients.delete(response); signal.removeEventListener("abort", abort); }); return;
      }
      if (request.method !== "POST" || !/^\/v1\/call\/[a-zA-Z.]+$/.test(url.pathname)) { response.writeHead(404).end(); return; }
      const chunks: Buffer[] = []; let length = 0;
      for await (const chunk of request) { length += chunk.length; if (length > 4 * 1024 * 1024) throw new Error("Host API input exceeds limit"); chunks.push(Buffer.from(chunk)); }
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Host API parameters must be an object");
      for (const name of ["projectDir", "extensionId", "extensionKind", "chain", "principal", "callId"]) if (name in value) throw new Error("Host API identity is host-owned");
      const stream = request.headers.accept?.includes("text/event-stream");
      if (stream) { response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }); response.flushHeaders(); }
      const result = await withSecurityContext({ ...context, signal }, () => invoke(url.pathname.slice("/v1/call/".length), value, signal,
        text => { if (stream) writeEvent(response, "text", { text }); }));
      if (stream) { writeEvent(response, "result", result); response.end(); }
      else response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result: result ?? null }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Host API request failed";
      if (response.headersSent) { writeEvent(response, "error", { message }); response.end(); }
      else response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message } }));
    } finally { activeCalls--; options.onActivity?.(); }
  };
  return { handle, busy: () => activeCalls > 0 || commands.size > 0, async stop() { closed = true; for (const client of clients) client.destroy(); clients.clear();
    await Promise.allSettled([...commands.values()].map(command => withSecurityContext(options.context(undefined), () => command.terminate()))); commands.clear(); replay.length = 0; } };
}

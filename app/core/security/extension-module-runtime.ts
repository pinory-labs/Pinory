import { createServer, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { withSecurityContext, type SecurityExecutionContext } from "./context.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";
import type { WorkerRpc } from "./worker-rpc.ts";

/** Native HTTP objects and Web streams stay in the disposable package worker. */
export function createExtensionModuleRuntime(rpc: WorkerRpc, base: { projectDir: string; pluginPath: string; pluginId: string; extensionKind: string }, api: PinoryHostApi) {
  const modules = new Map<string, Promise<Record<string, unknown>>>();
  const services = new Map<string, { entry: string; stopName?: string; serviceId: string; context: SecurityExecutionContext; controller: AbortController; ready: Promise<void>; stopping?: Promise<void> }>();
  const pending = new Map<string, { mode: "mcp" | "json" | "http"; entry: string; handler: string; context: SecurityExecutionContext; apiId?: string; url?: string }>();
  const load = (entry: string) => {
    let module = modules.get(entry);
    if (!module) { module = import(pathToFileURL(entry).href).catch(error => { modules.delete(entry); throw error; }); modules.set(entry, module); }
    return module;
  };
  const server = createServer((request, response) => {
    const id = request.url?.slice(1) ?? "", operation = pending.get(id);
    if (!operation) { response.writeHead(404).end(); return; }
    pending.delete(id);
    const cancellation = new AbortController();
    response.once("close", () => { if (!response.writableFinished) cancellation.abort(); });
    void withSecurityContext({ ...operation.context, extensionCallId: id, signal: cancellation.signal }, async () => {
      let failed = false;
      try {
        const module = await load(operation.entry), handler = module[operation.handler];
        if (typeof handler !== "function") throw new Error(`Extension handler export not found: ${operation.handler}`);
        const context = { projectDir: base.projectDir, packageDir: base.pluginPath, extensionId: base.pluginId,
          extensionKind: base.extensionKind, agentDir: api.agentDir, apiId: operation.apiId, pinory: api };
        if (operation.mode === "mcp") {
          const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request);
          const headers = new Headers();
          for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
          const web = new Request(operation.url!, { method: request.method, headers,
            body: body as BodyInit, ...(body ? { duplex: "half" } : {}), signal: cancellation.signal });
          const result: Response = await handler(web, context);
          failed = !result.ok;
          response.writeHead(result.status, Object.fromEntries(result.headers));
          await sendBody(result, response);
        } else if (operation.mode === "json") {
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) { size += chunk.length; if (size > 16 * 1024 * 1024) throw new Error("Extension request exceeds limit"); chunks.push(Buffer.from(chunk)); }
          const result = await handler({ body: JSON.parse(Buffer.concat(chunks).toString() || "{}"), context, signal: cancellation.signal });
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result }));
        } else {
          const url = new URL(operation.url!); request.url = url.pathname + url.search;
          await handler({ body: {}, signal: cancellation.signal, context: { ...context, request, response, url,
            onResourcesChanged: () => rpc.call("resources.changed", { callId: id, params: {} }) } });
          if (!response.writableFinished && !response.destroyed) await new Promise<void>(resolve => { response.once("finish", resolve); response.once("close", resolve); });
          failed = response.statusCode >= 400;
        }
      } catch (error) {
        failed = true;
        if (response.headersSent) response.destroy();
        else response.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: error instanceof Error ? error.message : "Extension request failed" }));
      } finally {
        await rpc.call("module.complete", { id, failed }).catch(() => {});
      }
    });
  });
  return {
    async start() { await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve)); return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}` }; },
    async prepare(id: string, operation: Parameters<typeof pending.set>[1], signal: AbortSignal) {
      if (pending.size >= 128) throw new Error("Too many extension requests");
      // Fail module/export resolution on the control channel, preserving the
      // cause before an MCP client reduces a failed probe to a generic HTTP 500.
      const handler = await withSecurityContext({ ...operation.context, extensionCallId: id, signal }, async () => (await load(operation.entry))[operation.handler]);
      signal.throwIfAborted();
      if (typeof handler !== "function") throw new Error(`Extension handler export not found: ${operation.handler}`);
      pending.set(id, operation);
    },
    async forget(id: string) { if (pending.delete(id)) await rpc.call("module.complete", { id, failed: true }); },
    async startService(value: { id: string; entry: string; startName: string; stopName?: string; serviceId: string; context: SecurityExecutionContext }) {
      if (services.has(value.id)) throw new Error("Service already started");
      const controller = new AbortController();
      const service = { ...value, controller, ready: Promise.resolve() };
      services.set(value.id, service);
      service.ready = withSecurityContext({ ...value.context, extensionCallId: value.id, signal: controller.signal }, async () => {
          const fn = (await load(value.entry))[value.startName];
          controller.signal.throwIfAborted();
          if (typeof fn !== "function") throw new Error(`Extension export not found: ${value.startName}`);
          await fn({ cwd: base.projectDir, projectDir: base.projectDir, extensionId: base.pluginId, extensionKind: base.extensionKind, serviceId: value.serviceId, pinory: api });
      });
      try { await service.ready; }
      catch (error) { controller.abort(); throw error; }
    },
    async stopService(id: string, reason: string) {
      const service = services.get(id); if (!service) return;
      // Abort startup work immediately, then wait for it to settle before stopping.
      // A timeout in the supervisor leaves this record owned until a retry or disposal.
      service.controller.abort();
      service.stopping ??= (async () => {
        await service.ready.catch(() => {});
        await withSecurityContext({ ...service.context, extensionCallId: id }, async () => {
        if (!service.stopName) throw new Error("Project service has no stop handler");
        const fn = (await load(service.entry))[service.stopName];
        if (typeof fn !== "function") throw new Error(`Extension stop export not found: ${service.stopName}`);
        await fn({ cwd: base.projectDir, projectDir: base.projectDir, extensionId: base.pluginId, extensionKind: base.extensionKind, serviceId: service.serviceId, reason, pinory: api });
        });
        services.delete(id);
      })();
      try { await service.stopping; }
      catch (error) { service.stopping = undefined; throw error; }
    },
    async stop() {
      for (const service of services.values()) service.controller.abort();
      await Promise.allSettled([...services.keys()].map(id => this.stopService(id, "reload")));
      services.clear(); pending.clear(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

async function sendBody(result: Response, response: ServerResponse) {
  if (!result.body) { response.end(); return; }
  const reader = result.body.getReader();
  const closed = () => { void reader.cancel().catch(() => {}); };
  response.once("close", closed);
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done || response.destroyed) break;
      if (!response.write(value)) await new Promise<void>(resolve => {
        const complete = () => { response.off("drain", complete); response.off("close", complete); resolve(); };
        response.once("drain", complete); response.once("close", complete);
      });
    }
    response.end();
  } finally { response.off("close", closed); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

import { createServer, type Server, type RequestListener, type ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Readable } from "node:stream";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { AsyncResource } from "node:async_hooks";
import { withSecurityContext, type SecurityExecutionContext } from "./context.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import type { createExtensionProcessRuntime } from "./extension-process-runtime.ts";
import type { WorkerExtensionApiContext } from "./extension-worker-api.ts";
import { withWorkerHostApi } from "./extension-worker-context.ts";
import { openBusinessSocket, socketChunks } from "./extension-socket.ts";
import { readServiceResponse } from "./extension-service-response.ts";

/** Native HTTP objects and Web streams stay in the disposable package worker. */
export function createExtensionModuleRuntime(rpc: WorkerRpc, base: { projectDir: string; pluginPath: string; pluginId: string; extensionKind: string }, api: PinoryHostApi,
  apiForRequest: (id: string, binding?: WorkerExtensionApiContext) => PinoryHostApi = () => api, releaseApi: (id: string) => void = () => {}) {
  const modules = new Map<string, Promise<Record<string, unknown>>>();
  // Host authorization retains host paths. Code inside the worker must see the
  // same project identity as its bound SDK, including mapped sandbox filesystems.
  const workerContext = (context: SecurityExecutionContext, boundApi: PinoryHostApi): SecurityExecutionContext =>
    ({ ...context, projectDir: boundApi.cwd ?? base.projectDir });
  type HttpService = { apiId: string; handler: string; backend: boolean };
  const services = new Map<string, { entry: string; stopName?: string; serviceId: string; context: SecurityExecutionContext; controller: AbortController; ready: Promise<void>; stopping?: Promise<void>; http?: HttpService; releaseBackend?: () => void }>();
  const pending = new Map<string, { mode: "mcp" | "json" | "http" | "websocket"; entry: string; handler: string; context: SecurityExecutionContext; apiId?: string; backend?: boolean; url?: string; binding?: WorkerExtensionApiContext; api?: PinoryHostApi }>();
  let backends: ReturnType<typeof createExtensionProcessRuntime> | undefined;
  const activeRequests = new Map<string, AbortController>();
  const sockets = new Map<string, ReturnType<typeof socketChunks>>();
  const responseReaders = new Map<string, { reader: ReadableStreamDefaultReader<Uint8Array>; pending: Buffer }>();
  let server: Server | undefined;
  let listening: Promise<string> | undefined;
  let stopped = false;
  let stopping: Promise<void> | undefined;
  const assertRunning = () => { if (stopped) throw new Error("Extension module runtime is stopping"); };
  const packageEntry = (entry: string) => {
    if (typeof base.pluginPath !== "string" || !base.pluginPath) throw new Error(`Extension module package path is unavailable: ${String(base.pluginPath)}`);
    if (typeof entry !== "string" || !entry) throw new Error(`Extension module entry is unavailable: ${String(entry)}`);
    const root = resolve(base.pluginPath), path = resolve(root, entry), child = relative(root, path);
    if (!child || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) throw new Error("Extension module entry must stay inside its package");
    return path;
  };
  const load = (entry: string) => {
    let module = modules.get(entry);
    if (!module) { module = import(pathToFileURL(entry).href).catch(error => { modules.delete(entry); throw error; }); modules.set(entry, module); }
    return module;
  };
  const ensureBackends = async () => {
    if (!backends) { const { createExtensionProcessRuntime } = await import("./extension-process-runtime.ts"); backends ??= createExtensionProcessRuntime(rpc, api); }
    return backends;
  };
  const handleRequest: RequestListener = (request, response) => {
    const id = request.url?.slice(1) ?? "", operation = pending.get(id);
    if (!operation) { response.writeHead(404).end(); return; }
    pending.delete(id);
    const api = operation.api!;
    const cancellation = new AbortController();
    response.once("close", () => { if (!response.writableFinished) cancellation.abort(); });
    void withWorkerHostApi(api, () => withSecurityContext({ ...operation.context, extensionCallId: id, signal: cancellation.signal }, async () => {
      let failed = false;
      try {
        if (operation.backend) {
          const url = new URL(operation.url!); request.url = url.pathname + url.search;
          await backends!.handle(operation.apiId!, request, response, cancellation.signal);
          failed = response.statusCode >= 400;
          return;
        }
        const module = await load(operation.entry), handler = module[operation.handler];
        if (typeof handler !== "function") throw new Error(`Extension handler export not found: ${operation.handler}`);
        const context = { projectDir: operation.context.projectDir, packageDir: base.pluginPath, extensionId: base.pluginId,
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
          response.flushHeaders();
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
        releaseApi(id);
        await rpc.call("module.complete", { id, failed }).catch(() => {});
      }
    }));
  };
  const ensureServer = (): Promise<string> => {
    assertRunning();
    if (!listening) {
      const current = server = createServer(handleRequest);
      current.on("upgrade", (request, socket, head) => {
        const id = request.url?.slice(1) ?? "", operation = pending.get(id);
        if (!operation || operation.mode !== "websocket") { socket.destroy(); return; }
        pending.delete(id);
        const cancellation = activeRequests.get(id)!;
        const abort = () => socket.destroy(); cancellation.signal.addEventListener("abort", abort, { once: true });
        socket.once("close", () => cancellation.signal.removeEventListener("abort", abort));
        const scopedApi = operation.api!;
        void withWorkerHostApi(scopedApi, () => withSecurityContext({ ...operation.context, extensionCallId: id, signal: cancellation.signal }, async () => {
          // EventEmitter listeners do not capture AsyncLocalStorage on registration.
          // Bind this socket's dispatch so later protocol callbacks keep its owner.
          socket.emit = AsyncResource.bind(socket.emit);
          const handler = (await load(operation.entry))[operation.handler];
          if (typeof handler !== "function") throw new Error("WebSocket handler export not found");
          const url = new URL(operation.url!); request.url = url.pathname + url.search;
          await handler({ body: {}, signal: cancellation.signal, context: { projectDir: operation.context.projectDir, packageDir: base.pluginPath,
            extensionId: base.pluginId, extensionKind: base.extensionKind, agentDir: scopedApi.agentDir,
            apiId: operation.apiId, pinory: scopedApi, request, socket, head, url } });
        })).catch(() => socket.destroy());
      });
      listening = new Promise<string>((resolve, reject) => {
        const failed = (error: Error) => { current.close(); reject(error); };
        current.once("error", failed);
        current.listen(0, "127.0.0.1", () => {
          current.off("error", failed);
          resolve(`http://127.0.0.1:${(current.address() as { port: number }).port}`);
        });
      }).catch(error => { listening = undefined; server = undefined; throw error; });
    }
    return listening;
  };
  return {
    async releaseIdleBackends() { if (!stopped) await backends?.releaseIdle(); },
    async prepare(id: string, operation: Parameters<typeof pending.set>[1], signal: AbortSignal) {
      assertRunning(); signal.throwIfAborted();
      if (pending.size >= 128) throw new Error("Too many extension requests");
      const scopedApi = apiForRequest(id, operation.binding);
      try {
      const normalizedOperation = { ...operation, context: workerContext(operation.context, scopedApi), api: scopedApi, entry: packageEntry(operation.entry) };
      // Fail module/export resolution on the control channel, preserving the
      // cause before an MCP client reduces a failed probe to a generic HTTP 500.
      const handler = await withWorkerHostApi(scopedApi, () => withSecurityContext({ ...normalizedOperation.context, extensionCallId: id, signal }, async () => {
        if (operation.backend) {
          await (await ensureBackends()).prepare(operation.apiId!, signal); return () => {};
        }
        return (await load(normalizedOperation.entry))[operation.handler];
      }));
      signal.throwIfAborted();
      if (typeof handler !== "function") throw new Error(`Extension handler export not found: ${operation.handler}`);
      await ensureServer();
      assertRunning(); signal.throwIfAborted();
      pending.set(id, normalizedOperation);
      } catch (error) { releaseApi(id); await rpc.call("module.complete", { id, failed: true }).catch(() => {}); throw error; }
    },
    async openSocket(id: string, headers: IncomingHttpHeaders, signal: AbortSignal) {
      assertRunning(); signal.throwIfAborted();
      const operation = pending.get(id);
      if (!operation || operation.mode !== "websocket") throw new Error("WebSocket request is unavailable");
      const controller = new AbortController(); activeRequests.set(id, controller);
      const abort = () => controller.abort(); signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      let finished = false;
      const finish = () => {
        if (finished) return; finished = true; controller.abort(); activeRequests.delete(id); pending.delete(id);
        signal.removeEventListener("abort", abort); releaseApi(id);
        void rpc.call("module.complete", { id, failed: false }).catch(() => {});
      };
      try {
        const opened = await withWorkerHostApi(operation.api!, () => withSecurityContext({ ...operation.context, extensionCallId: id, signal: controller.signal }, async () => {
          if (operation.backend) {
            pending.delete(id);
            const url = new URL(operation.url!);
            return await (await ensureBackends()).openSocket(operation.apiId!, url.pathname + url.search, headers, controller.signal);
          }
          return await openBusinessSocket(await ensureServer(), "/" + id, headers, controller.signal);
        }));
        if (controller.signal.aborted || stopped) { opened.socket.destroy(); throw new Error("WebSocket request cancelled"); }
        sockets.set(id, socketChunks(opened.socket, opened.head));
        opened.socket.once("close", finish);
        return { headers: opened.headers };
      } catch (error) { finish(); throw error; }
    },
    async socketRead(id: string) { const chunk = await sockets.get(id)?.read() ?? { done: true }; if (chunk.done) sockets.delete(id); return chunk; },
    async socketWrite(id: string, data: string) { const stream = sockets.get(id); if (!stream) throw new Error("Business socket closed"); await stream.write(data); },
    /** Dispatch a request inside the extension process and return its Web response over RPC. */
    async request(id: string, input: { method: string; headers: Array<[string, string]>; hasBody?: boolean }, signal: AbortSignal) {
      assertRunning(); signal.throwIfAborted();
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener("abort", abort, { once: true });
      activeRequests.set(id, controller);
      try {
        const body = input.hasBody ? new ReadableStream<Uint8Array>({
          async pull(stream) {
            try {
              const chunk = await rpc.call<{ data?: string; done?: boolean }>("extension.request.pull", { callId: id, params: {} }, { signal: controller.signal, timeoutMs: null });
              if (chunk.done) stream.close(); else stream.enqueue(Buffer.from(chunk.data ?? "", "base64"));
            } catch (error) { stream.error(error); }
          },
          async cancel() { await rpc.call("extension.request.cancel", { callId: id, params: {} }, { timeoutMs: 5000 }).catch(() => {}); }
        }) : undefined;
        const response = await fetch(`${await ensureServer()}/${id}`, {
          method: input.method,
          headers: input.headers,
          body,
          ...(body ? { duplex: "half" } : {}),
          signal: controller.signal,
          // Redirects belong to the public caller, never this private request-ID transport.
          redirect: "manual"
        } as RequestInit);
        const reader = response.body?.getReader();
        if (!reader) { activeRequests.delete(id); return { status: response.status, statusText: response.statusText, headers: [...response.headers.entries()], empty: true }; }
        responseReaders.set(id, { reader, pending: Buffer.alloc(0) });
        return { status: response.status, statusText: response.statusText, headers: [...response.headers.entries()], empty: false };
      } catch (error) { activeRequests.delete(id); throw error; }
      finally {
        signal.removeEventListener("abort", abort);
      }
    },
    async responseChunk(id: string) {
      const stream = responseReaders.get(id);
      if (!stream) return { done: true };
      if (!stream.pending.length) {
        const item = await stream.reader.read();
        if (item.done) { responseReaders.delete(id); stream.reader.releaseLock(); activeRequests.delete(id); return { done: true }; }
        stream.pending = Buffer.from(item.value);
      }
      const chunk = stream.pending.subarray(0, 48 * 1024);
      stream.pending = stream.pending.subarray(chunk.length);
      return { data: chunk.toString("base64"), done: false };
    },
    async cancel(id: string) {
      activeRequests.get(id)?.abort();
      sockets.get(id)?.close();
      sockets.delete(id);
      const stream = responseReaders.get(id); responseReaders.delete(id); await stream?.reader.cancel().catch(() => {});
      activeRequests.delete(id);
    },
    async release(id: string, failed: boolean) { if (pending.delete(id)) { releaseApi(id); await rpc.call("module.complete", { id, failed }); } },
    async startService(value: { id: string; entry: string; startName: string; stopName?: string; serviceId: string; context: SecurityExecutionContext; http?: HttpService }) {
      assertRunning();
      value = { ...value, context: workerContext(value.context, api) };
      if (services.has(value.id)) throw new Error("Service already started");
      const controller = new AbortController();
      const service: NonNullable<ReturnType<typeof services.get>> = { ...value, controller, ready: Promise.resolve() };
      let idle = false;
      services.set(value.id, service);
      service.ready = withSecurityContext({ ...value.context, extensionCallId: value.id, signal: controller.signal }, async () => {
          if (value.http) {
            if (value.http.backend) service.releaseBackend = await (await ensureBackends()).retain(value.http.apiId);
            const result = await this.invokeService(value, value.startName, { serviceId: value.serviceId }, controller.signal);
            idle = result.idle === true; return;
          }
          const fn = (await load(packageEntry(value.entry)))[value.startName];
          controller.signal.throwIfAborted();
          if (typeof fn !== "function") throw new Error(`Extension export not found: ${value.startName}`);
          const result = await fn({ cwd: base.projectDir, projectDir: base.projectDir, extensionId: base.pluginId, extensionKind: base.extensionKind, serviceId: value.serviceId, pinory: api });
          idle = result?.idle === true;
      });
      try { await service.ready; }
      catch (error) { controller.abort(); throw error; }
      return idle ? { idle: true } : undefined;
    },
    async invokeService(service: { id: string; entry: string; context: SecurityExecutionContext; http?: HttpService }, path: string, body: unknown, signal: AbortSignal) {
      if (service.http!.backend) return await (await ensureBackends()).invoke(service.http!.apiId, path, body, signal);
      const url = new URL(path, "http://pinory.business");
      pending.set(service.id, { mode: "http", entry: packageEntry(service.entry), handler: service.http!.handler,
        context: service.context, apiId: service.http!.apiId, url: url.href, api });
      // Existing listeners remain usable by stop handlers during runtime shutdown.
      try { return await readServiceResponse(await fetch(`${await (listening ?? ensureServer())}/${service.id}`, { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal, redirect: "manual" })); }
      finally { pending.delete(service.id); }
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
        if (service.http) {
          try { await this.invokeService({ ...service, id }, service.stopName, { serviceId: service.serviceId, reason }, new AbortController().signal); }
          finally { service.releaseBackend?.(); }
          return;
        }
        const fn = (await load(packageEntry(service.entry)))[service.stopName];
        if (typeof fn !== "function") throw new Error(`Extension stop export not found: ${service.stopName}`);
        await fn({ cwd: base.projectDir, projectDir: base.projectDir, extensionId: base.pluginId, extensionKind: base.extensionKind, serviceId: service.serviceId, reason, pinory: api });
        });
        services.delete(id);
      })();
      try { await service.stopping; }
      catch (error) { service.stopping = undefined; throw error; }
    },
    stop(): Promise<void> {
      stopped = true;
      return stopping ??= (async () => {
        for (const service of services.values()) service.controller.abort();
        await Promise.allSettled([...services.keys()].map(id => this.stopService(id, "reload")));
        services.clear(); pending.clear();
        for (const controller of activeRequests.values()) controller.abort();
        for (const stream of sockets.values()) stream.close(); sockets.clear();
        activeRequests.clear();
        await backends?.stop();
        for (const stream of responseReaders.values()) await stream.reader.cancel().catch(() => {});
        responseReaders.clear();
        await listening?.catch(() => {});
        if (server) {
          server.closeAllConnections();
          await new Promise<void>(resolve => server!.close(() => resolve()));
        }
      })();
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

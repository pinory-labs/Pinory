import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { once } from "node:events";
import { StringDecoder } from "node:string_decoder";
import { posix } from "node:path";
import type { PinoryHostApi } from "../extension-host-api.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import { currentSecurityContext, withSecurityContext, type SecurityExecutionContext } from "./context.ts";
import { createExtensionHostHttp } from "./extension-host-http.ts";
import { openBusinessSocket } from "./extension-socket.ts";
import { readServiceResponse } from "./extension-service-response.ts";
import { APP_WORKER_IDLE_MS } from "../../shared/extension-runtime.ts";
import { waitFor } from "./abortable-wait.ts";

/** Lives inside the chosen Runner. Business and Host HTTP loopback never cross its boundary. */
export function createExtensionProcessRuntime(rpc: WorkerRpc, api: PinoryHostApi) {
  type Instance = { child: ChildProcessWithoutNullStreams; origin: string; contexts: Map<string, SecurityExecutionContext>; pins: Set<string>; touch: () => void; stop: () => Promise<void>; busy: () => boolean; idleExpired: () => boolean };
  type Generation = { ready: Promise<Instance>; instance?: Instance; waiters: number };
  const instances = new Map<string, Generation>();
  const retiring = new Map<string, Promise<void>>();
  let stopped = false;
  const retire = (apiId: string, stop: () => Promise<void>) => {
    instances.delete(apiId);
    const task = stop().finally(() => { if (retiring.get(apiId) === task) retiring.delete(apiId); });
    retiring.set(apiId, task); return task;
  };
  const start = async (apiId: string): Promise<Instance> => {
    const callId = currentSecurityContext()?.extensionCallId;
    const plan = await rpc.call("backend.prepare", { callId, params: { apiId } }, { timeoutMs: null });
    const lifetime = new AbortController();
    const background: SecurityExecutionContext = { projectDir: api.cwd, extensionCallId: plan.contextId, background: true, signal: lifetime.signal };
    const contexts = new Map<string, SecurityExecutionContext>();
    const pins = new Set<string>();
    const token = randomUUID();
    let idle: ReturnType<typeof setTimeout> | undefined;
    let idleDeadline = 0;
    const touch = () => { clearTimeout(idle); if (lifetime.signal.aborted) return; idleDeadline = Date.now() + APP_WORKER_IDLE_MS; idle = setTimeout(() => {
      if (contexts.size || pins.size || gateway.busy()) { touch(); return; }
      void retire(apiId, stop).catch(() => {});
    }, APP_WORKER_IDLE_MS); idle.unref(); };
    const gateway = createExtensionHostHttp({ api, token, onActivity: touch, context(key) {
      if (!key) return background;
      const context = contexts.get(key); if (!context) throw new Error("Business request context has expired"); return context;
    } });
    const server = createServer((request, response) => { void gateway.handle(request, response); });
    let child: ChildProcessWithoutNullStreams | undefined;
    let stopping: Promise<void> | undefined;
    const stop = () => stopping ??= (async () => {
      lifetime.abort(); contexts.clear(); await gateway.stop(); clearTimeout(idle);
      server.closeAllConnections(); if (server.listening) await new Promise<void>(done => server.close(() => done()));
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "close").catch(() => {});
        const kill = (signal: NodeJS.Signals) => {
          if (process.platform === "win32") {
            const tree = spawn("taskkill.exe", ["/pid", String(child!.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
            tree.once("error", () => child?.kill()); tree.once("close", code => { if (code) child?.kill(); });
          } else { try { process.kill(-child!.pid!, signal); } catch { child?.kill(signal); } }
        };
        kill("SIGTERM");
        const timer = setTimeout(() => kill("SIGKILL"), 1500); timer.unref();
        await exited; clearTimeout(timer);
      }
      if (child?.pid && process.platform !== "win32") { try { process.kill(-child.pid, "SIGKILL"); } catch { /* The process group has already exited. */ } }
      await rpc.call("background.release", { callId: plan.contextId, params: { id: plan.contextId } }).catch(() => {});
    })();
    try {
      // Preparing the environment belongs to the project. Launching business
      // code still requires a live request or service after preparation.
      const assertDemand = () => {
        if (stopped || !instances.get(apiId)?.waiters) throw new Error("Backend startup no longer requested");
      };
      assertDemand();
      server.listen(0, "127.0.0.1"); await once(server, "listening");
      assertDemand();
      child = spawn(plan.executable, plan.args, { cwd: plan.cwd, env: { ...plan.env,
        PINORY_HOST_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        PINORY_HOST_TOKEN: token,
        PINORY_PACKAGE_DIR: plan.packageDir, PINORY_PORT: "0" }, windowsHide: true, detached: process.platform !== "win32", stdio: "pipe" });
      // Output is bounded and drained; it is never allowed into the control channel.
      let stderr = "";
      child.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-8192); });
      const childProcess = child;
      const origin = await new Promise<string>((resolve, reject) => {
        let line = "", ready = false; const decoder = new StringDecoder("utf8");
        const timer = setTimeout(() => reject(new Error("Business backend readiness timed out")), plan.readyTimeoutMs ?? 30000);
        const fail = (error: Error) => { clearTimeout(timer); reject(error); };
        childProcess.once("error", fail);
        childProcess.once("close", code => { clearTimeout(timer); lifetime.abort(); reject(new Error(`Business backend exited before readiness (${code}): ${stderr.replaceAll(token, "[redacted]")}`)); });
        childProcess.stdout.on("data", chunk => {
          if (ready) return;
          line += decoder.write(chunk);
          for (;;) {
            const end = line.indexOf("\n"); if (end < 0) break;
            const text = line.slice(0, end).trim(); line = line.slice(end + 1);
            if (!text.startsWith("PINORY_READY ")) continue;
            try {
              const record = JSON.parse(text.slice(13));
              if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535) throw new Error("Invalid backend readiness port");
              ready = true; clearTimeout(timer); resolve(`http://127.0.0.1:${record.port}`); break;
            } catch { fail(new Error("Invalid backend readiness record")); }
          }
          if (Buffer.byteLength(line) > 65536) fail(new Error("Business backend readiness line exceeds limit"));
        });
      });
      if (stopped || lifetime.signal.aborted) throw new Error("Business backend stopped during startup");
      childProcess.once("close", () => {
        if (!stopping && !stopped) void rpc.call("backend.crashed", { callId: plan.contextId, params: {} }).catch(() => {});
        const generation = instances.get(apiId);
        void generation?.ready.then(instance => { if (instance.child === childProcess && instances.get(apiId) === generation) instances.delete(apiId); }).catch(() => {});
        void stop();
      });
      touch();
      return { child: childProcess, origin, contexts, pins, touch, stop, busy: () => contexts.size > 0 || pins.size > 0 || gateway.busy(), idleExpired: () => Date.now() >= idleDeadline };
    } catch (error) { await retire(apiId, stop); throw error; }
  };
  const ensure = async (apiId: string, signal = currentSecurityContext()?.signal) => {
    await retiring.get(apiId);
    signal?.throwIfAborted();
    if (stopped) throw new Error("Backend runtime is stopping");
    let generation = instances.get(apiId);
    if (!generation) {
      const ready = withSecurityContext({ ...currentSecurityContext()!, signal: undefined }, () => start(apiId));
      const created: Generation = { ready, waiters: 0 };
      generation = created;
      instances.set(apiId, created);
      void ready.then(instance => { created.instance = instance; },
        () => { if (instances.get(apiId) === created) instances.delete(apiId); });
    }
    generation.waiters++;
    try {
      const ready = await waitFor(generation.ready, signal);
      signal?.throwIfAborted();
      ready.touch();
      return ready;
    } finally { generation.waiters--; }
  };
  return {
    prepare: async (apiId: string, signal?: AbortSignal) => { await ensure(apiId, signal); },
    async retain(apiId: string) {
      const instance = await ensure(apiId), id = randomUUID(); instance.pins.add(id);
      return () => { instance.pins.delete(id); instance.touch(); };
    },
    async invoke(apiId: string, path: string, body: unknown, signal: AbortSignal) {
      const instance = await ensure(apiId, signal), id = randomUUID();
      instance.contexts.set(id, { ...currentSecurityContext()!, signal });
      try {
        const url = new URL(path, instance.origin);
        if (url.origin !== instance.origin) throw new Error("Invalid service URL");
        return await readServiceResponse(await fetch(url, { method: "POST", body: JSON.stringify(body),
          headers: { "content-type": "application/json", "x-pinory-context": id }, signal, redirect: "manual" }));
      } finally { instance.contexts.delete(id); instance.touch(); }
    },
    async openSocket(apiId: string, path: string, headers: IncomingHttpHeaders, signal: AbortSignal) {
      const instance = await ensure(apiId, signal), id = randomUUID();
      instance.contexts.set(id, { ...currentSecurityContext()!, signal });
      try {
        const opened = await openBusinessSocket(instance.origin, path, headers, signal, id);
        opened.socket.once("close", () => { instance.contexts.delete(id); instance.touch(); });
        return opened;
      } catch (error) { instance.contexts.delete(id); instance.touch(); throw error; }
    },
    async releaseIdle() {
      for (const [apiId, generation] of instances) {
        const instance = generation.instance;
        if (instance && !generation.waiters && !instance.busy() && instance.idleExpired()) await retire(apiId, instance.stop);
      }
    },
    async handle(apiId: string, request: IncomingMessage, response: ServerResponse, signal: AbortSignal) {
      const instance = await ensure(apiId, signal), key = randomUUID();
      instance.touch();
      instance.contexts.set(key, { ...currentSecurityContext()!, signal });
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) if (value !== undefined && !["host", "authorization", "cookie", "connection", "transfer-encoding", "keep-alive", "upgrade", "trailer", "te", "proxy-authorization", "x-pinory-context", "x-pinory-token", "content-length"].includes(name)) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      headers.set("x-pinory-context", key);
      headers.set("accept-encoding", "identity");
      const body = request.method === "GET" || request.method === "HEAD" ? undefined : Readable.toWeb(request);
      try {
        const url = new URL(request.url ?? "/", instance.origin);
        // Browser-controlled absolute URLs must never turn the proxy into an SSRF endpoint.
        if (url.origin !== instance.origin) throw new Error("Invalid backend request URL");
        const result = await fetch(url, { method: request.method, headers, body: body as BodyInit,
          ...(body ? { duplex: "half" } : {}), signal, redirect: "manual" } as RequestInit);
        const resultHeaders = new Headers(result.headers);
        for (const name of ["connection", "transfer-encoding", "keep-alive", "set-cookie"]) resultHeaders.delete(name);
        if (resultHeaders.has("content-encoding")) { resultHeaders.delete("content-encoding"); resultHeaders.delete("content-length"); }
        const location = resultHeaders.get("location");
        if (location) {
          const target = new URL(location, url);
          if (target.origin === instance.origin) {
            // A package-relative redirect works through every public route without leaking the private port.
            const directory = url.pathname.endsWith("/") ? url.pathname : posix.dirname(url.pathname);
            const targetDirectory = target.pathname.endsWith("/") ? target.pathname : posix.dirname(target.pathname);
            const relativeDirectory = posix.relative(directory, targetDirectory);
            const leaf = target.pathname.endsWith("/") ? "" : posix.basename(target.pathname);
            resultHeaders.set("location", "./" + (relativeDirectory ? relativeDirectory + "/" : "") + leaf + target.search + target.hash);
          }
        }
        response.writeHead(result.status, Object.fromEntries(resultHeaders));
        if (result.body) {
          const reader = result.body.getReader();
          const cancel = () => { void reader.cancel().catch(() => {}); }; response.once("close", cancel);
          try { for (;;) { const item = await reader.read(); if (item.done || response.destroyed) break;
            if (!response.write(item.value)) await Promise.race([once(response, "drain"), once(response, "close")]);
          } } finally { response.off("close", cancel); await reader.cancel().catch(() => {}); reader.releaseLock(); }
        }
        response.end();
      } finally { instance.contexts.delete(key); instance.touch(); }
    },
    async stop() { stopped = true; await Promise.allSettled([...instances.values()].map(async generation => (await generation.ready).stop()).concat([...retiring.values()])); instances.clear(); }
  };
}

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket } from "ws";

const root = mkdtempSync(join(tmpdir(), "pinory-http-services-"));
process.env.PINORY_HOME = join(root, "home");
const modules = await import("./extension-module-host.ts");
const background = await import("./extension-background.ts");
const { writeProjectRuntimeSettings } = await import("./project-settings.ts");
const { reconcileProjectPluginServices, stopAllProjectPluginServices } = await import("./extension-service-supervisor.ts");
const { callExtensionHttpApi } = await import("../server/extension-server-api.ts");
const { createRequestLifetime, extensionHttpTimeoutMs, extensionPreparationTimeoutMs } = await import("../server/request-lifecycle.ts");
const { upgradeExtensionBusiness } = await import("../server/extension-websocket-bridge.ts");
const { openAppConnection, closeAppConnection, invalidateAppConnections, subscribeApp } = await import("./apps/service.ts");
const projects: { id: string; path: string }[] = [];
after(async () => {
  invalidateAppConnections(); await stopAllProjectPluginServices(projects as any, "shutdown");
  await background.stopExtensionBackground(); await modules.disposeExtensionModules();
  (await import("./security/runtime.ts")).clearSecurityRuntime();
  await (await import("./security/audit.ts")).flushSecurityAuditLogs();
  (await import("./control-plane/index.ts")).closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
async function waitFor(check: () => boolean | Promise<boolean>, timeout = 15_000) {
  const until = Date.now() + timeout;
  while (!await check()) { assert.ok(Date.now() < until, "lifecycle did not settle"); await delay(25); }
}

test("HTTP and WebSocket reconnects cannot restart a failed App install; a fresh view can retry", { timeout: 40_000 }, async t => {
  const { ExecutionRunner } = await import("./security/runner.ts");
  const id = "prepare-once", projectDir = join(root, id), packagePath = join(projectDir, ".pi/apps", id);
  mkdirSync(packagePath, { recursive: true });
  writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted", executionMode: "host-unrestricted" });
  writeFileSync(join(packagePath, "index.html"), "<main>Fixture</main>");
  writeFileSync(join(packagePath, "app.json"), JSON.stringify({ id,
    apps: [{ id: "main", label: id, entry: "index.html", connection: "page", instanceScope: "project" }],
    serverApis: { business: { transport: "http", process: { command: "python", entry: "./backend.mjs",
      environment: { language: "python", dependencies: { lockFiles: { default: "requirements.lock" } } } } } } }));
  writeFileSync(join(packagePath, "requirements.lock"), "");
  const script = join(packagePath, "backend.mjs");
  writeFileSync(script, `import {createServer} from 'node:http';
    const server=createServer((req,res)=>res.end('ready'));
    server.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:server.address().port})));`);
  let installs = 0, probes = 0;
  const original = ExecutionRunner.prototype.run;
  t.mock.method(ExecutionRunner.prototype, "run", async function (this: InstanceType<typeof ExecutionRunner>, request: Parameters<typeof original>[0]) {
    if (!request.arguments?.some(arg => arg.endsWith("runtime-worker.mjs"))) return original.call(this, request);
    const input = JSON.parse(String(request.stdin));
    if (!input.allowDependencyInstall) {
      probes++;
      return { code: 75, stdout: "", stderr: JSON.stringify({ code: "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED", language: "python", networkRequired: true }) };
    }
    installs++;
    if (installs === 1) return { code: 1, stdout: "", stderr: JSON.stringify({
      code: "EXTENSION_DEPENDENCY_INSTALL_FAILED", missingBytes: 123456, message: "internal installer details" }) };
    return { code: 0, stderr: "", stdout: JSON.stringify({ executable: process.execPath, args: [script], env: {} }) };
  });
  const open = (receipt?: string) => openAppConnection(projectDir, id, id + ":main", receipt);
  let view = open();
  const server = createServer((request, response) => {
    void callExtensionHttpApi({ projectDir, extensionId: id, extensionKind: "app", apiId: "business",
      appConnectionId: view.instanceId, request, response, url: new URL(request.url!, "http://localhost") })
      .catch(() => response.writeHead(503).end());
  });
  server.on("upgrade", (request, socket, head) => {
    if (!upgradeExtensionBusiness(request, socket, head, { findProject: () => ({ path: projectDir }), authenticated: () => false })) socket.destroy();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const http = async () => { const response = await fetch(origin); await response.text(); return response.status; };
  const socket = async () => {
    const ws = new WebSocket(origin.replace("http:", "ws:") + `/api/apps/view/${view.instanceId}/_api/business/ws`, { origin: "null", handshakeTimeout: 5000 });
    try { await assert.rejects(once(ws, "open"), /hang up|ECONNRESET/); } finally { ws.terminate(); }
  };
  try {
    // No notification subscriber when the installer fails.
    await socket();
    assert.equal(installs, 1);
    view = open(view.resumeToken);
    const states: Array<import("../shared/extension-runtime.ts").DependencyPreparation | undefined> = [];
    const detach = subscribeApp(view.token, event => { if (event.type === "dependency-preparation") states.push(event.preparation); });
    assert.deepEqual(states.at(-1), { phase: "online", elapsedMs: 0, failure: "storage", missingBytes: 123456, progress: undefined });
    await socket();
    assert.equal(await http(), 503);
    assert.deepEqual([probes, installs], [1, 1]);
    const previous = view;
    view = open();
    try {
      assert.equal(await http(), 200);
      assert.deepEqual([probes, installs], [2, 2]);
      assert.equal(states.at(-1), undefined, "a successful explicit retry releases all views of the backend");
    } finally { detach(); closeAppConnection(previous.token); }
  } finally {
    closeAppConnection(view.token);
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await modules.disposeExtensionModules(packagePath);
  }
});

test("process HTTP waits for readiness before dispatch; cancellation and business timeout use the same lifetime", { timeout: 40_000 }, async () => {
  const serve = async (name: string) => {
    const id = `deadline-${name}`, projectDir = join(root, id), packagePath = join(projectDir, ".pi/apps", id);
    const data = join(projectDir, ".pi/data", `app.${id}`), started = join(data, "started");
    const allowReady = join(data, "ready"), writes = join(data, "writes");
    mkdirSync(packagePath, { recursive: true });
    writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted", executionMode: "host-unrestricted" });
    writeFileSync(join(packagePath, "index.html"), "<p>Process fixture</p>");
    writeFileSync(join(packagePath, "app.json"), JSON.stringify({ id,
      apps: [{ id: "main", label: id, entry: "index.html", connection: "page", instanceScope: "project" }],
      serverApis: { business: { transport: "http", process: { command: process.execPath, entry: "./backend.mjs" } } } }));
    writeFileSync(join(packagePath, "backend.mjs"), `
      import {createServer} from 'node:http';
      import {appendFileSync,existsSync,mkdirSync,writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      import {setTimeout as delay} from 'node:timers/promises';
      const data=JSON.parse(process.env.PINORY_DATA_DIRS).default;
      mkdirSync(data,{recursive:true}); writeFileSync(join(data,'started'),'yes');
      while(!existsSync(join(data,'ready'))) await delay(10);
      const server=createServer(async (req,res)=>{
        let body=''; for await (const chunk of req) body+=chunk;
        appendFileSync(join(data,'writes'),body+'\\n');
        if(req.url==='/write') res.end('saved');
      }); server.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:server.address().port})));
    `);
    const phases: number[] = [];
    let finishRequest!: () => void;
    const requestDone = new Promise<void>(done => { finishRequest = done; });
    const server = createServer((request, response) => {
      const lifetime = createRequestLifetime(request, response);
      const url = new URL(request.url!, "http://localhost");
      void callExtensionHttpApi({ projectDir, extensionId: id, extensionKind: "app", apiId: "business", request, response,
        url, businessPath: url.pathname, signal: lifetime.signal, resetTimeout: duration => {
          phases.push(duration);
          // Shorten only the stalled handler's business budget; use real disconnect and timer signals.
          lifetime.resetTimeout(url.pathname === "/hold" && duration === extensionHttpTimeoutMs ? 500 : duration);
        } }).catch(error => {
          if (!response.destroyed && !response.headersSent) response.writeHead(lifetime.timedOut ? 504 : 500).end(String(error));
        }).finally(() => { lifetime.dispose(); finishRequest(); });
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    async function close() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await modules.disposeExtensionModules(packagePath);
    }
    return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, started, allowReady, writes, phases, requestDone, close };
  };

  const ready = await serve("ready");
  try {
    const first = fetch(ready.origin + "/write", { method: "POST", body: "first" });
    void first.catch(() => {});
    await Promise.race([waitFor(() => existsSync(ready.started)), first.then(async response => {
      throw new Error(`First request ended before readiness: HTTP ${response.status} ${response.ok ? "" : await response.text()}`);
    })]);
    assert.deepEqual(ready.phases, [extensionPreparationTimeoutMs]);
    assert.equal(existsSync(ready.writes), false);
    writeFileSync(ready.allowReady, "");
    assert.equal(await (await first).text(), "saved");
    assert.deepEqual(ready.phases, [extensionPreparationTimeoutMs, extensionHttpTimeoutMs]);

    const stalled = await fetch(ready.origin + "/hold", { method: "POST", body: "stalled" });
    assert.equal(stalled.status, 504);
    await stalled.text();
    assert.equal(readFileSync(ready.writes, "utf8"), "first\nstalled\n", "timing out never replays a dispatched write");
  } finally { await ready.close(); }

  const cancelled = await serve("cancelled");
  try {
    const controller = new AbortController();
    const request = fetch(cancelled.origin + "/write", { method: "POST", body: "must not run", signal: controller.signal });
    void request.catch(() => {});
    await waitFor(() => existsSync(cancelled.started));
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
    await cancelled.requestDone;
    writeFileSync(cancelled.allowReady, "");
    const next = await fetch(cancelled.origin + "/write", { method: "POST", body: "next" });
    assert.equal(await next.text(), "saved");
    assert.equal(readFileSync(cancelled.writes, "utf8"), "next\n");
    assert.deepEqual(cancelled.phases, [extensionPreparationTimeoutMs, extensionPreparationTimeoutMs, extensionHttpTimeoutMs]);
  } finally { await cancelled.close(); }
});

for (const processBackend of [false, true]) test(`HTTP ${processBackend ? "process" : "module"}: scheduled work, WebSocket and continuous receiver obey lifecycle boundaries`, { timeout: 45_000 }, async () => {
  const id = processBackend ? "process-work" : "module-work", projectDir = join(root, id), packagePath = join(processBackend ? process.env.PINORY_HOME! : projectDir, ".pi/apps", id);
  mkdirSync(join(projectDir, ".pi"), { recursive: true });
  mkdirSync(packagePath, { recursive: true }); projects.push({ id, path: projectDir });
  writeProjectRuntimeSettings(projectDir, { approvalMode: "trusted", executionMode: "host-unrestricted" });
  const settings = (enabled: boolean) => writeFileSync(join(projectDir, ".pi/settings.json"), JSON.stringify({
    apps: { entries: { [id]: { enabled: true, backgroundEnabled: enabled } } } }));
  settings(true); writeFileSync(join(packagePath, "index.html"), "<html>fixture</html>");
  const manifest = { id, lifecycle: "project", apps: [{ id: "main", label: id, entry: "index.html", connection: "page", instanceScope: "project" }],
    serverApis: { business: processBackend ? { transport: "http", process: { command: process.execPath, entry: "./backend.mjs" } }
      : { entry: "./backend.mjs", handler: "http", transport: "http", websocket: "upgrade" } },
    projectServices: { scheduled: { api: "business", mode: "scheduled", start: "/register", run: "/run" },
      receiver: { api: "business", mode: "continuous", start: "/start", stop: "/stop" } } };
  writeFileSync(join(packagePath, "app.json"), JSON.stringify(manifest));
  const moduleHeader = `const host=await import(${JSON.stringify(new URL("../../resources/extension-runtime/pinory-host.ts", import.meta.url).href)});`;
  writeFileSync(join(packagePath, "backend.mjs"), `
    import {createServer} from 'node:http'; import {writeFileSync,mkdirSync} from 'node:fs'; import {join} from 'node:path';
    import {WebSocketServer} from ${JSON.stringify(import.meta.resolve("ws"))};
    let running=false, tick; const stamp=Math.random().toString(36);
    ${processBackend ? "" : moduleHeader}
    ${processBackend ? "" : `const execution=await import(${JSON.stringify(new URL("./security/context.ts", import.meta.url).href)});`}
    async function call(method,params,req) {
      ${processBackend ? `const r=await fetch(process.env.PINORY_HOST_URL+'/v1/call/'+method,{method:'POST',headers:{authorization:'Bearer '+process.env.PINORY_HOST_TOKEN,'content-type':'application/json','x-pinory-context':req.headers['x-pinory-context']||''},body:JSON.stringify(params)});if(!r.ok)throw new Error(await r.text());return (await r.json()).result;`
        : `const api=host.getPinoryHostApi(${JSON.stringify(id)},${JSON.stringify(projectDir)},'app');if(method==='background.schedule')return api.background.schedule(params);`}
    }
    const data=${processBackend ? "JSON.parse(process.env.PINORY_DATA_DIRS).default" : JSON.stringify(join(projectDir, ".pi/data/app." + id))}; mkdirSync(data,{recursive:true});
    async function handle(req,res) {
      let text='';for await(const c of req)text+=c;const body=JSON.parse(text||'{}');
      let result={pid:process.pid,stamp,running};
      if(req.url==='/register'){await call('background.schedule',{serviceId:'scheduled',planId:'one',dueAt:Date.now(),payload:{verified:true}},req);}
      if(req.url==='/run'){writeFileSync(join(data,'result.json'),JSON.stringify({body,pid:process.pid,stamp,project:${JSON.stringify(projectDir)}}));result={nextRunAt:null};}
      if(req.url==='/start'){running=true;tick=setInterval(()=>writeFileSync(join(data,'tick'),'alive'),50);}
      if(req.url==='/stop'){clearInterval(tick);running=false;writeFileSync(join(data,'stopped'),'yes');}
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(result));
    }
    const wss=new WebSocketServer({noServer:true,perMessageDeflate:false});
    function websocket(req,socket,head){const callId=()=>${processBackend ? "req.headers['x-pinory-context']" : "execution.currentSecurityContext()?.extensionCallId"};wss.handleUpgrade(req,socket,head,ws=>{
      ws.send(JSON.stringify({pid:process.pid,stamp,data,url:req.url,headers:req.headers,callId:callId()}));
      ws.on('message',(data,binary)=>ws.send(!binary&&data.toString()==='__context__'?JSON.stringify({callId:callId()}):data,{binary}));
    });}
    export async function http({context:{request,response}}){await handle(request,response);}
    export function upgrade({context:{request,socket,head}}){websocket(request,socket,head);}
    ${processBackend ? `const server=createServer((req,res)=>void handle(req,res).catch(e=>res.writeHead(500).end(String(e))));server.on('upgrade',websocket);server.listen(0,'127.0.0.1',()=>console.log('PINORY_READY '+JSON.stringify({port:server.address().port})));` : ""}
  `);
  const server = createServer((request, response) => {
    void callExtensionHttpApi({ projectDir, extensionId: id, extensionKind: "app", apiId: "business", request, response,
      url: new URL(request.url!, "http://localhost"), businessPath: request.url! }).catch(error => response.destroy(error));
  });
  server.on("upgrade", (request, socket, head) => {
    if (!upgradeExtensionBusiness(request, socket, head, { findProject: () => ({ path: projectDir }), authenticated: () => false })) socket.destroy();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const connection = openAppConnection(projectDir, id, id + ":main");
  let ws: WebSocket | undefined;
  try {
    await background.startExtensionBackground();
    await reconcileProjectPluginServices([{ id, path: projectDir }] as any, "reload");
    const resultFile = join(projectDir, ".pi/data/app." + id, "result.json");
    try { await waitFor(() => existsSync(resultFile)); }
    catch (error) {
      const { DatabaseSync } = await import("node:sqlite"), { projectBackgroundDb } = await import("./paths.ts");
      const db = new DatabaseSync(projectBackgroundDb(projectDir), { readOnly: true });
      try { throw new Error(String(error) + JSON.stringify(db.prepare("SELECT state,error FROM executions").all())); }
      finally { db.close(); }
    }
    const job = JSON.parse(readFileSync(resultFile, "utf8"));
    assert.equal(job.project, projectDir); assert.deepEqual(job.body.payload, { verified: true });
    const tickFile = join(projectDir, ".pi/data/app." + id, "tick");
    await waitFor(() => existsSync(tickFile));
    const state = await (await fetch(origin + "/state")).json(); assert.equal(state.stamp, job.stamp);
    // The browser uses the same business address, with no direct backend port.
    const address = origin.replace("http:", "ws:") + `/api/apps/view/${connection.instanceId}/_api/business/echo?value=1`;
    async function rejected(address: string, origin: string, pattern: RegExp) {
      const denied = new WebSocket(address, { origin, handshakeTimeout: 5000 });
      try { await assert.rejects(once(denied, "open"), pattern); } finally { denied.terminate(); }
    }
    await rejected(address, "https://outside.invalid", /403/);
    const panel = origin.replace("http:", "ws:") + `/api/extensions/http/app/${id}/${id}/business/echo`;
    await rejected(panel, "null", /403/);
    await rejected(panel, origin, /401/);
    await rejected(address.replace(connection.instanceId, "unknown-view"), "null", /hang up/);
    ws = new WebSocket(address, "fixture", { origin: "null", headers: { cookie: "pinory_auth=must-not-leak", authorization: "must-not-leak", "x-pinory-context": "forged" } });
    const [greeting] = await Promise.all([once(ws, "message"), once(ws, "open")]);
    const meta = JSON.parse(String(greeting[0]));
    assert.equal(meta.stamp, state.stamp); assert.equal(meta.url, "/echo?value=1");
    assert.equal(meta.headers.cookie, undefined); assert.equal(meta.headers.authorization, undefined); assert.notEqual(meta.headers["x-pinory-context"], "forged");
    assert.equal(ws.protocol, "fixture");
    const identity = once(ws, "message"); ws.send("__context__");
    assert.equal(JSON.parse(String((await identity)[0])).callId, meta.callId, "message callbacks must retain this connection's execution context");
    const pong = once(ws, "pong"); ws.ping("control-frame"); assert.equal(String((await pong)[0]), "control-frame");
    for (const message of ["hello", Buffer.alloc(180_000, 42)]) {
      const reply: Promise<any[]> = once(ws, "message"); ws.send(message); const [data, binary] = await reply;
      assert.equal(binary, typeof message !== "string"); assert.deepEqual(Buffer.from(data as any), Buffer.from(message));
    }
    // An explicit user retry opens a new socket without replaying prior writes.
    const disconnected = once(ws, "close"); ws.terminate(); await disconnected;
    ws = new WebSocket(address, "fixture", { origin: "null" });
    const [resumed] = await Promise.all([once(ws, "message"), once(ws, "open")]);
    const resumedMeta = JSON.parse(String(resumed[0])); assert.equal(resumedMeta.stamp, state.stamp);
    const resumedIdentity = once(ws, "message"); ws.send("__context__");
    assert.equal(JSON.parse(String((await resumedIdentity)[0])).callId, resumedMeta.callId);
    if (processBackend) {
      const otherDir = join(root, "second-project"); mkdirSync(join(otherDir, ".pi"), { recursive: true });
      writeProjectRuntimeSettings(otherDir, { approvalMode: "trusted", executionMode: "host-unrestricted" });
      const otherView = openAppConnection(otherDir, "second", id + ":main");
      const other = new WebSocket(address.replace(connection.instanceId, otherView.instanceId), "fixture", { origin: "null" });
      try {
        const [greeting] = await Promise.all([once(other, "message"), once(other, "open")]);
        const identity = JSON.parse(String(greeting[0]));
        assert.notEqual(identity.pid, state.pid); assert.notEqual(identity.stamp, state.stamp);
        assert.equal(identity.data, join(otherDir, ".pi/data/app." + id));
      } finally { const closed = once(other, "close"); closeAppConnection(otherView.token); await closed; }
    }
    // A receiver's default denied-network boundary can differ from foreground
    // HTTP. Its explicit lease, rather than matching the foreground PID, owns it.
    const receiver = [...globalThis.__pinoryProjectPluginServices!.values()].find(service => service.pluginId === id && service.serviceId === "receiver")!;
    await receiver.worker!.rpc.call("extension.releaseIdleBackends");
    rmSync(tickFile); await waitFor(() => existsSync(tickFile));
    const closed = once(ws, "close"); closeAppConnection(connection.token); await closed;
    rmSync(tickFile); await waitFor(() => existsSync(tickFile));
    settings(false); await reconcileProjectPluginServices([{ id, path: projectDir }] as any, "reload");
    assert.equal(readFileSync(join(projectDir, ".pi/data/app." + id, "stopped"), "utf8"), "yes");
    await modules.disposeExtensionModules(packagePath);
    assert.equal(modules.extensionModuleStatus(packagePath).instances.length, 0);
    assert.equal(modules.extensionModuleStatus(packagePath).retiring, 0);
    if (processBackend) assert.throws(() => process.kill(state.pid, 0), /ESRCH/);
  } finally {
    ws?.terminate(); closeAppConnection(connection.token); await stopAllProjectPluginServices([{ id, path: projectDir }] as any, "shutdown");
    await background.removeExtensionBackground({ projectDir }); await modules.disposeExtensionModules(packagePath);
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

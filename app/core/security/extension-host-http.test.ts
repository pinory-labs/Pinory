import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { createExtensionHostHttp } from "./extension-host-http.ts";
import { currentSecurityContext, withSecurityContext } from "./context.ts";
import { createWorkerExtensionApi } from "./extension-worker-api.ts";
import type { WorkerRpc } from "./worker-rpc.ts";
import type { PinoryHostApi } from "../extension-host-api.ts";
import { sharedHostMethodNames } from "../extension-host-dispatch.ts";

test("Host API binds identity, rejects expired request context, streams real incremental results and propagates cancellation", async () => {
  let cancelled = false;
  const api = { cwd: "/project", extensionId: "fixture", extensionKind: "app", data: { project: "/private" }, ai: {
    async generate(options: any) {
      assert.equal(currentSecurityContext()?.extensionCallId, "bound");
      options.onText("first");
      try { await delay(2000, undefined, { signal: options.signal }); }
      catch { cancelled = true; throw new Error("cancelled"); }
      return { text: "firstlast" };
    }
  } } as unknown as PinoryHostApi;
  const gateway = createExtensionHostHttp({ api, token: "private", context(key) {
    if (key === "expired") throw new Error("expired"); return { projectDir: "/project", extensionCallId: "bound" };
  } });
  const server = createServer((request, response) => { void gateway.handle(request, response); }); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const headers = { Authorization: "Bearer private", "content-type": "application/json" };
  try {
    assert.equal((await fetch(origin + "/v1/context")).status, 401);
    assert.equal((await fetch(origin + "/v1/context", { headers: { ...headers, "x-pinory-context": "expired" } })).status, 400);
    const context = await (await fetch(origin + "/v1/context", { headers })).json(); assert.equal(context.extensionId, "fixture");
    const spoof = await fetch(origin + "/v1/call/ai.generate", { method: "POST", headers, body: JSON.stringify({ extensionId: "other" }) });
    assert.equal(spoof.status, 400);
    const response = await fetch(origin + "/v1/call/ai.generate", { method: "POST", headers: { ...headers, Accept: "text/event-stream" }, body: "{}" });
    const reader = response.body!.getReader(), first = await reader.read();
    assert.match(Buffer.from(first.value!).toString(), /first/); assert.doesNotMatch(Buffer.from(first.value!).toString(), /event: result/);
    await reader.cancel(); reader.releaseLock();
    for (let tries = 0; !cancelled && tries < 40; tries++) await delay(10);
    assert.equal(cancelled, true);
  } finally { await gateway.stop(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

test("binary uploads preserve bound identity, backpressure, limits and disconnect cancellation", async () => {
  let cancelled = false, release!: () => void, entered!: () => void;
  const started = new Promise<void>(done => { entered = done; });
  const blocked = new Promise<void>(done => { release = done; });
  const api = { cwd: "/project", files: { async upload(input: any) {
    assert.equal(currentSecurityContext()?.extensionCallId, "upload-bound");
    if (input.path === "limit") throw Object.assign(new Error("limit"), { status: 413 });
    let bytes = 0;
    for await (const chunk of input.body) {
      bytes += chunk.length;
      if (input.path === "blocked") {
        entered();
        await Promise.race([blocked, new Promise<void>(done => input.signal.addEventListener("abort", () => { cancelled = true; done(); }, { once: true }))]);
        input.signal.throwIfAborted();
      }
    }
    return { path: input.path, bytes };
  } } } as unknown as PinoryHostApi;
  const gateway = createExtensionHostHttp({ api, token: "private", context: () => ({ projectDir: "/project", extensionCallId: "upload-bound" }) });
  const server = createServer((request, response) => { void gateway.handle(request, response); }); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const headers = { authorization: "Bearer private", "content-type": "application/octet-stream" };
  try {
    const response = await fetch(origin + "/v1/files/upload?path=large", { method: "POST", headers, body: Buffer.alloc(6 * 1024 * 1024) });
    assert.equal(response.status, 200); assert.equal((await response.json()).result.bytes, 6 * 1024 * 1024);
    assert.equal((await fetch(origin + "/v1/files/upload?path=limit", { method: "POST", headers, body: "12345" })).status, 413);
    const controller = new AbortController();
    const pending = fetch(origin + "/v1/files/upload?path=blocked", { method: "POST", headers, body: "x", signal: controller.signal });
    await started; assert.equal(gateway.busy(), true); controller.abort(); await assert.rejects(pending);
    for (let tries = 0; !cancelled && tries < 100; tries++) await delay(10);
    assert.equal(cancelled, true);
    for (let tries = 0; gateway.busy() && tries < 100; tries++) await delay(10);
    assert.equal(gateway.busy(), false);
  } finally { release(); await gateway.stop(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

test('gateway bounds active binary uploads and aborts all of them on stop', async () => {
  let entered=0, cancelled=0;
  const api={files:{async upload(input:any){entered++;await new Promise<void>(done=>input.signal.addEventListener('abort',()=>{cancelled++;done();},{once:true}));input.signal.throwIfAborted();}}} as unknown as PinoryHostApi;
  const gateway=createExtensionHostHttp({api,token:'private',context:()=>({projectDir:'/project'})});
  const server=createServer((request,response)=>{void gateway.handle(request,response);});server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/v1/files/upload?path=blocked';
  const send=()=>fetch(url,{method:'POST',headers:{authorization:'Bearer private'},body:'x'});
  const pending=Array.from({length:8},send);
  try {
    for(let tries=0;entered<8&&tries<100;tries++)await delay(10);
    assert.equal(entered,8);assert.equal((await send()).status,429);assert.equal(entered,8);
    await gateway.stop();
    const responses=await Promise.all(pending);assert.equal(cancelled,8);assert.ok(responses.every(response=>response.status===400));assert.equal(gateway.busy(),false);
  } finally {await gateway.stop();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
});

test("concurrent command starts reserve their IDs before launching and release a failed reservation", async () => {
  let started = 0, release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const api = { cwd: "/project", extensionId: "fixture", extensionKind: "app", data: {}, security: {
    async startCommand() { started++; await gate; throw new Error("fixture startup failure"); }
  } } as unknown as PinoryHostApi;
  const gateway = createExtensionHostHttp({ api, token: "private", context: () => ({ projectDir: "/project" }) });
  const server = createServer((request, response) => { void gateway.handle(request, response); }); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const start = () => fetch(origin + "/v1/call/command.start", { method: "POST", headers: { authorization: "Bearer private", "content-type": "application/json" }, body: JSON.stringify({ id: "one", request: {} }) });
  try {
    const pending = start();
    for (let tries = 0; !started && tries < 100; tries++) await delay(10);
    assert.equal(started, 1);
    const duplicate = await start(); assert.equal(duplicate.status, 400); assert.match(await duplicate.text(), /Invalid command handle/);
    assert.equal(started, 1); release();
    assert.match(await (await pending).text(), /fixture startup failure/);
    assert.match(await (await start()).text(), /fixture startup failure/); assert.equal(started, 2);
  } finally { release(); await gateway.stop(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

test("every published HTTP method uses the bound Worker API rather than a second host implementation", async t => {
  const calls: Array<{ method: string; value: any; sessionId?: string }> = [];
  const context = { projectDir: "/project", extensionCallId: "bound", sessionId: "original-chat" };
  const background = { projectDir: "/project", background: true };
  let bridge: ReturnType<typeof createWorkerExtensionApi>;
  const rpc = { async call(method: string, value: any, options?: { signal?: AbortSignal }) {
    calls.push({ method, value, sessionId: currentSecurityContext()?.sessionId });
    const params = value.params;
    if (method === "ai.generate") {
      assert.ok(options?.signal instanceof AbortSignal);
      await bridge.handle("ai.text", { id: params.streamId, text: "increment" });
    }
    if (method === "agent.start") await bridge.handle("agent.update", { id: params.subscriptionId, work: { requestId: "work-1", status: "completed" } });
    if (method === "activity.update") await bridge.handle("activity.stop", { id: params.cancellationId });
    if (method === "security.startCommand") return { pid: 123 };
    if (method === "security.cleanup" || method === "security.terminate") {
      for (const stream of ["stdout", "stderr"]) await bridge.handle("command.data", { id: params.id, stream, end: true });
    }
    return { ok: true, source: method };
  }, close() {} } as unknown as WorkerRpc;
  bridge = createWorkerExtensionApi(rpc, {
    projectDir: context.projectDir, pluginId: "fixture", pluginPath: "/package",
    resource: { kind: "app", manifest: { id: "fixture" } } as any,
    config: { effective: { example: true } } as any,
    data: { project: "/private", default: "/private" }, requestBound: true
  });
  const { api } = bridge;
  const gateway = createExtensionHostHttp({ api, token: "private", context: key => key === "active" ? context : background });
  const server = createServer((request, response) => { void gateway.handle(request, response); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const headers = { authorization: "Bearer private", "content-type": "application/json", "x-pinory-context": "active" };
  const request = (method: string, body: object, stream = false) => fetch(`${origin}/v1/call/${method}`, {
    method: "POST", headers: { ...headers, ...(stream ? { accept: "text/event-stream" } : {}) }, body: JSON.stringify(body)
  });
  const signal = new AbortController().signal;
  const noop = () => {};
  // Transport fixtures are also exercised as direct module calls. Their downstream
  // identity, arguments and results must survive HTTP serialization unchanged.
  const cases: Array<[string, object, () => unknown]> = [
    ["runtime.context",{},()=>api.runtime.context()],
    ["services.list",{withStatus:true,refresh:true},()=>api.services.list({withStatus:true,refresh:true})],
    ["services.request",{sourceId:"account:store",scope:"market:read",path:"/catalog"},()=>api.services.request({sourceId:"account:store",scope:"market:read",path:"/catalog",signal})],
    ["services.packages",{action:"installed"},()=>api.services.packages({action:"installed"})],
    ["services.authorization",{sourceId:"account:store",action:"inspect"},()=>api.services.authorization({sourceId:"account:store",action:"inspect",signal})],
    ["sessions.list",{agentId:"first"},()=>api.sessions.list({agentId:"first"})],
    ["sessions.read",{agentId:"first",sessionId:"conversation",offset:12,limit:128},()=>api.sessions.read({agentId:"first",sessionId:"conversation",offset:12,limit:128})],
    ["agent.list",{},()=>api.agent.list()],
    ["platform.capabilities", {}, () => api.capabilities()],
    ["files.sources", {action:"list"}, () => api.files.sources({action:"list"})],
    ["files.path", { direction:"native", paths:["quote.md"] }, () => api.files.path({ direction:"native", paths:["quote.md"] })],
    ["files.request", {action:"inspect",paths:["quote.md"]}, () => api.files.request({action:"inspect",paths:["quote.md"]})],
    ["collaboration.start", {messageId:"one",instruction:"Check quote",agents:[{agentId:"other"}]}, () => api.collaboration.start({messageId:"one",instruction:"Check quote",agents:[{agentId:"other"}]})],
    ["collaboration.read", {taskId:"task-one"}, () => api.collaboration.read("task-one")],
    ["collaboration.wait", {taskId:"task-one",branchIds:["branch-one"]}, () => api.collaboration.wait("task-one",["branch-one"])],
    ["collaboration.dispatch", {taskId:"task-one",assignments:[{key:"check",agentId:"other",instruction:"Read quote"}]}, () => api.collaboration.dispatch("task-one",[{key:"check",agentId:"other",instruction:"Read quote"}])],
    ["collaboration.cancel", {taskId:"task-one",branchId:"branch-one"}, () => api.collaboration.cancel("task-one","branch-one")],
    ["config.read", {}, () => api.extensions.readConfigState(api.cwd, api.extensionId, undefined, api.extensionKind)],
    ["data.changed", { sharedFiles: true }, () => api.extensions.notifyDataChanged({ sharedFiles: true })],
    ["background.schedule", { serviceId: "tick", planId: "once", dueAt: 12345 },
      () => api.background.schedule({ serviceId: "tick", planId: "once", dueAt: 12345 })],
    ["background.cancel", { serviceId: "tick", planId: "once" },
      () => api.background.cancel({ serviceId: "tick", planId: "once" })],
    ["background.bindAccount", { namespace: "fixture", accountId: "one" },
      () => api.background.bindAccount({ namespace: "fixture", accountId: "one" })],
    ["background.unbindAccount", { namespace: "fixture", accountId: "one" },
      () => api.background.unbindAccount({ namespace: "fixture", accountId: "one" })],
    ["locks.acquire", { key: "state", wait: false }, () => api.locks.acquire("state", { wait: false, signal })],
    ["locks.release", { lease: "owned-lease" }, () => api.locks.release("owned-lease")],
    ["activity.update", { item: { id: "job", status: "running" }, cancellationId: "remote-job" },
      () => api.activity.update({ id: "job", status: "running" } as any, { onCancel: noop })],
    ["activity.list", {}, () => api.activity.list()],
    ["activity.read", { key: "job" }, () => api.activity.markRead("job")],
    ["activity.cancel", { key: "job" }, () => api.activity.cancel("job")],
    ["agent.capture", { sessionId: "original-chat" }, () => api.agent.capture({ sessionId: "original-chat" })],
    ["agent.release", { originId: "origin-1" }, () => api.agent.release("origin-1")],
    ["agent.start", { text: "work", originId: "origin-1" }, () => api.agent.start({ text: "work", originId: "origin-1", onUpdate: noop })],
    ["agent.read", { requestId: "work-1" }, () => api.agent.read("work-1")],
    ["agent.cancel", { requestId: "work-1" }, () => api.agent.cancel("work-1")],
    ["ai.capture", { sessionId: "original-chat", enabled: true }, () => api.ai.capture({ sessionId: "original-chat", enabled: true })],
    ["ai.generate", { prompt: "hello" }, () => api.ai.generate({ prompt: "hello", signal, onText: noop } as any)],
    ["ai.fork", { sessionId: "original-chat" }, () => api.ai.fork({ sessionId: "original-chat", signal } as any)],
    ["browser.call", { name: "read", args: { tab: "one" }, options: { timeout: 500 } },
      () => api.browser.call("read", { tab: "one" }, { timeout: 500, signal } as any)],
    ["browser.panel", { action: "observe", viewerId: "viewer", payload: { tab: "one" } },
      () => api.browser.panel("observe", "viewer", { tab: "one" }, { signal })],
    ["browser.openDisplay", { ticket: "ticket" }, () => api.browser.openDisplay("ticket")],
    ["browser.readDisplay", { id: "display" }, () => api.browser.readDisplay("display")],
    ["browser.writeDisplay", { id: "display", data: "input" }, () => api.browser.writeDisplay("display", "input")],
    ["browser.closeDisplay", { id: "display" }, () => api.browser.closeDisplay("display")],
    ["interaction.request", { title: "Choose" }, () => api.interaction.request({ title: "Choose", signal } as any)],
    ["secrets.unlock", { provider: "fixture", scope: "user" }, () => api.secrets.unlock({ provider: "fixture", scope: "user", signal })],
    ["command.run", { executable: "node", arguments: ["--version"] },
      () => api.security.runCommand({ projectDir: api.cwd, executable: "node", arguments: ["--version"], signal } as any)]
  ];
  const normalized = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) =>
    ["streamId", "subscriptionId"].includes(key) && item ? "host-generated" : item));
  const covered = cases.map(([method]) => method);
  try {
    for (const [method, body, direct] of cases) await t.test(method, async () => {
      calls.length = 0;
      const directResult = await withSecurityContext(context, direct);
      const expected = normalized(calls);
      calls.length = 0;
      const response = await request(method, body, method === "ai.generate");
      assert.equal(response.status, 200);
      if (method === "ai.generate") {
        const sse = await response.text();
        assert.match(sse, /event: text\ndata: \{"text":"increment"\}/);
        assert.match(sse, /event: result\ndata: \{"ok":true,"source":"ai.generate"\}/);
      } else assert.deepEqual((await response.json()).result, directResult);
      assert.deepEqual(normalized(calls), expected, "HTTP must delegate the same operation with the original request identity");
      for (const call of calls) assert.equal(call.value.callId, "bound");
    });
    await t.test("command handles and events retain instance ownership across requests", async () => {
      const started = await request("command.start", { id: "owned-command", request: { executable: "node", arguments: ["--version"] } });
      assert.deepEqual((await started.json()).result, { id: "owned-command", pid: 123 });
      const start = calls.find(call => call.method === "security.startCommand")!;
      assert.equal(start.value.callId, "bound");
      assert.equal(start.value.params.request.projectDir, api.cwd);
      const id = start.value.params.id;
      await bridge.handle("command.data", { id, stream: "stdout", data: Buffer.from("output").toString("base64") });
      assert.equal((await request("command.write", { id: "owned-command", data: Buffer.from("input").toString("base64") })).status, 200);
      const input = calls.find(call => call.method === "security.stdin")!;
      assert.equal(input.value.params.id, id);
      assert.equal(input.value.callId, undefined, "owned commands use the instance context after their launch request ends");
      assert.equal((await request("command.stop", { id: "owned-command" })).status, 200);
      assert.equal(calls.find(call => call.method === "security.terminate")!.value.params.id, id);
      assert.equal((await request("command.write", { id: "owned-command", data: "" })).status, 400);
      covered.push("command.start", "command.write", "command.stop");
    });
    const events = await fetch(origin + "/v1/events", { headers: { authorization: "Bearer private", "last-event-id": "0" }, signal: AbortSignal.timeout(5000) });
    const reader = events.body!.getReader();
    let received = "";
    try {
      while (!["activity.cancel", "agent.update", "command.output", "command.end"].every(event => received.includes("event: " + event))) {
        const chunk = await reader.read(); assert.equal(chunk.done, false);
        received += Buffer.from(chunk.value!).toString();
      }
    } finally { await reader.cancel(); reader.releaseLock(); }
    assert.match(received, /"id":"remote-job"/);
    assert.match(received, /"requestId":"work-1"/);
    assert.match(received, /"id":"owned-command","stream":"stdout","data":"b3V0cHV0"/);
    const schema = JSON.parse(readFileSync(new URL("../../../docs/public/schemas/host-api-v1.openapi.json", import.meta.url), "utf8"));
    const methods = schema.paths["/v1/call/{method}"].post.parameters.find((item: any) => item.name === "method").schema.enum;
    assert.deepEqual(covered.sort(), methods.sort(), "publishing a Host API method requires transport coverage");
    assert.ok(sharedHostMethodNames.every(method=>covered.includes(method)), "every shared JSON binding has public transport coverage");
    assert.equal((await request("security.enforceExecution", {})).status, 400, "private RPC cannot be reached through the public HTTP method path");
  } finally { await gateway.stop(); await bridge.stop(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

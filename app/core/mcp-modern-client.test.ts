import assert from "node:assert/strict";
import test from "node:test";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { createNetworkMcpClient } from "./mcp-network-client.ts";
import { modernMcpConnection } from "./mcp-modern-client.ts";
import { setImmediate as nextTurn } from "node:timers/promises";
import { mcpWireDefinition } from "./mcp-tool-definition.ts";

test("a fresh stateless connection uses a warm catalog's header bindings without discovery or replay", async () => {
  const methods: string[] = [];
  const definition = mcpWireDefinition({ name: "write", inputSchema: { type: "object",
    properties: { target: { type: "string", "x-mcp-header": "Target" } } } });
  const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp" }, async (input, init) => {
    const req = new Request(input, init), message = await req.json();
    methods.push(message.method);
    if (message.method === "tools/call") {
      assert.equal(req.headers.get("Mcp-Param-Target"), "project");
      assert.equal(message.params._meta.fixture, "kept");
    }
    const result = message.method === "server/discover" ? { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } : { content: [] };
    return Response.json({ jsonrpc: "2.0", id: message.id, result: { resultType: "complete",
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1" } }, ...result } });
  });
  try {
    await connection.connect();
    await connection.callTool({ name: "write", arguments: { target: "project" }, _meta: { fixture: "kept" } }, { toolDefinition: definition });
    assert.deepEqual(methods, ["server/discover", "tools/call"]);
  } finally { await connection.close(); }
});

for (const advertised of [undefined, ["2025-11-25"]]) {
  test(`pinned App MCP rejects ${advertised ? "old discovery versions" : "legacy-only service"} without fallback or tool calls`, async () => {
    const methods: string[] = [];
    const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp", connectionTimeoutMs: 1000 }, async (input, init) => {
      const request = new Request(input, init);
      const message = await request.json() as { id: string; method: string };
      methods.push(message.method);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...(advertised
        ? { result: { resultType: "complete", supportedVersions: advertised, capabilities: { tools: {} } } }
        : { error: { code: -32601, message: "Legacy server has no server/discover" } }) }), { headers: { "content-type": "application/json" } });
    });
    try {
      await assert.rejects(connection.connect(), /version|negotiat|legacy|discover/i);
      assert.deepEqual(methods, ["server/discover"]);
    } finally { await connection.close(); }
  });
}

async function fixture(options: { resources?: boolean; subscribe?: boolean; brokenTools?: boolean } = {}) {
  const methods: string[] = [];
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "capability-fixture", version: "1.0.0" }, {
      supportedProtocolVersions: ["2026-07-28"],
      capabilities: options.subscribe ? { resources: { subscribe: true } } : {},
    });
    if (options.resources) server.registerResource("data", "fixture://data", { mimeType: "text/plain" }, uri => ({
      contents: [{ uri: uri.href, mimeType: "text/plain", text: "Readable without subscriptions" }],
    }));
    if (options.brokenTools) server.registerTool("broken", { inputSchema: {} }, () => { throw new Error("Advertised tool failed"); });
    return server;
  }, { legacy: "reject", keepAliveMs: 0 });
  const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp" }, async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "POST") {
      const message = await request.clone().json() as { method: string };
      methods.push(message.method);
      if (options.brokenTools && message.method === "tools/list") return new Response(JSON.stringify({
        jsonrpc: "2.0", id: (await request.clone().json()).id, error: { code: -32601, message: "Declared tools/list is broken" },
      }), { headers: { "content-type": "application/json" } });
    }
    return handler.fetch(request);
  });
  await connection.connect();
  return { connection, methods };
}

test("modern MCP discovery skips absent optional capabilities without breaking the connection", async () => {
  const { connection, methods } = await fixture();
  try {
    assert.deepEqual(await connection.listTools(), []);
    assert.deepEqual(await connection.listResources!(), { resources: [] });
    await (await connection.listen!(["fixture://data"]))();
    assert.deepEqual(methods, ["server/discover"]);
  } finally { await connection.close(); }
});

test("resource discovery cancellation reaches the transport without replaying the request", async () => {
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let transportCancelled = false, calls = 0;
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: "cancel-fixture", version: "1" }, { supportedProtocolVersions: ["2026-07-28"] });
    server.registerResource("data", "fixture://data", {}, uri => ({ contents: [{ uri: uri.href, text: "data" }] }));
    return server;
  }, { legacy: "reject", keepAliveMs: 0 });
  const connection = await createNetworkMcpClient({ transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://fixture/mcp" }, async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "POST" && (await request.clone().json()).method === "resources/list") {
      calls++; enter();
      return new Promise<Response>((_, reject) => {
        const abort = () => { transportCancelled = true; reject(request.signal.reason); };
        if (request.signal.aborted) abort(); else request.signal.addEventListener("abort", abort, { once: true });
      });
    }
    return handler.fetch(request);
  });
  try {
    await connection.connect();
    const controller = new AbortController();
    const pending = connection.listResources!({ signal: controller.signal });
    await entered; controller.abort();
    await assert.rejects(pending);
    assert.equal(transportCancelled, true);
    assert.equal(calls, 1);
  } finally { await connection.close(); }
});

test("modern MCP resources remain readable when subscription capability is absent", async () => {
  const { connection, methods } = await fixture({ resources: true });
  try {
    assert.deepEqual(await connection.listTools(), []);
    assert.equal((await connection.listResources!()).resources[0]?.uri, "fixture://data");
    const [content] = (await connection.readResource!({ uri: "fixture://data" })).contents;
    assert.ok(content && "text" in content);
    assert.equal(content.text, "Readable without subscriptions");
    await (await connection.listen!(["fixture://data"]))();
    assert.equal(methods.includes("subscriptions/listen"), false);
  } finally { await connection.close(); }
});

test("modern MCP opens and closes resource subscriptions when declared", async () => {
  const { connection, methods } = await fixture({ resources: true, subscribe: true });
  try {
    const stop = await connection.listen!(["fixture://data"]);
    assert.equal(methods.includes("subscriptions/listen"), true);
    await stop();
  } finally { await connection.close(); }
});

test("modern MCP does not hide failures of advertised interfaces", async () => {
  const { connection, methods } = await fixture({ brokenTools: true });
  try {
    await assert.rejects(connection.listTools(), /Declared tools\/list is broken/);
    assert.equal(methods.filter(method => method === "tools/list").length, 1);
  } finally { await connection.close(); }
});

test("modern subscriptions renew remote closure and stop retrying when the owner closes", async t => {
  let remoteClose!: (cause: string) => void, opens = 0, closes = 0;
  const client = {
    setNotificationHandler() {}, getServerCapabilities: () => ({ resources: { subscribe: true } }),
    async listen() { opens++; return { closed: new Promise<string>(resolve => { remoteClose = resolve; }), close: async () => { closes++; remoteClose("local"); } }; },
    async close() {}
  };
  const connection = modernMcpConnection(client as any, { close: async () => {} } as any);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stop = await connection.listen!(["fixture://data"]);
  remoteClose("remote"); await nextTurn();
  t.mock.timers.tick(1000); await nextTurn(); assert.equal(opens, 2);
  remoteClose("remote"); await nextTurn(); await stop();
  t.mock.timers.tick(30000); await nextTurn(); assert.equal(opens, 2); assert.equal(closes, 1);
  await connection.close();
});

test("closing aborts transport before unsubscribe and coalesces concurrent close requests", async () => {
  const order:string[]=[];
  let transportClosed=false;
  const client={setNotificationHandler(){},getServerCapabilities:()=>({resources:{subscribe:true}}),
    async listen(){return{closed:new Promise(()=>{}),close:async()=>{assert.equal(transportClosed,true);order.push("unsubscribe");}};},
    async close(){order.push("client");}};
  const connection=modernMcpConnection(client as any,{close:async()=>{transportClosed=true;order.push("transport");}} as any);
  await connection.listen!(["fixture://data"]);
  await Promise.all([connection.close(),connection.close()]);
  assert.deepEqual(order,["transport","unsubscribe","client"]);
});

test("subscription arriving after connection close is retired without retries", async t => {
  let deliver!:(value:any)=>void,closed=0,opened=0;
  const client={setNotificationHandler(){},getServerCapabilities:()=>({resources:{subscribe:true}}),
    listen(){opened++;return new Promise(resolve=>{deliver=resolve;});},async close(){}};
  const connection=modernMcpConnection(client as any,{close:async()=>{}} as any);
  t.mock.timers.enable({apis:["setTimeout"]});
  const listening=connection.listen!(["fixture://data"]);
  await connection.close();
  deliver({closed:Promise.resolve("remote"),close:async()=>{closed++;}});
  await listening;t.mock.timers.tick(60000);await nextTurn();
  assert.equal(opened,1);assert.equal(closed,1);
});

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type ServerResponse } from "node:http";
import { createMcpConnection, isMcpTimeout } from "./mcp-client.ts";
import { CapabilityBroker, createSystemPrincipal } from "./security/broker.ts";
import { createDefaultSecurityPolicy } from "./security/policy.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
// @ts-expect-error The fixture is deliberately runnable by a plain Node worker.
import { respond } from "./test-fixtures/mcp-server.mjs";

for (const protocolVersion of [undefined, "2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const) {
  const modern = protocolVersion === "2026-07-28";
  const label = protocolVersion ?? "default";
  test(`MCP ${label} starts one worker, paginates, preserves metadata and cancels`, async () => {
    const home = mkdtempSync(join(tmpdir(), "pinory-mcp-"));
    writeProjectRuntimeSettings(home, { executionMode: "host-unrestricted", approvalMode: "off" });
    const log = join(home, "workers.log");
    const client = await createMcpConnection({ transport: "stdio", command: process.execPath,
      args: [fileURLToPath(new URL("./test-fixtures/mcp-server.mjs", import.meta.url)), modern ? "modern" : "legacy", log],
      protocolVersion }, undefined, { projectDir: home });
    try {
      assert.equal(client.backend, "pi");
      assert.equal(client.pid, undefined);
      await client.connect();
      assert.equal(readFileSync(log, "utf8"), "start\n");
      assert.deepEqual((await client.listTools()).map(tool => tool.name), ["first", "second"]);
      const progress: string[] = [];
      const results = await Promise.all(["A", "B"].map(fixture => client.callTool({
        name: "first", arguments: { requestState: "tool argument" }, _meta: { fixture },
      }, { onprogress: () => progress.push(fixture) })));
      assert.deepEqual(results.map(result => result.structuredContent?.metadata), ["A", "B"]);
      assert.deepEqual(progress.sort(), ["A", "B"]);
      await assert.rejects(client.callTool({ name: "hang" }, { timeout: 40 }), isMcpTimeout);
      const abort = new AbortController();
      const pending = client.callTool({ name: "hang" }, { signal: abort.signal });
      abort.abort();
      await assert.rejects(pending);
      if (modern) await assert.rejects(client.callTool({ name: "input" }), /input|required|Input/i);
      if (modern) {
        await assert.rejects(client.callTool({ name: "mismatch" }));
        assert.equal(readFileSync(log, "utf8").split("\n").filter(line => line === "mismatch").length, 1);
        const uri = "fixture://item";
        assert.equal((await client.listResources!()).resources[0]?.uri, uri);
        assert.deepEqual((await client.readResource!({ uri })).contents, [{ uri, text: "fixture" }]);
        let notify!: (uri: unknown) => void;
        const updated = new Promise<unknown>(resolve => { notify = resolve; });
        const unsubscribe = client.onNotification!(n => { if (n.method === "notifications/resources/updated") notify(n.params?.uri); });
        const stop = await client.listen!([uri]);
        try { assert.equal(await updated, uri); } finally { unsubscribe(); await stop(); }
      }
      assert.equal(readFileSync(log, "utf8").split("\n").filter(line => line === "start").length, 1);
      assert.equal(readFileSync(log, "utf8").split("\n").filter(line => line === "input").length, modern ? 1 : 0);
      await assert.rejects(client.callTool({ name: "disconnect" }));
      assert.equal(readFileSync(log, "utf8").split("\n").filter(line => line === "disconnect").length, 1);
    } finally { await client.close(); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
    assert.equal(client.pid, undefined);
  });

  test(`MCP ${label} Streamable HTTP works without submitting discovery tool calls`, async () => {
    const home = mkdtempSync(join(tmpdir(), "pinory-mcp-http-"));
    writeProjectRuntimeSettings(home, { executionMode: "host-unrestricted", approvalMode: "off" });
    let calls = 0;
    const offeredVersions: string[] = [];
    const server = createServer(async (request, response) => {
      if (request.method !== "POST") { response.writeHead(405).end(); return; }
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const message = JSON.parse(Buffer.concat(chunks).toString());
      if (message.id === undefined) { response.writeHead(202).end(); return; }
      if (message.method === "initialize") offeredVersions.push(message.params.protocolVersion);
      if (message.method === "tools/call") calls++;
      respond(message, (result: unknown) => { response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result)); }, modern);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const client = await createMcpConnection({ transport: "streamable-http", url: `http://127.0.0.1:${port}/mcp`,
      protocolVersion }, undefined, { projectDir: home });
    try {
      assert.equal(client.backend, modern ? "sdk2" : "pi");
      await client.connect();
      assert.deepEqual(offeredVersions, modern ? [] : [protocolVersion ?? "2025-11-25"]);
      assert.equal((await client.listTools()).length, 2);
      assert.equal(calls, 0);
      assert.equal((await client.callTool({ name: "first" })).isError, undefined);
      assert.equal(calls, 1);
    } finally { await client.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
  });
}

test("pinned Pi stdio cancels an in-flight call and reaps its worker on owner close", { timeout: 20_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-mcp-close-"));
  writeProjectRuntimeSettings(home, { executionMode: "host-unrestricted", approvalMode: "off" });
  const log = join(home, "worker.log");
  const client = await createMcpConnection({ transport: "stdio", protocolVersion: "2026-07-28", command: process.execPath,
    args: [fileURLToPath(new URL("./test-fixtures/mcp-server.mjs", import.meta.url)), "modern", log] }, undefined, { projectDir: home });
  try {
    await client.connect();
    const pid = client.pid;
    assert.ok(pid);
    let entered!: () => void;
    const progress = new Promise<void>(resolve => { entered = resolve; }), controller = new AbortController();
    const finished = assert.rejects(client.callTool({ name: "hang" }, { signal: controller.signal, onprogress: entered }));
    await progress;
    controller.abort();
    await finished;
    await client.callTool({ name: "first" });
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["start", "hang", "cancelled", "first"]);
    await Promise.all([client.close(), client.close()]);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally { await client.close(); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
});

test("App stdio rejects a legacy-only service despite its modern manifest declaration", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-old-app-"));
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
  const log = join(root, "methods.jsonl");
  // This process really implements the old handshake, and would accept it if
  // the host fell back after server/discover failed.
  const source = `import {createInterface} from 'node:readline'; import {appendFileSync} from 'node:fs';
    createInterface({input:process.stdin}).on('line', line => { const m=JSON.parse(line); appendFileSync(process.argv[1], m.method+'\\n'); if(m.id===undefined)return;
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,...(m.method==='initialize'
        ? {result:{protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'legacy',version:'1'}}}
        : {error:{code:-32601,message:'Legacy service does not implement server/discover'}})})+'\\n'); });`;
  const client = await createMcpConnection({ transport: "stdio", protocolVersion: "2026-07-28", command: process.execPath,
    args: ["--input-type=module", "-e", source, log], connectionTimeoutMs: 15000 }, undefined, { extensionKind: "app", projectDir: root });
  try {
    await assert.rejects(client.connect(), /version|negotiat|legacy|discover/i);
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["server/discover"]);
  } finally { await client.close(); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("legacy HTTP+SSE connects to a 2024 server with separate receive and POST endpoints", async () => {
  const home = mkdtempSync(join(tmpdir(), "pinory-mcp-sse-"));
  writeProjectRuntimeSettings(home, { executionMode: "host-unrestricted", approvalMode: "off" });
  let stream: ServerResponse | undefined;
  let calls = 0;
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== "Bearer fixture") { response.writeHead(403).end(); return; }
    if (request.method === "GET" && request.url === "/events") {
      stream = response;
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      response.write("event: endpoint\ndata: /messages\n\n");
      return;
    }
    if (request.method !== "POST" || request.url !== "/messages" || !stream) { response.writeHead(404).end(); return; }
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks).toString());
    if (message.method === "tools/call") calls++;
    if (message.method === "initialize") message.params.protocolVersion = "2024-11-05";
    respond(message, (result: unknown) => stream!.write(`event: message\ndata: ${JSON.stringify(result)}\n\n`));
    response.writeHead(202).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const client = await createMcpConnection({ transport: "sse", url: `http://127.0.0.1:${port}/events`, headers: { Authorization: "Bearer fixture" } }, undefined, { projectDir: home });
  try {
    assert.equal(client.backend, "legacy-sse");
    await client.connect();
    assert.deepEqual((await client.listTools()).map(tool => tool.name), ["first", "second"]);
    assert.equal(calls, 0);
    assert.deepEqual((await client.callTool({ name: "first" })).content, [{ type: "text", text: "ok" }]);
    assert.equal(calls, 1);
  } finally { await client.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await flushSecurityAuditLogs(); rmSync(home, { recursive: true, force: true }); }
});

test("strict MCP HTTP refuses a host-side network transport before connecting", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-mcp-strict-http-"));
  try {
    const principal = createSystemPrincipal({
      projectId: projectDir,
      projectPath: projectDir,
      sessionId: "strict-http-session",
      chain: [{ kind: "user", id: "fixture-user" }]
    });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([projectDir]) });
    broker.addGrant({ scope: "session", effect: "allow", capability: "mcp.connect", principalId: "fixture-user", sessionId: "strict-http-session" });
    const authorization = broker.authorize({
      capability: "mcp.connect",
      operation: "streamable-http.start",
      principal,
      resource: { kind: "network", host: "127.0.0.1", direction: "outbound" },
      constraints: { runner: "windows-sandbox", network: "allow", roots: [projectDir] }
    });
    assert.equal(authorization.effect, "allow");
    await assert.rejects(
      () => createMcpConnection(
        { transport: "streamable-http", url: "http://127.0.0.1:1/mcp" },
        undefined,
        {
          projectDir,
          authorization: { request: authorization.snapshot.request, result: authorization },
          constraints: authorization.snapshot.effectiveConstraints
        }
      ),
      /windows-sandbox|生命周期后端/
    );
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

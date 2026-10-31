import { writeProjectRuntimeSettings } from "../project-settings.ts";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./runtime.ts";
import { createRunnerNetworkMcpConnection } from "../mcp-network-worker.ts";
import { createExtensionServiceWorker } from "../../server/extension-service-worker.ts";
import { agentDir, resourcesDir } from "../paths.ts";
import { extensionDataPath } from "../../../resources/extension-runtime/extension-data.ts";
// @ts-expect-error The network fixture is plain Node JavaScript.
import { respond } from "../test-fixtures/mcp-server.mjs";

function fixtureAuthorization(projectDir: string, capability: "mcp.connect" | "plugin.load", broker: CapabilityBroker) {
  const principal = createSystemPrincipal({ projectId: projectDir, projectPath: projectDir, sessionId: "worker-session",
    chain: [{ kind: "project", id: projectDir }, { kind: "plugin", id: "fixture-plugin" }] });
  broker.addGrant({ scope: "session", effect: "allow", principalId: "fixture-plugin", sessionId: "worker-session", capability });
  const request = { capability, operation: "fixture.start", principal,
    resource: { kind: "generic" as const, value: "worker" }, constraints: { cwd: projectDir, roots: [projectDir], runner: "restricted-local" as const, network: "allow" as const } };
  const result = broker.authorize(request); assert.equal(result.effect, "allow"); return { request, result };
}

for (const protocolVersion of [undefined, "2026-07-28", "2024-11-05"] as const) {
  const sse = protocolVersion === "2024-11-05";
  test(`Runner network worker performs ${sse ? "SSE" : protocolVersion ?? "HTTP"} without host fetch`, async () => {
    const root = mkdtempSync(join(tmpdir(), "pinory-network-worker-")); let stream: ServerResponse | undefined; let calls = 0;
    const server = createServer(async (request, response) => {
      if (request.headers.authorization !== "Bearer fixture") { response.writeHead(403).end(); return; }
      if (sse && request.method === "GET" && request.url === "/events") {
        stream = response; response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        response.write("event: endpoint\ndata: /messages\n\n"); return;
      }
      if (request.method !== "POST") { response.writeHead(405).end(); return; }
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      const message = JSON.parse(Buffer.concat(chunks).toString());
      if (message.method === "tools/call") calls++;
      if (sse && message.method === "initialize") message.params.protocolVersion = "2024-11-05";
      if (sse) {
        respond(message, (result: any) => {
          const send = () => stream!.write(`event: message\ndata: ${JSON.stringify(result)}\n\n`);
          if (message.params?._meta?.progressToken !== undefined && result.id !== undefined) setTimeout(send, 10); else send();
        }); response.writeHead(202).end();
      }
      else if (message.id === undefined) response.writeHead(202).end();
      else if (message.params?._meta?.progressToken !== undefined) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        respond(message, (result: unknown) => response.write(`event: message\ndata: ${JSON.stringify(result)}\n\n`), protocolVersion === "2026-07-28"); response.end();
      } else respond(message, (result: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result)), protocolVersion === "2026-07-28");
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    const authorization = fixtureAuthorization(root, "mcp.connect", broker);
    let approvedCalls = 0;
    const connection = createRunnerNetworkMcpConnection({ transport: sse ? "sse" : "streamable-http", protocolVersion,
      url: `http://127.0.0.1:${port}/${sse ? "events" : "mcp"}`, headers: { Authorization: "Bearer fixture" } }, root, authorization, broker,
      async name => { assert.ok(["first", "hang"].includes(name)); approvedCalls++; });
    const hostFetch = globalThis.fetch;
    globalThis.fetch = (() => { throw new Error("Host fetch must not execute"); }) as typeof fetch;
    try {
      assert.equal(connection.pid, undefined); await connection.connect(); assert.equal(typeof connection.pid, "number");
      assert.deepEqual((await connection.listTools()).map(tool => tool.name), ["first", "second"]); assert.equal(calls, 0);
      assert.deepEqual((await connection.callTool({ name: "first" })).content, [{ type: "text", text: "ok" }]);
      assert.equal(calls, 1); assert.equal(approvedCalls, 1);
      const progress: unknown[] = [];
      await connection.callTool({ name: "first" }, { onprogress: value => progress.push(value) });
      assert.equal(progress.length, 1); assert.equal(calls, 2);
      await assert.rejects(connection.callTool({ name: "hang" }, { timeout: 80 }), /timeout|timed out/i);
      const controller = new AbortController();
      const pending = connection.callTool({ name: "hang" }, { signal: controller.signal });
      await new Promise(done => setTimeout(done, 60)); controller.abort(); await assert.rejects(pending, /abort/i);
    } finally {
      globalThis.fetch = hostFetch; await connection.close();
      server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("plugin service binds host project access and extension storage in its worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-plugin-worker-"));
  writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted" });
  const pluginPath = join(root, ".pi", "extensions", "fixture-plugin");
  mkdirSync(pluginPath, { recursive: true });
  const entryPath = join(pluginPath, "plugin.mjs");
  writeFileSync(join(pluginPath, "plugin.json"), JSON.stringify({
    id: "fixture-plugin",
    name: "Fixture plugin",
    projectServices: { service: { entry: "plugin.mjs", start: "start", stop: "stop" } }
  }));
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "fixture-plugin": { enabled: true } } } }));
  writeFileSync(entryPath, `import {writeFileSync} from 'node:fs'; import {join} from 'node:path';
    globalThis.__pinoryFixturePluginImported = true;
    console.log('plugin console output must not corrupt RPC');
    export async function start({pinory,cwd}) {
      writeFileSync(join(pinory.data.default,'service.txt'),cwd);
      await pinory.security.enforceExecution({capability:'file-write',resourceKind:'path',resource:join(pinory.data.default,'state.json')});
      for (const capability of ['app-run','browser-control']) await pinory.security.enforceExecution({capability,resourceKind:'generic',resource:'fixture'});
      let unknownRejected = false; try { await pinory.security.enforceExecution({capability:'unknown-fixture'}); } catch { unknownRejected=true; }
      const result = await pinory.security.runCommand({executable:process.execPath,arguments:['-e','process.stdout.write("command-value")'],capability:'file-read',constraints:{runner:'local'}});
      let rejected = false; try { await pinory.security.runCommand({executable:process.execPath,cwd:join(cwd,'..','outside-project')}); } catch { rejected=true; }
      const origin = await pinory.agent.capture({sessionId:'origin-a',context:{draft:'worker'}});
      await pinory.agent.release(origin.id);
      let originReleased = false; try { await pinory.agent.start({originId:origin.id,text:'must not run'}); } catch { originReleased=true; }
      writeFileSync(join(pinory.data.default,'started.json'),JSON.stringify({pid:process.pid,processCwd:process.cwd(),result,rejected,unknownRejected,origin,originReleased,data:pinory.data}));
    }
    export function stop({pinory}) {writeFileSync(join(pinory.data.default,'stopped'),'yes');}`);
  const runtime = getSecurityRuntime(root);
  const authorization = fixtureAuthorization(root, "plugin.load", runtime.broker);
  runtime.broker.addGrant({ scope: "session", effect: "allow", principalId: "fixture-plugin", sessionId: "worker-session", capability: "process.exec" });
  for (const capability of ["app.load", "browser.control"] as const) {
    runtime.broker.addGrant({ scope: "session", effect: "allow", principalId: "fixture-plugin", sessionId: "worker-session", capability });
  }
  let service: Awaited<ReturnType<typeof createExtensionServiceWorker>> | undefined;
  try {
    service = await createExtensionServiceWorker({ projectDir: root, pluginId: "fixture-plugin", serviceId: "service", pluginPath,
      entryPath, startName: "start", stopName: "stop", authorization });
    const dataDir = extensionDataPath(root, "fixture-plugin");
    await service.start(); const value = JSON.parse(readFileSync(join(dataDir, "started.json"), "utf8"));
    assert.notEqual(value.pid, process.pid); assert.equal((globalThis as any).__pinoryFixturePluginImported, undefined);
    assert.equal(value.result.stdout, "command-value"); assert.equal(value.result.backend, "restricted-local"); assert.equal(value.rejected, true);
    assert.equal(value.unknownRejected, true);
    assert.equal(value.origin.sessionId, "origin-a"); assert.equal(value.originReleased, true);
    assert.equal(value.processCwd, root);
    assert.equal(runtime.approvals.list().length, 0);
    assert.deepEqual(value.data, { project: dataDir, default: dataDir, globalDefaults: extensionDataPath(join(agentDir,".."),"fixture-plugin"), systemDefaults: extensionDataPath(resourcesDir,"fixture-plugin") });
    assert.equal(readFileSync(join(dataDir, "service.txt"), "utf8"), root);
    await service.stop("shutdown"); assert.equal(readFileSync(join(dataDir, "stopped"), "utf8"), "yes"); service = undefined;
  } finally { await service?.stop("shutdown").catch(() => {}); clearSecurityRuntime(root); rmSync(root, { recursive: true, force: true }); }
});

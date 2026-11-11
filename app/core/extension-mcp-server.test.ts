import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionMcpFetch } from "./extension-mcp-server.ts";
import { disposeExtensionModules } from "./extension-module-host.ts";
import { withSecurityContext } from "./security/context.ts";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { flushSecurityAuditLogs } from "./security/audit.ts";
import { createMcpConnection, connectMcpConnection } from "./mcp-client.ts";
import { ProjectExtensionWorker } from "./extension-project-worker.ts";

test("package MCP prepares a cold Worker and slow module graph before protocol probe timeouts", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-mcp-cold-start-"));
  const pkg = join(root, ".pi/extensions/cold-start"); mkdirSync(pkg, { recursive: true });
  const calls = join(pkg, "calls.txt");
  const config = { transport: "streamable-http" as const, entry: join(pkg, "handler.mjs"), handler: "handle",
    protocolVersion: "2026-07-28" as const, connectionTimeoutMs: 1000 };
  writeFileSync(join(pkg, "plugin.json"), JSON.stringify({ id: "cold-start", name: "Cold start", version: "1.0.0",
    mcp: { servers: { main: { ...config, entry: "./handler.mjs" } } } }));
  writeFileSync(join(root, ".pi/settings.json"), JSON.stringify({ plugins: { entries: { "cold-start": { enabled: true } } } }));
  writeProjectRuntimeSettings(root, { approvalMode: "off", executionMode: "host-unrestricted" });
  writeFileSync(config.entry, `import {appendFileSync} from 'node:fs';
    await new Promise(resolve=>setTimeout(resolve,1500));
    appendFileSync(${JSON.stringify(calls)},'module-loaded;');
    export async function handle(request){
    const message=await request.json();appendFileSync(${JSON.stringify(calls)},message.method+';');
    return Response.json({jsonrpc:'2.0',id:message.id,result:{resultType:'complete',supportedVersions:['2026-07-28'],capabilities:{tools:{}}}});
  }`);
  const start = ProjectExtensionWorker.start;
  let starts = 0, preparations = 0, requests = 0;
  t.mock.method(ProjectExtensionWorker, "start", async (...args: Parameters<typeof start>) => {
    starts++;
    await new Promise(resolve => setTimeout(resolve, 1500));
    const worker = await start.apply(ProjectExtensionWorker, args);
    const call = worker.rpc.call;
    t.mock.method(worker.rpc, "call", function (this: typeof worker.rpc, ...rpcArgs: Parameters<typeof call>) {
      if (rpcArgs[0] === "extension.prepare") preparations++;
      if (rpcArgs[0] === "extension.request") requests++;
      return call.apply(this, rpcArgs);
    });
    return worker;
  });
  const execution = { projectDir: root, extensionId: "cold-start", extensionKind: "plugin" as const };
  let connection: Awaited<ReturnType<typeof createMcpConnection>> | undefined;
  try {
    connection = await createMcpConnection(config, undefined, execution);
    await connectMcpConnection(connection, 1000, "Cold MCP connection exceeded its protocol deadline");
    assert.equal(starts, 1, "Preparation and negotiation must share one Worker");
    assert.equal(preparations - requests, 1, "Connection setup must prepare once before the protocol deadline");
    const before = readFileSync(calls, "utf8");
    assert.equal(before.split("module-loaded;").length - 1, 1, "Preparation and negotiation must share one module graph");
    assert.match(before, /server\/discover/);
    await extensionMcpFetch(config, execution).prepare();
    assert.equal(readFileSync(calls, "utf8"), before, "Environment preparation must not invoke package handlers");
  } finally {
    await connection?.close(); await disposeExtensionModules(); await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("package MCP inherits the current invocation limits, never its connection timeout", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-mcp-context-"));
  const directory = join(projectDir, ".pi", "extensions", "context-test"); mkdirSync(directory, { recursive: true });
  const config = { transport: "streamable-http" as const, entry: join(directory, "handler.mjs"), handler: "handle",
    protocolVersion: "2026-07-28" as const, connectionTimeoutMs: 30, requestTimeoutMs: 5000 };
  writeFileSync(join(directory, "plugin.json"), JSON.stringify({ id: "context-test", name: "Context Test", version: "1.0.0",
    mcp: { servers: { test: { ...config, entry: "./handler.mjs" } } } }));
  writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "context-test": { enabled: true } } } }));
  // This fixture imports the host's AsyncLocalStorage instance to inspect invocation limits.
  writeProjectRuntimeSettings(projectDir, { approvalMode: "off", executionMode: "host-unrestricted" });
  writeFileSync(config.entry, 'import {currentSecurityContext} from ' + JSON.stringify(new URL("./security/context.ts", import.meta.url).href) + ';' +
    'export async function handle(){ await new Promise(resolve=>setTimeout(resolve,60)); const c=currentSecurityContext(); return Response.json({limits:c?.constraints,sessionId:c?.sessionId,taskId:c?.taskId}); }');
  const fetch = extensionMcpFetch(config, { projectDir, extensionKind: "plugin", extensionId: "context-test", sessionId: "stale-session",
    constraints: { maxOutputBytes: 10000 } });
  try {
    const first = await withSecurityContext({ projectDir, sessionId: "current-session", taskId: "current-task", constraints: { timeoutMs: 9000 } },
      async () => (await fetch("http://pinory.extension/mcp")).json());
    assert.equal(first.limits.timeoutMs, 9000); assert.equal(first.sessionId, "current-session"); assert.equal(first.taskId, "current-task");
    const second = await withSecurityContext({ projectDir, constraints: { timeoutMs: 500, network: "deny", maxProcesses: 2 } },
      async () => (await fetch("http://pinory.extension/mcp")).json());
    assert.equal(second.limits.timeoutMs, 500); assert.equal(second.limits.network, "deny"); assert.equal(second.limits.maxProcesses, 2);
    const unbounded = await (await fetch("http://pinory.extension/mcp")).json();
    assert.equal(unbounded.limits.timeoutMs, undefined);
    await assert.rejects(withSecurityContext({ projectDir: join(projectDir, "foreign") }, () => fetch("http://pinory.extension/mcp")), /another project/);
  } finally { await disposeExtensionModules(); await flushSecurityAuditLogs(); rmSync(projectDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

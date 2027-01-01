import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = mkdtempSync(join(tmpdir(), "pinory-extension-dispatch-"));
process.env.PINORY_HOME = join(root, "home");
const { agentDir, resourcesDir } = await import("../core/paths.ts");
const { callExtensionServerApi, callExtensionHttpApi } = await import("./extension-server-api.ts");
const { writeProjectRuntimeSettings } = await import("../core/project-settings.ts");
const { getRunnerCapabilities } = await import("../core/security/runner.ts");
const testSupervisorImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();
if (testSupervisorImage) process.env.PINORY_CONTAINER_IMAGE = testSupervisorImage;
const testSupervisorReady = Boolean(testSupervisorImage && getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available));
const isolatedProjects = new Set<string>();
const { beginProjectTransition } = await import("../core/project-execution-gate.ts");
const { withSecurityContext } = await import("../core/security/context.ts");
const { getSecurityRuntime, clearSecurityRuntime } = await import("../core/security/runtime.ts");
after(async () => {
  await (await import("../core/extension-module-host.ts")).disposeExtensionModules();
  const { projectContainers } = await import("../core/security/sandbox/project-containers.ts");
  for (const project of isolatedProjects) await projectContainers.removeProject(project);
  clearSecurityRuntime();
  await (await import("../core/security/audit.ts")).flushSecurityAuditLogs();
  (await import("../core/control-plane/index.ts")).closeControlPlane();
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function fixture(name: string, kind: "app" | "plugin") {
  const projectDir = join(root, name);
  const directory = join(projectDir, ".pi", kind === "app" ? "apps" : "extensions", "sample");
  mkdirSync(directory, { recursive: true });
  const contextModule = new URL("../core/security/context.ts", import.meta.url).href;
  writeFileSync(join(directory, "api.mjs"), `
    import {writeFileSync, createReadStream} from "node:fs";
    import {join} from "node:path";
    import {currentSecurityContext} from ${JSON.stringify(contextModule)};
    const loadedChain = currentSecurityContext()?.chain;
    export function echo({body, context}) {
      if (body.write) writeFileSync(join(context.projectDir, context.extensionKind + ".txt"), body.value);
      if (body.markLoaded) writeFileSync(join(context.projectDir, "module-loaded"), "loaded");
      const execution = currentSecurityContext();
      return {kind: context.extensionKind, id: context.extensionId, value: body.value ?? null,
        chain: execution.chain, loadedChain, roots: execution.constraints?.roots ?? null,
        storage: execution.constraints?.extensionStorage ?? null,
        sessionId: execution.sessionId ?? null, taskId: execution.taskId ?? null, background: execution.background ?? false, processId: process.pid};
    }
    export async function managed({body, context}) {
      await context.pinory.security.enforceExecution({capability: "file-read", source: "system", resource: body.path,
        constraints: body.roots ? {roots: body.roots} : undefined});
      return {ok: true};
    }
    export async function delayed({body}) {
      if (body.startedPath) writeFileSync(body.startedPath, "started");
      await new Promise(resolve => setTimeout(resolve, body.milliseconds));
      return {done: true};
    }
  `);
  // HTTP modules use the public request context and standard Node APIs, never a
  // Windows file URL into Core. That URL is not a portable extension dependency.
  writeFileSync(join(directory, "media.mjs"), `
    import {writeFileSync, createReadStream} from "node:fs";
    import {join} from "node:path";
    export async function media({context}) {
      const {request, response} = context;
      const file = join(context.projectDir, "binary.dat");
      if (request.url.endsWith("?checkHeaders=1")) {
        response.setHeader("Set-Cookie", "pinory_auth=synthetic; Path=/");
        response.end(JSON.stringify({range:request.headers.range,
          hasHostCredentials:Boolean(request.headers.cookie || request.headers["x-pinory-app-connection"])}));
        return;
      }
      if (request.method === "POST") {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        writeFileSync(file, Buffer.concat(chunks)); response.end("saved");
      } else {
        response.setHeader("Content-Type", "application/octet-stream");
        response.setHeader("Content-Disposition", "attachment; filename=binary.dat");
        createReadStream(file).pipe(response);
      }
    }
  `);
  writeFileSync(join(directory, "ui.html"), "<main>fixture</main>");
  writeFileSync(join(directory, `${kind}.json`), JSON.stringify({ id: "sample", name: `Sample ${kind}`,
    ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Sample", entry: "ui.html", server: "main", resourceUri: "ui://fixture/main.html",  instanceScope: "project" }] } : {}),
    serverApis: { echo: { entry: "api.mjs", handler: "echo" }, managed: { entry: "api.mjs", handler: "managed" },
      delayed: { entry: "api.mjs", handler: "delayed" },
      media: { entry: "media.mjs", handler: "media", transport: "http" } } }));
  writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({
    [kind === "app" ? "apps" : "plugins"]: { entries: { sample: { enabled: true } } }
  }));
  writeProjectRuntimeSettings(projectDir, { executionMode: "host-unrestricted", approvalMode: "manual" });
  const call = (apiId: string, body: Record<string, unknown> = {}) => callExtensionServerApi({ projectDir, extensionId: "sample", extensionKind: kind, apiId, body });
  return { projectDir, call };
}

async function httpServer(t: test.TestContext, projectDir: string, kind: "app" | "plugin") {
  const server = createServer((request, response) => {
    void callExtensionHttpApi({ projectDir, extensionId: "sample", extensionKind: kind, apiId: "media",
      request, response, url: new URL(request.url!, "http://localhost") }).catch(error => {
      response.writeHead(400); response.end(error.message);
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/media`;
}

for (const kind of ["app", "plugin"] as const) {
  test(`${kind} RPC waits at the project boundary until the submitted handler finishes`, async () => {
    const { projectDir, call } = fixture(`${kind}-task-boundary`, kind);
    const startedPath = join(projectDir, "delayed-started");
    const running = call("delayed", { milliseconds: 60, startedPath });
    // A fresh project Worker can take longer than 500 ms to boot under the
    // full suite's concurrent load; wait for the handler, not a fast machine.
    const startDeadline = Date.now() + 10_000;
    while (!existsSync(startedPath) && Date.now() < startDeadline)
      await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(existsSync(startedPath), true, "the submitted RPC entered its handler");
    const transition = beginProjectTransition(projectDir);
    try {
      let ready = false;
      void transition.ready.then(() => { ready = true; });
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(ready, false, "the boundary cannot replace a container during a submitted RPC");
      assert.deepEqual(await running, { done: true });
      await transition.ready;
    } finally { transition.release(); }
  });
}

for (const kind of ["app", "plugin"] as const) {
  test(`${kind} JSON and HTTP handlers own their business operations without load approval`, { timeout: 10_000 }, async t => {
    const { projectDir, call } = fixture(`${kind}-direct`, kind);
    for (let i = 0; i < 3; i++) {
      const result = await call("echo", { write: true, value: String(i) }) as Record<string, unknown>;
      assert.equal(result.kind, kind); assert.equal(result.id, "sample");
      assert.deepEqual(result.loadedChain, [{ kind: "project", id: projectDir }, { kind, id: "sample", label: `Sample ${kind}` }]);
      assert.equal(readFileSync(join(projectDir, `${kind}.txt`), "utf8"), String(i));
    }
    const url = await httpServer(t, projectDir, kind);
    const bytes = Buffer.from([0, 127, 255, 42]);
    const uploaded = await fetch(url, { method: "POST", body: bytes, signal: AbortSignal.timeout(3000) });
    assert.equal(uploaded.status, 200); assert.equal(await uploaded.text(), "saved");
    const downloaded = await fetch(url, { signal: AbortSignal.timeout(3000) });
    assert.equal(downloaded.status, 200);
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
    const boundary = await fetch(url + "?checkHeaders=1", {
      headers: { Cookie: "pinory_auth=fixture-session", "X-Pinory-App-Connection": "fixture-view", Range: "bytes=0-1" },
      signal: AbortSignal.timeout(3000)
    });
    assert.equal(boundary.status, 200);
    assert.equal(boundary.headers.has("set-cookie"), false);
    assert.deepEqual(await boundary.json(), { range: "bytes=0-1", hasHostCredentials: false });
    assert.equal(getSecurityRuntime(projectDir).approvals.list().length, 0);
  });

  test(`${kind} dispatch preserves parent identity, independent own storage and host capability boundaries`, async () => {
    const { projectDir, call } = fixture(`${kind}-context`, kind);
    const dataRoot = join(projectDir, ".pi", "data", `${kind}.sample`);
    const chain = [{ kind: "session" as const, id: "original-session" }];
    await withSecurityContext({ projectDir, chain, sessionId: "original-session", taskId: "task-1", background: true,
      constraints: { roots: [projectDir] } }, async () => {
      const result = await call("echo") as Record<string, unknown>;
      assert.deepEqual(result.chain, [...chain, { kind, id: "sample", label: `Sample ${kind}` }]);
      assert.deepEqual(result.roots, [projectDir]);
      assert.deepEqual(result.storage, { kind, id: "sample", data: { project: dataRoot, default: dataRoot, globalDefaults: join(agentDir,"data",`${kind}.sample`), systemDefaults: join(resourcesDir,".pi/data",`${kind}.sample`) } });
      assert.equal(result.sessionId, "original-session"); assert.equal(result.taskId, "task-1");
      assert.equal(result.background, true);
      assert.deepEqual(await call("managed", { path: join(dataRoot, "own.txt") }), { ok: true });
      const pending = call("managed", { path: join(projectDir, "outside-private-data.txt") });
      assert.deepEqual(await pending, { ok: true });
      assert.equal(getSecurityRuntime(projectDir).approvals.list().length, 0, "host policy allows reads within the project boundary");
    });
    await withSecurityContext({ projectDir, constraints: { roots: [] } }, async () => {
      const result = await call("echo") as Record<string, unknown>;
      assert.deepEqual(result.roots, []);
      assert.deepEqual(result.storage, { kind, id: "sample", data: { project: dataRoot, default: dataRoot, globalDefaults: join(agentDir,"data",`${kind}.sample`), systemDefaults: join(resourcesDir,".pi/data",`${kind}.sample`) } });
      assert.deepEqual(await call("managed", { path: join(dataRoot, "own.txt") }), { ok: true });
      await assert.rejects(call("managed", { path: join(dataRoot, "own.txt"), roots: [projectDir] }), /不能扩大/);
    });
    await assert.rejects(withSecurityContext({ projectDir: join(root, "another-project") }, () => call("echo")), /跨越/);
    assert.equal(getSecurityRuntime(projectDir).approvals.list().length, 0);
  });

  test(`${kind} strict execution uses a managed Runner or fails closed before importing`, {
    skip: testSupervisorReady ? false : "Set PINORY_TEST_SUPERVISOR_IMAGE and configure an isolated Runner to execute a real container test"
  }, async t => {
    const { projectDir, call } = fixture(`${kind}-strict`, kind);
    await assert.rejects(withSecurityContext({ projectDir, constraints: { runner: "windows-sandbox" } }, () => call("echo")), /isolation policy/);
    writeProjectRuntimeSettings(projectDir, { executionMode: "project-isolated", approvalMode: "trusted" });
    isolatedProjects.add(projectDir);
    const strictAvailable = testSupervisorReady;
    const strictCall = () => withSecurityContext({ projectDir, constraints: { runner: "restricted-local" } }, () => call("echo", { markLoaded: true }));
    if (strictAvailable) {
      const result = await strictCall() as Record<string, unknown>;
      assert.notEqual(result.processId, process.pid, "strict extension code must run outside the host process");
      assert.equal(readFileSync(join(projectDir, "module-loaded"), "utf8"), "loaded");
    } else {
      await assert.rejects(call("echo", { markLoaded: true }), /isolation policy/);
      await assert.rejects(strictCall(), /isolation policy/);
      assert.equal(existsSync(join(projectDir, "module-loaded")), false);
    }
    const url = await httpServer(t, projectDir, kind);
    if (strictAvailable) {
      const bytes = Buffer.from([0, 127, 255, 42]);
      const uploaded = await fetch(url, { method: "POST", body: bytes, signal: AbortSignal.timeout(30000) });
      const uploadText = await uploaded.text();
      assert.equal(uploaded.status, 200, uploadText); assert.equal(uploadText, "saved");
      const downloaded = await fetch(url, { signal: AbortSignal.timeout(5000) });
      assert.equal(downloaded.status, 200);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
    } else {
      const response = await fetch(url);
      assert.equal(response.status, 400); assert.match(await response.text(), /isolation policy/);
      assert.equal(existsSync(join(projectDir, "module-loaded")), false);
    }
    assert.equal(getSecurityRuntime(projectDir).approvals.list().length, 0);
  });

  test(`${kind} dispatch rejects disabled, undeclared and already aborted requests`, async () => {
    const { projectDir, call } = fixture(`${kind}-unavailable`, kind);
    await assert.rejects(call("not-declared"), /not found/);
    await assert.rejects(callExtensionServerApi({ projectDir, extensionKind: kind, extensionId: "sample", apiId: "echo", body: {}, signal: AbortSignal.abort() }), /abort/i);
    assert.equal(existsSync(join(projectDir, "module-loaded")), false);
    writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({
      [kind === "app" ? "apps" : "plugins"]: { entries: { sample: { enabled: false } } }
    }));
    await assert.rejects(call("echo"), /unavailable/i);
    assert.equal(existsSync(join(projectDir, "module-loaded")), false);
  });
}

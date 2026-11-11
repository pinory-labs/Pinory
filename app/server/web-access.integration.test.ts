import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type OutgoingHttpHeaders } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_SUPERVISOR_IMAGE } from "../core/security/runner-config.ts";

async function isolatedServer(t: test.TestContext, web?: unknown) {
  const home = mkdtempSync(join(tmpdir(), "pinory-web-access-http-"));
  mkdirSync(join(home, ".pi"));
  writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify({ pinory: web === undefined ? {} : { web } }));
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(done => socket.close(() => done()));
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval", `
    await import(${JSON.stringify(new URL("./server.ts", import.meta.url).href)});
    const { secretBroker } = await import(${JSON.stringify(new URL("../core/secret-broker.ts", import.meta.url).href)});
    const token = secretBroker().registerRuntime({ projectId: "test", projectPath: process.env.PINORY_HOME,
      pluginId: "test-plugin", runtimeId: "test-runtime", permissions: [] });
    process.send({ token });
  `], { windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"], env: {
    ...process.env, PINORY_HOME: home, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(port), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1"
  } });
  let output = "";
  child.stdout!.on("data", chunk => { output += chunk; });
  child.stderr!.on("data", chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) { child.kill(); await once(child, "exit"); }
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const ready = await Promise.race([
    once(child, "message").then(([message]) => message as { token: string }),
    once(child, "exit").then(() => { throw new Error(`Isolated server failed: ${output}`); }),
    new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error(`Startup timed out: ${output}`)), 45_000); timer.unref(); })
  ]);
  let cookie = "";
  function api(path: string, host: string, headers: OutgoingHttpHeaders = {}, body?: unknown) {
    return new Promise<{ status: number; body: string }>((done, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path, method: body === undefined ? "GET" : "POST",
        headers: { host, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers } }, res => {
        const issued = res.headers["set-cookie"]?.[0];
        if (issued) cookie = issued.split(";")[0]!;
        let responseBody = "";
        res.on("data", chunk => { responseBody += chunk; });
        res.on("end", () => done({ status: res.statusCode!, body: responseBody }));
      });
      req.on("error", reject);
      req.setTimeout(30_000, () => req.destroy(new Error(`Host policy request timed out: ${path} (${host})`)));
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      assert.equal((await api("/api/auth/status", web === undefined ? "fnos:30143" : "studio.pinory.example")).status, 200);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ECONNREFUSED" || child.exitCode !== null || Date.now() >= deadline) throw error;
      await new Promise(done => setTimeout(done, 50));
    }
  }
  assert.equal((await api("/api/auth/setup", web === undefined ? "fnos:30143" : "studio.pinory.example", {}, {
    username: "test-owner", password: "temporary test password"
  })).status, 200);
  return { api, home, token: ready.token };
}

test("fresh installation accepts NAS hostnames and mapped IPs without changing global settings", { timeout: 60_000 }, async t => {
  const { api, home } = await isolatedServer(t);
  for (const host of ["fnos:30143", "other-nas.local:30143", "nas.home.arpa:30143", "192.168.1.100:30143", "100.87.243.39:30143"]) {
    for (const path of ["/api/health", "/api/auth/status", "/api/projects"]) {
      assert.equal((await api(path, host)).status, 200, `${host}: ${path}`);
    }
  }
  assert.equal((await api("/api/health", "attacker.example:30143")).status, 403);
  assert.equal((await api("/api/health", "fnos.local.attacker.example:30143")).status, 403);
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".pi", "settings.json"), "utf8")), { pinory: {} });
});

test("strict web hosts preserve the authenticated private worker channel", { timeout: 60_000 }, async t => {
  const { api, home, token } = await isolatedServer(t, {
    allowLocalHosts: false, allowedHosts: ["studio.pinory.example"], deniedHosts: ["127.0.0.1", "localhost"]
  });
  for (const host of ["127.0.0.1", "localhost", "unknown.example"]) {
    for (const path of ["/", "/api/health", "/api/auth/status"]) {
      assert.equal((await api(path, host)).status, 403, `${host}: ${path}`);
    }
  }
  const workerPath = "/api/_secret-broker/task/start";
  const taskInput = { runtimeId: "test-runtime" };
  for (const headers of [{}, { authorization: "Bearer invalid" }, { cookie: "pinory_auth=token:web-login" }]) {
    assert.equal((await api(workerPath, "127.0.0.1", headers, taskInput)).status, 401);
  }
  const workerHeaders = { authorization: `Bearer ${token}` };
  for (const forwarded of [{ forwarded: "for=192.0.2.1" }, { "x-forwarded-for": "192.0.2.1" }, { "x-forwarded-host": "studio.pinory.example" }]) {
    assert.equal((await api(workerPath, "127.0.0.1", { ...workerHeaders, ...forwarded }, taskInput)).status, 403);
  }
  const started = await api(workerPath, "127.0.0.1", workerHeaders, taskInput);
  assert.equal(started.status, 200);
  const taskId = JSON.parse(started.body).task.id;
  assert.equal((await api("/api/_secret-broker/task/end", "127.0.0.1", workerHeaders, { ...taskInput, taskId })).status, 200);
  assert.equal((await api("/api/health", "127.0.0.1", workerHeaders)).status, 403);
  // Runner settings use only this server's temporary home, never the live service.
  const host = "studio.pinory.example";
  const initialRunner = await api("/api/security/runner-status", host);
  assert.equal(initialRunner.status, 200);
  assert.deepEqual(JSON.parse(initialRunner.body).config, { runtime: "auto", image: DEFAULT_SUPERVISOR_IMAGE, network: "bridge", dnsServers: [], probeTarget: "" });
  const invalidRunner = await api("/api/security/runner-config", host, {}, { runtime: "powershell", image: "--privileged" });
  assert.equal(invalidRunner.status, 400);
  const savedRunner = await api("/api/security/runner-config", host, {}, { runtime: "docker", image: "pinory-fixture:local" });
  assert.equal(savedRunner.status, 200, savedRunner.body);
  assert.deepEqual(JSON.parse(savedRunner.body).config, { runtime: "docker", image: "pinory-fixture:local", network: "bridge", dnsServers: [], probeTarget: "" });
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".pi", "pinory", "security-runner.json"), "utf8")), { runtime: "docker", image: "pinory-fixture:local", network: "bridge", dnsServers: [], probeTarget: "" });
  await api("/api/security/runner-config", host, {}, { runtime: "docker", image: "" });
  // Engine preparation is covered by Runner verification. Clearing an image
  // selects the default image; it is not a deterministic unavailable engine.
  const clearedRunner = await api("/api/security/runner-status", host);
  assert.equal(clearedRunner.status, 200);
  assert.equal(JSON.parse(clearedRunner.body).config.image, "");
});

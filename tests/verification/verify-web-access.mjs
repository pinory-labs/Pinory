import { verificationReport } from "./context.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { get, request } from "node:http";
import { createServer as createSocket } from "node:net";
import { verificationTemp as tmpdir } from "./context.mjs";
import { dirname, join, resolve } from "node:path";
import { createServer, preview } from "vite";

const reportPath = resolve(process.argv[2] ?? verificationReport('web-access-verification.json'));
const home = mkdtempSync(join(tmpdir(), "pinory-web-access-"));
mkdirSync(join(home, ".pi"));
const writeSettings = () => writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify({ pinory: { web: {
  allowLocalHosts: false, allowedHosts: ["127.0.0.1", ".pinory.example", "localhost"], deniedHosts: ["localhost", "blocked.pinory.example"]
} } }));
writeSettings();
const report = { verifiedAt: new Date().toISOString(), requests: [], upgrades: [], paidRequests: 0 };
let backend;
let dev;
let previewServer;
let output = "";
const savedHome = process.env.PINORY_HOME;

async function freePort() {
  const socket = createSocket();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(done => socket.close(done));
  return port;
}

function hostRequest(port, host, path = "/") {
  return new Promise((done, reject) => {
    const req = get({ hostname: "127.0.0.1", port, path, headers: { host, "x-forwarded-host": "studio.pinory.example" } }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => done({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.setTimeout(10000, () => req.destroy(new Error("Host verification timed out")));
    req.on("error", error => reject(new Error(`Host request ${port} ${host} ${path} failed (reusedSocket=${req.reusedSocket}): ${error.message}`)));
  });
}

try {
  const backendPort = await freePort();
  backend = spawn(process.execPath, ["build/server/server.js"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PINORY_HOME: home, PINORY_HOST: "127.0.0.1", PINORY_PORT: String(backendPort), PI_OFFLINE: "1", PI_SKIP_VERSION_CHECK: "1" } });
  backend.stdout.on("data", chunk => { output += chunk; });
  backend.stderr.on("data", chunk => { output += chunk; });
  const deadline = Date.now() + 20000;
  for (;;) {
    try { if ((await hostRequest(backendPort, "studio.pinory.example", "/api/auth/status")).status === 200) break; } catch {}
    assert.ok(Date.now() < deadline && backend.exitCode === null, output);
    await new Promise(done => setTimeout(done, 50));
  }
  process.env.PINORY_HOME = home;
  dev = await createServer({ configFile: resolve("vite.config.ts"), server: { host: "127.0.0.1", port: await freePort(), strictPort: true,
    proxy: { "/api": { target: `http://127.0.0.1:${backendPort}` } } } });
  await dev.listen();
  const devPort = dev.httpServer.address().port;
  for (const host of ["studio.pinory.example", "pinory.example", "blocked.pinory.example", "localhost", "192.0.2.1", "unknown.invalid"]) {
    const expected = ["studio.pinory.example", "pinory.example"].includes(host) ? 200 : 403;
    for (const [label, port, path] of [["compiled-backend", backendPort, "/api/auth/status"], ["vite-page", devPort, "/"], ["vite-proxy", devPort, "/api/auth/status"]]) {
      report.currentRequest = { label, port, host, path };
      const response = await hostRequest(port, host, path);
      report.requests.push({ label, host, status: response.status });
      assert.equal(response.status, expected, `${label}: ${host}`);
      if (expected === 403) assert.match(response.body, /pinory\.web.*settings\.json/, `${label}: ${host}`);
      if (expected === 200 && path === "/api/auth/status") assert.equal(JSON.parse(response.body).required, true);
    }
    const status = await new Promise((done, reject) => {
      const req = request({ hostname: "127.0.0.1", port: devPort, headers: { host, connection: "Upgrade", upgrade: "websocket",
        "sec-websocket-version": "13", "sec-websocket-key": "MDEyMzQ1Njc4OWFiY2RlZg==", "sec-websocket-protocol": "vite-ping" } });
      req.on("upgrade", (res, socket) => { socket.destroy(); done(res.statusCode); });
      req.on("response", res => { res.resume(); res.on("end", () => done(res.statusCode)); });
      req.on("error", reject);
      req.setTimeout(10000, () => req.destroy(new Error("Upgrade verification timed out")));
      req.end();
    });
    report.upgrades.push({ host, status });
    assert.equal(status, expected === 200 ? 101 : 403);
  }
  await dev.close();
  dev = undefined;
  previewServer = await preview({ configFile: resolve("vite.config.ts"), preview: { host: "127.0.0.1", port: await freePort(), strictPort: true,
    proxy: { "/api": { target: `http://127.0.0.1:${backendPort}` } } } });
  const previewPort = previewServer.httpServer.address().port;
  for (const host of ["studio.pinory.example", "pinory.example", "blocked.pinory.example", "localhost", "192.0.2.1", "unknown.invalid"]) {
    const expected = ["studio.pinory.example", "pinory.example"].includes(host) ? 200 : 403;
    for (const [label, path] of [["preview-page", "/"], ["preview-proxy", "/api/auth/status"]]) {
      report.currentRequest = { label, port: previewPort, host, path };
      const response = await hostRequest(previewPort, host, path);
      report.requests.push({ label, host, status: response.status });
      assert.equal(response.status, expected, `${label}: ${host}`);
      if (expected === 403) assert.match(response.body, /pinory\.web.*settings\.json/, `${label}: ${host}`);
      if (expected === 200 && path === "/api/auth/status") assert.equal(JSON.parse(response.body).required, true);
    }
  }
  writeFileSync(join(home, ".pi", "settings.json"), JSON.stringify({ pinory: { web: {
    allowLocalHosts: false, allowedHosts: ["studio.pinory.example"], deniedHosts: []
  } } }));
  const readiness = spawn(process.execPath, ["--experimental-strip-types", "scripts/wait-pinory-server.mjs",
    `http://127.0.0.1:${backendPort}/api/auth/status`, "3000"], { windowsHide: true, stdio: "pipe", env: { ...process.env, PINORY_HOME: home } });
  let readinessOutput = "";
  readiness.stderr.on("data", chunk => { readinessOutput += chunk; });
  assert.equal((await once(readiness, "exit"))[0], 0, readinessOutput);
  report.readinessUsesConfiguredHost = true;
  delete report.currentRequest;
  report.passed = true;
} catch (error) {
  report.error = String(error);
  report.serverOutput = output.slice(-2000);
  process.exitCode = 1;
} finally {
  await dev?.close();
  if (previewServer) await new Promise((done, reject) => previewServer.httpServer.close(error => error ? reject(error) : done()));
  if (backend && backend.exitCode === null) { backend.kill(); await once(backend, "exit"); }
  if (savedHome === undefined) delete process.env.PINORY_HOME;
  else process.env.PINORY_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
}
console.log(JSON.stringify(report));

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRuntime } from './stop-runtime.mjs';

const root = mkdtempSync(join(tmpdir(), "pi-browser-proxy-integration-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const authorization = `Basic ${Buffer.from("browser-user:browser-pass").toString("base64")}`;
const { BrowserManager, discoverChrome } = await import(`../../resources/extensions/pinory-browser/lib/browser-manager.mjs?proxy=${Date.now()}`);
const { saveAccount } = await import(`../../resources/extensions/pinory-browser/lib/storage.mjs?proxy=${Date.now()}`);

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

async function close(server) {
  await new Promise((resolve) => server.close(resolve));
}

test.after(async () => {
  delete process.env.TEST_AUTH_PROXY;
  await new Promise((resolve) => setTimeout(resolve, 2500));
  rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
});

test("managed Chrome uses the credential gateway and closes it with the session", { skip: !discoverChrome() }, async () => {
  let authenticatedRequests = 0;
  const upstream = http.createServer((request, response) => {
    assert.equal(request.headers["proxy-authorization"], authorization);
    authenticatedRequests += 1;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Proxy Gateway Integration</title><button>proxied</button>");
  });
  const upstreamPort = await listen(upstream);
  process.env.TEST_AUTH_PROXY = `http://browser-user:browser-pass@127.0.0.1:${upstreamPort}`;
  saveAccount({
    accountId: "proxy-integration",
    mode: "chrome",
    proxyRef: "TEST_AUTH_PROXY",
    allowedDomains: ["proxy-test.invalid"]
  });
  const manager = new BrowserManager();
  try {
    await manager.launch({
      session: "proxy-integration",
      accountId: "proxy-integration",
      mode: "chrome",
      url: "http://proxy-test.invalid/",
      headed: false,
      interactionMode: "direct"
    });
    const opened = await manager.open("proxy-integration", "http://proxy-test.invalid/verified");
    assert.equal(opened.title, "Proxy Gateway Integration");
    assert.ok(authenticatedRequests >= 1);
    const gatewayUrl = manager.sessions.get("proxy-integration").proxyGateway.url;
    await stopRuntime(manager, "proxy-integration");
    await assert.rejects(() => connectLocal(gatewayUrl));
  } finally {
    await manager.shutdown();
    await close(upstream);
  }
});

function connectLocal(value) {
  const url = new URL(value);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: url.hostname, port: Number(url.port) });
    socket.once("connect", () => {
      socket.destroy();
      resolve();
    });
    socket.once("error", reject);
  });
}

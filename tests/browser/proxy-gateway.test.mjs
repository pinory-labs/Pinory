import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { createCredentialGateway, resolveAccountProxy } from "../../resources/extensions/pinory-browser/lib/proxy-gateway.mjs";

const credentials = "proxy-user:proxy-pass";
const authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;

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

test("credential gateway injects upstream authorization for HTTP requests", async () => {
  const upstream = http.createServer((request, response) => {
    assert.equal(request.headers["proxy-authorization"], authorization);
    assert.equal(request.url, "http://example.test/resource?q=1");
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("proxied-http");
  });
  const upstreamPort = await listen(upstream);
  const gateway = await createCredentialGateway(`http://${credentials}@127.0.0.1:${upstreamPort}`);
  try {
    const local = new URL(gateway.url);
    const body = await new Promise((resolve, reject) => {
      const request = http.request({
        host: local.hostname,
        port: local.port,
        path: "http://example.test/resource?q=1",
        headers: { Host: "example.test" }
      }, (response) => {
        let value = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => { value += chunk; });
        response.on("end", () => resolve(value));
      });
      request.on("error", reject);
      request.end();
    });
    assert.equal(body, "proxied-http");
  } finally {
    gateway.close();
    await close(upstream);
  }
});

test("credential gateway injects authorization for CONNECT tunnels", async () => {
  const echo = net.createServer((socket) => socket.pipe(socket));
  const echoPort = await listen(echo);
  const upstream = http.createServer();
  upstream.on("connect", (request, clientSocket, head) => {
    assert.equal(request.headers["proxy-authorization"], authorization);
    const target = net.connect({ host: "127.0.0.1", port: echoPort }, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) target.write(head);
      clientSocket.pipe(target);
      target.pipe(clientSocket);
    });
  });
  const upstreamPort = await listen(upstream);
  const gateway = await createCredentialGateway(`http://${credentials}@127.0.0.1:${upstreamPort}`);
  try {
    const local = new URL(gateway.url);
    const echoed = await new Promise((resolve, reject) => {
      const socket = net.connect({ host: local.hostname, port: Number(local.port) });
      let phase = "headers";
      let buffered = Buffer.alloc(0);
      socket.on("connect", () => {
        socket.write(`CONNECT 127.0.0.1:${echoPort} HTTP/1.1\r\nHost: 127.0.0.1:${echoPort}\r\n\r\n`);
      });
      socket.on("data", (chunk) => {
        buffered = Buffer.concat([buffered, chunk]);
        if (phase === "headers") {
          const boundary = buffered.indexOf("\r\n\r\n");
          if (boundary < 0) return;
          assert.match(buffered.subarray(0, boundary).toString("latin1"), /^HTTP\/1\.1 200/);
          buffered = buffered.subarray(boundary + 4);
          phase = "tunnel";
          socket.write("tunnel-ok");
        }
        if (phase === "tunnel" && buffered.includes(Buffer.from("tunnel-ok"))) {
          socket.destroy();
          resolve("tunnel-ok");
        }
      });
      socket.on("error", reject);
    });
    assert.equal(echoed, "tunnel-ok");
  } finally {
    gateway.close();
    await close(upstream);
    await close(echo);
  }
});

test("proxyRef fails closed and credentials never become the browser proxy URL", async () => {
  await assert.rejects(
    () => resolveAccountProxy({ proxyRef: "MISSING_PROXY" }, {}),
    /refusing to launch without the configured proxy/
  );
  const upstream = http.createServer((_request, response) => response.end());
  const upstreamPort = await listen(upstream);
  const resolved = await resolveAccountProxy(
    { proxyRef: "AUTH_PROXY" },
    { AUTH_PROXY: `http://${credentials}@127.0.0.1:${upstreamPort}` }
  );
  try {
    assert.match(resolved.proxyServer, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.doesNotMatch(resolved.proxyServer, /proxy-user|proxy-pass|@/);
  } finally {
    resolved.gateway.close();
    await close(upstream);
  }
});

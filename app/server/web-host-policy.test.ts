import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get, request } from "node:http";
import test from "node:test";
import { rejectDisallowedWebHost, rejectDisallowedWebUpgrade } from "./web-host-policy.ts";

test("HTTP and upgrades apply deny rules to IPs and forwarded-host spoofing", async t => {
  const settings = { allowedHosts: ["*"], deniedHosts: ["blocked.example", "127.0.0.1", "localhost"] };
  const server = createServer((req, res) => {
    if (!rejectDisallowedWebHost(req, res, settings)) res.end("allowed");
  });
  server.prependListener("upgrade", (req, socket) => rejectDisallowedWebUpgrade(req, socket, settings));
  server.on("upgrade", (_req, socket) => {
    if (!socket.destroyed) socket.end("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const port = (server.address() as { port: number }).port;
  for (const host of ["allowed.example", "blocked.example", "127.0.0.1", "localhost"]) {
    const status = await new Promise<number | undefined>((done, reject) => {
      get({ host: "127.0.0.1", port, headers: { host, "x-forwarded-host": "allowed.example" } }, res => {
        res.resume();
        res.on("end", () => done(res.statusCode));
      }).on("error", reject);
    });
    assert.equal(status, host === "allowed.example" ? 200 : 403);
  }
  for (const host of ["allowed.example", "blocked.example", "127.0.0.1", "localhost"]) {
    const status = await new Promise<number | undefined>((done, reject) => {
      const req = request({ host: "127.0.0.1", port, headers: { host, connection: "Upgrade", upgrade: "websocket" } });
      req.on("upgrade", (res, socket) => { socket.destroy(); done(res.statusCode); });
      req.on("response", res => { res.resume(); res.on("end", () => done(res.statusCode)); });
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, host === "allowed.example" ? 101 : 403);
  }
});

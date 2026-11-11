import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { openControlPlane } from "../core/control-plane/index.ts";
import { OwnerAuthentication } from "./owner-auth.ts";
import { HttpError, sendJson } from "./http.ts";

async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "pinory-owner-http-"));
  const plane = openControlPlane(join(directory, "control.sqlite"));
  const setupFile = join(directory, "setup-code");
  let capability: string | undefined;
  const auth = new OwnerAuthentication(plane.identity, setupFile, () => {}, req => req.url === "/capability" ? capability : undefined);
  const sockets = new WebSocketServer({ noServer: true });
  const server = createServer((request, response) => {
    void (async () => {
      if (await auth.handle(request, response, request.url!)) return;
      const owner = auth.authenticate(request);
      sendJson(response, owner ? 200 : 401, { authenticated: Boolean(owner) });
    })().catch(error => sendJson(response, error instanceof HttpError ? error.statusCode : 500, { error: error.message }));
  });
  server.on("upgrade", (request, socket, head) => {
    const session = auth.authenticate(request);
    if (!session) { socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return; }
    auth.track(session, socket);
    sockets.handleUpgrade(request, socket, head, ws => ws.send("ready"));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  t.after(async () => {
    auth.dispose(); for (const ws of sockets.clients) ws.terminate(); sockets.close();
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    plane.database.close(); rmSync(directory, { recursive: true, force: true });
  });
  const call = (path: string, body?: unknown, cookie?: string, extra: Record<string, string> = {}) => fetch(origin + path, {
    method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
  return { auth, plane, origin, call, cookieOf, code: () => readFileSync(setupFile, "utf8").trim(), setCapability: (id: string) => { capability = id; } };
}

test("owner setup requires local possession; origins, passwords and sessions use one HTTP contract", async t => {
  const f = await fixture(t), credentials = { username: "owner", password: "123456" };
  assert.equal((await f.call("/private")).status, 401);
  assert.equal((await f.call("/api/auth/setup", credentials, undefined, { "x-forwarded-for": "192.0.2.1" })).status, 403);
  assert.equal((await f.call("/api/auth/setup", credentials, undefined, { origin: "https://attacker.example" })).status, 403);
  const setup = await f.call("/api/auth/setup", { ...credentials, setupCode: f.code() }, undefined, { "x-forwarded-for": "192.0.2.1" });
  assert.equal(setup.status, 200); assert.match(setup.headers.get("set-cookie")!, /HttpOnly/);
  const cookie = f.cookieOf(setup);
  assert.equal((await f.call("/api/auth/setup", credentials)).status, 409);
  assert.equal((await f.call("/private", undefined, cookie)).status, 200);
  assert.equal((await f.call("/api/auth/login", { ...credentials, password: "wrong" })).status, 401);
  const sessions = await (await f.call("/api/auth/sessions", undefined, cookie)).json();
  assert.equal(sessions.sessions.length, 1);
  assert.equal(JSON.stringify(sessions).includes(cookie.split("=")[1]!), false);
  assert.equal((await f.call("/api/auth/logout", {}, cookie)).status, 200);
  assert.equal((await f.call("/private", undefined, cookie)).status, 401);
});

test("revoking a session closes its WebSocket and invalidates its App capability without logging out peers", async t => {
  const f = await fixture(t), credentials = { username: "owner", password: "owner password for tests" };
  const first = f.cookieOf(await f.call("/api/auth/setup", credentials));
  const second = f.cookieOf(await f.call("/api/auth/login", credentials));
  const session = await (await f.call("/api/auth/status", undefined, first)).json();
  f.setCapability(session.session.id);
  assert.equal((await f.call("/capability")).status, 200);
  const ws = new WebSocket(f.origin.replace("http:", "ws:") + "/events", { headers: { cookie: first } });
  await once(ws, "open");
  const closed = once(ws, "close");
  assert.equal((await f.call("/api/auth/sessions/revoke", { sessionId: session.session.id }, second)).status, 200);
  await closed;
  assert.equal((await f.call("/capability")).status, 401);
  assert.equal((await f.call("/private", undefined, first)).status, 401);
  assert.equal((await f.call("/private", undefined, second)).status, 200);
  assert.equal((await f.call("/api/auth/password", { currentPassword: credentials.password, password: "new owner password" }, second)).status, 200);
  assert.equal((await f.call("/private", undefined, second)).status, 401);
  assert.equal((await f.call("/api/auth/login", credentials)).status, 401);
  assert.equal((await f.call("/api/auth/login", { ...credentials, password: "new owner password" })).status, 200);
});

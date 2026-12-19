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
import { authCookieName } from "./auth-cookie.ts";
import { HttpError, sendJson } from "./http.ts";
import { LoginAttempts } from './login-attempts.ts';

test('source cooldown escalates without delaying a different device or extending rejected retries',()=>{
  let now=0;const attempts=new LoginAttempts(()=>now);
  function check(ip:string,failed:boolean){const done=attempts.begin(ip);assert.equal(typeof done,'function');if(typeof done==='function')done(failed);}
  for(let i=0;i<3;i++)check('one',true);
  assert.equal(attempts.begin('one'),5);check('two',false);now=3000;assert.equal(attempts.begin('one'),2);
  now=5000;check('one',true);assert.equal(attempts.begin('one'),10);now+=10000;check('one',false);check('one',true);check('one',true);check('one',false);
});

test('renaming requires current password, keeps identity and sessions, and retires the previous login name',async t=>{
  const f=await fixture(t),password='test password',cookie=f.cookieOf(await f.call('/api/auth/setup',{username:'before',password}));
  const userId=f.plane.identity.ownerId;
  assert.equal((await f.call('/api/auth/username',{username:'after',currentPassword:'invalid'},cookie)).status,401);
  assert.equal((await f.call('/api/auth/username',{username:'after',currentPassword:password},cookie)).status,200);
  const current=await(await f.call('/api/auth/status',undefined,cookie)).json();assert.equal(current.user.userId,userId);assert.equal(current.user.username,'after');
  assert.equal((await f.call('/api/auth/login',{username:'before',password})).status,401);
  assert.equal((await f.call('/api/auth/login',{username:'after',password})).status,200);
  for(let i=0;i<3;i++)assert.equal((await f.call('/api/auth/login',{username:'after',password:'wrong'})).status,401);
  const blocked=await f.call('/api/auth/login',{username:'after',password});assert.equal(blocked.status,429);assert.equal(blocked.headers.get('retry-after'),'5');
  await f.plane.identity.recover('after','fixture-replacement');
  assert.equal((await f.call('/api/auth/login',{username:'after',password:'fixture-replacement'})).status,200);
  assert.equal((await(await f.call('/api/auth/status',undefined,cookie)).json()).authenticated,false);
});

test("unexpected owner-auth failures are hidden from HTTP clients", async t => {
  const f = await fixture(t), privatePath = "C:\\Pinory\\userdata\\control.sqlite";
  (f.auth.identity as any).initialize = async () => { throw new Error(privatePath); };
  const response = await f.call("/api/auth/setup", { username: "owner", password: "test-password-123" });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.deepEqual(body, { error: "服务器内部错误" });
  assert.equal(JSON.stringify(body).includes(privatePath), false);
});

async function fixture(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "pinory-owner-http-"));
  const plane = openControlPlane(join(directory, "control.sqlite"));
  const setupFile = join(directory, "setup-code");
  let capability: string | undefined;
  const auth = new OwnerAuthentication(plane.identity, setupFile, () => {}, req => req.url === "/capability" ? capability : undefined);
  const sockets = new WebSocketServer({ noServer: true });
  const server = createServer((request, response) => {
    void (async () => {
      const owner = await auth.authenticateRequest(request);
      if (await auth.handle(request, response, request.url!)) return;
      const url = new URL(request.url!, "http://localhost");
      const project = url.searchParams.get("projectId");
      if (owner && project && url.pathname === "/project-events") {
        if (!owner.projectIds?.includes(project)) { sendJson(response, 404, {}); return; }
        auth.track(owner, response, project);
        response.writeHead(200, { "Content-Type": "text/event-stream" });
        response.write("data: connected\n\n");
        return;
      }
      sendJson(response, owner ? 200 : 401, { authenticated: Boolean(owner) });
    })().catch(error => {
      if (error instanceof HttpError) sendJson(response, error.statusCode, { error: error.statusCode < 500 ? error.message : "Unavailable" });
      else sendJson(response, 500, { error: "服务器内部错误" });
    });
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

test('managed host refuses local HTTP login and old owner sessions',async t=>{
 const f=await fixture(t),credentials={username:'owner',password:'test-password-123'};
 const cookie=f.cookieOf(await f.call('/api/auth/setup',credentials));
 f.plane.database.sql.prepare("INSERT INTO platform_host_connection VALUES('host','{}','cipher')").run();f.plane.identity.revokeSessions();
 assert.equal((await f.call('/api/auth/login',credentials)).status,403);
 assert.equal((await f.call('/private',undefined,cookie)).status,401);
 assert.equal((await(await f.call('/api/auth/status')).json()).loginMode,'managed');
});

test("account status keeps the external subject separate from the display name", async t => {
  const f = await fixture(t);
  const subject = "d6d5064d-2c91-4a8a-a835-afee4b46f6a5";
  for (const [username, expected] of [[subject, ""], ["小何", "小何"]] as const) {
    const { token } = f.plane.identity.createExternalSession({ userId: "external-user", subject, username }, () => "encrypted");
    const status = await (await f.call("/api/auth/status", undefined, `${authCookieName}=${token}`)).json();
    assert.equal(status.authenticated, true);
    assert.equal(status.user.username, expected);
    assert.equal(status.user.subject, undefined);
  }
});

test("managed status recovers a revoked login on the first request and fails closed during an outage", async t => {
  const f = await fixture(t);
  f.plane.database.sql.prepare("INSERT INTO platform_host_connection VALUES('host','{}','cipher')").run();
  const { token } = f.plane.identity.createExternalSession({
    userId: "external-user", subject: "subject", username: "user",
  }, () => "encrypted");
  const cookie = authCookieName + "=" + token;
  f.auth.validateSession = async () => { throw new Error("offline"); };
  assert.equal((await f.call("/private", undefined, cookie)).status, 503);
  assert.equal((await f.call("/api/auth/status", undefined, cookie)).status, 503);
  f.auth.validateSession = async () => {};
  assert.equal((await f.call("/private", undefined, cookie)).status, 200);
  f.auth.validateSession = async session => {
    f.plane.identity.revoke(session.sessionId);
    throw new Error("revoked");
  };
  const response = await f.call("/api/auth/status", undefined, cookie);
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.loginMode, "managed");
  assert.equal(status.authenticated, false);
  assert.equal((await f.call("/private", undefined, cookie)).status, 401);
});

test("explicit managed logout revokes only this session and marks its browser for fresh sign-in", async t => {
  const f = await fixture(t);
  f.plane.database.sql.prepare("INSERT INTO platform_host_connection VALUES('host','{}','cipher')").run();
  const signIn = () => `${authCookieName}=${f.plane.identity.createExternalSession({
    userId: "external-user", subject: "subject", username: "user",
  }, () => "encrypted").token}`;
  const session = signIn(), otherDevice = signIn();
  const response = await f.call("/api/auth/logout", {}, session);
  assert.equal(response.status, 200);
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.some(cookie => /^pinory_auth=;.*Max-Age=0/.test(cookie)));
  assert.ok(cookies.some(cookie => /^pinory_login=; Path=\/platform;.*Max-Age=0/.test(cookie)));
  const marker = cookies.find(cookie => cookie.startsWith("pinory_signed_out=1;"))!.split(";")[0];
  const state = await (await f.call("/api/auth/status", undefined, marker)).json();
  assert.equal(state.authenticated, false);
  assert.equal(state.signedOut, true);
  assert.equal((await f.call("/private", undefined, session)).status, 401);
  assert.equal((await f.call("/private", undefined, otherDevice)).status, 200);
  assert.equal((await (await f.call("/api/auth/status")).json()).signedOut, undefined);
});

test("owner setup requires local possession; origins, passwords and sessions use one HTTP contract", async t => {
  const f = await fixture(t), credentials = { username: "owner", password: "123456" };
  assert.equal((await f.call("/private")).status, 401);
  assert.equal((await f.call("/api/auth/setup", credentials, undefined, { "x-forwarded-for": "192.0.2.1" })).status, 403);
  assert.equal((await f.call("/api/auth/setup", credentials, undefined, { origin: "https://attacker.example" })).status, 403);
  const setup = await f.call("/api/auth/setup", { ...credentials, setupCode: f.code() }, undefined, { "x-forwarded-for": "192.0.2.1", "user-agent": "Chrome/142.0.0.0" });
  assert.equal(setup.status, 200); assert.match(setup.headers.get("set-cookie")!, /HttpOnly/);
  const cookie = f.cookieOf(setup);
  assert.equal((await f.call("/api/auth/setup", credentials)).status, 409);
  assert.equal((await f.call("/private", undefined, cookie)).status, 200);
  assert.equal((await f.call("/api/auth/login", { ...credentials, password: "wrong" })).status, 401);
  const sessions = await (await f.call("/api/auth/sessions", undefined, cookie)).json();
  assert.equal(sessions.sessions.length, 1);
  assert.equal(sessions.sessions[0].userAgent, 'Chrome/142.0.0.0');
  assert.equal(sessions.sessions[0].ipAddress, '127.0.0.1', 'untrusted forwarded IP is never reported as the caller');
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

test("a confirmed assignment change closes only the removed project's stream", async t => {
  const f = await fixture(t);
  const { token, session } = f.plane.identity.createExternalSession({
    userId: "external-user", subject: "account-user", username: "Member", projectIds: ["first", "second"],
  }, () => "encrypted");
  const controller = new AbortController();
  t.after(() => controller.abort());
  const open = (project: string) => fetch(`${f.origin}/project-events?projectId=${project}`, {
    headers: { cookie: `${authCookieName}=${token}` }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
  });
  const first = await open("first");
  const second = await open("second");
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const a = first.body!.getReader(), b = second.body!.getReader();
  try {
    assert.equal(new TextDecoder().decode((await a.read()).value), "data: connected\n\n");
    assert.equal(new TextDecoder().decode((await b.read()).value), "data: connected\n\n");
    f.plane.identity.refreshExternalProjects(session.sessionId, ["second"], "Member");
    await assert.rejects(a.read(), error => error instanceof TypeError);
    assert.equal((await open("first")).status, 404);
    const reconnect = await open("second");
    assert.equal(reconnect.status, 200);
    await reconnect.body!.cancel();
    assert.equal(await Promise.race([b.read().then(() => "closed", () => "closed"),
      new Promise(resolve => setTimeout(resolve, 100, "open"))]), "open");
  } finally {
    await b.cancel();
    await a.cancel().catch(() => {});
  }
});

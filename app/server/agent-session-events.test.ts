import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, get } from "node:http";
import test, { type TestContext } from "node:test";
import { withProjectAgent } from "../core/agent-context.ts";
import { appUiNavigation } from "../core/apps/ui-navigation.ts";
import { withRequestIdentity } from "../core/request-identity.ts";
import { clearSessionReplayEvents, notifySessionRuntimeEvent } from "../core/session-events.ts";
import { streamAgentSessionEvents } from "./agent-session-events.ts";
import { SseWriter } from "./sse-writer.ts";

const owner = { projectDir: process.cwd(), projectId: "project", agentId: "default" };
const identity = { instanceId: "host", userId: "owner", ownerSessionId: "login", provider: "local-owner", username: "fixture" } as const;
const scope = { ...identity, projectId: owner.projectId, agentId: owner.agentId, sessionId: "session", clientId: "client-session-fixture" };
const target = { projectId: owner.projectId, packageId: "fixture", viewId: "fixture" };
const emit = () => withProjectAgent(owner, () => notifySessionRuntimeEvent({ sessionId: scope.sessionId, event: { type: "agent_settled" } }));

function deferred() {
  let done!: () => void;
  const ready = new Promise<void>(resolve => { done = resolve; });
  return { ready, done };
}

async function fixture(t: TestContext) {
  let current: ReturnType<typeof prepare>;
  function prepare() {
    return { entered: deferred(), release: deferred(), closed: deferred(), finished: deferred() };
  }
  const server = createServer(async (request, response) => {
    const slot = current;
    response.once("close", slot.closed.done);
    const url = new URL(request.url!, "http://localhost");
    try {
      await withRequestIdentity(identity, () => withProjectAgent(owner, () =>
        streamAgentSessionEvents(request, response, url, scope.sessionId, async () => {
          slot.entered.done();
          await slot.release.ready;
          return true;
        })));
    } finally { slot.finished.done(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  t.after(() => {
    withProjectAgent(owner, () => clearSessionReplayEvents(scope.sessionId));
    server.close();
    server.closeAllConnections();
  });
  return () => {
    const slot = current = prepare();
    const client = get(`http://127.0.0.1:${address.port}/events?uiClientId=${scope.clientId}`, { agent: false });
    client.on("error", () => {}); // An intentional disconnect before response headers resets the request.
    return { ...slot, client };
  };
}

test("clients that disconnect during session lookup leave no subscription or heartbeat", { timeout: 5000 }, async t => {
  const connect = await fixture(t);
  const interval = t.mock.method(globalThis, "setInterval");
  const send = t.mock.method(SseWriter.prototype, "send");
  for (let i = 0; i < 12; i++) {
    const slot = connect();
    await slot.entered.ready;
    slot.client.destroy();
    await slot.closed.ready;
    slot.release.done();
    await slot.finished.ready;
  }
  emit();
  assert.equal(send.mock.callCount(), 0);
  assert.equal(interval.mock.calls.filter(call => call.arguments[1] === 10_000).length, 0);
  await assert.rejects(appUiNavigation.close(scope, target, undefined, 20), /没有可用的发起请求界面/);
});

test("a connected client gets session events and releasing it removes its subscriptions and heartbeat", { timeout: 5000 }, async t => {
  const connect = await fixture(t);
  const interval = t.mock.method(globalThis, "setInterval");
  const clear = t.mock.method(globalThis, "clearInterval");
  const send = t.mock.method(SseWriter.prototype, "send");
  const slot = connect();
  const response = once(slot.client, "response");
  await slot.entered.ready;
  slot.release.done();
  const [stream] = await response;
  assert.equal(stream.statusCode, 200);
  const arrived = deferred();
  let frames = "";
  stream.on("data", (chunk: Buffer) => {
    frames += chunk.toString();
    if (frames.includes('"type":"agent_settled"')) arrived.done();
  });
  emit();
  await arrived.ready;
  assert.match(frames, /"type":"connected"/);
  slot.client.destroy();
  await slot.closed.ready;
  const scheduledHeartbeat = interval.mock.calls.find(call => call.arguments[1] === 10_000);
  assert.ok(scheduledHeartbeat);
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === scheduledHeartbeat.result));
  const lastSend = send.mock.callCount();
  emit();
  assert.equal(send.mock.callCount(), lastSend);
  await assert.rejects(appUiNavigation.close(scope, target, undefined, 20), /没有可用的发起请求界面/);
});

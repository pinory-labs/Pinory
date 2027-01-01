import assert from "node:assert/strict";
import test from "node:test";
import { AgentAppNavigation } from "./agent-app-navigation.ts";
import type { AppUiOpenEvent, AppUiNavigationReply } from "../../shared/app-ui-navigation.ts";
const event = (): AppUiOpenEvent => ({ type: "app_ui_open", requestId: "request", sessionId: "chat", agentId: "agent",
  expiresAt: Date.now() + 10_000, target: { packageId: "notes", viewId: "main", projectId: "project" } });
const unusedViewActions = { status: () => assert.fail("unexpected status request"), reload: async () => assert.fail("unexpected reload") };

test("foreground handler deduplicates, awaits actual readiness and returns the instance", async () => {
  let opened = 0, ready!: (id: string) => void;
  const replies: AppUiNavigationReply[] = [];
  const navigation = new AgentAppNavigation({ ...unusedViewActions, open: async () => { opened++; return new Promise(resolve => { ready = resolve; }); },
    close: async () => assert.fail("must not close while opening"),
    reply: async value => { replies.push(value); } });
  const request = event(), pending = navigation.handle(request);
  await navigation.handle(request); assert.equal(opened, 1); assert.equal(replies.length, 0);
  ready("view"); await pending;
  assert.deepEqual(replies, [{ requestId: "request", instanceId: "view" }]);
  await navigation.handle(request); assert.equal(opened, 1);
});

test("expired requests do not open UI; cancelled conversations do not report success or retry", async () => {
  let opened = 0;
  const replies: AppUiNavigationReply[] = [];
  const navigation = new AgentAppNavigation({ ...unusedViewActions, open: async (_target, signal) => { opened++;
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("已取消")), { once: true })); },
    close: async () => assert.fail("must not close while opening"),
    reply: async value => { replies.push(value); } });
  await navigation.handle({ ...event(), expiresAt: 0 }); assert.equal(opened, 0);
  const pending = navigation.handle({ ...event(), requestId: "next" }); navigation.cancel(); await pending;
  assert.equal(opened, 1); assert.match(replies[1]!.error!, /已取消/); assert.equal(replies[1]!.instanceId, undefined);
});

test("close uses the manual result without starting UI, retrying, or waiting for confirmation", async () => {
  const replies: AppUiNavigationReply[] = [];
  let closed = 0;
  const navigation = new AgentAppNavigation({ ...unusedViewActions, open: async () => assert.fail("close must not open UI"),
    close: async () => { closed++; return "confirmation_required"; }, reply: async value => { replies.push(value); } });
  const request = { ...event(), type: "app_ui_close" as const };
  await navigation.handle({ ...request, requestId: "expired", expiresAt: 0 }); assert.equal(closed, 0);
  await navigation.handle(request); await navigation.handle(request);
  assert.equal(closed, 1);
  assert.deepEqual(replies.at(-1), { requestId: request.requestId, status: "confirmation_required" });
});

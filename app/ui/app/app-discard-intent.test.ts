import assert from "node:assert/strict";
import test from "node:test";
import { AppDiscardIntent } from "./app-discard-intent.ts";
import { appUiDiscardIntentMs, type AppUiCloseEvent } from "../../shared/app-ui-navigation.ts";

const command = "/discard-and-close notes:main", key = "notes:main";
const id = "00aa".repeat(8);
const location = { projectId: "project", agentId: "agent", sessionId: "session" };
const draft = { tabId: "tab", binding: Symbol(), revision: 7 };
const event: AppUiCloseEvent = { type: "app_ui_close", requestId: "request", mode: "discard", discardIntentId: id,
  target: { projectId: location.projectId, packageId: "notes", viewId: "main" }, agentId: location.agentId, sessionId: location.sessionId,
  expiresAt: Date.now() + appUiDiscardIntentMs };

test("only a complete, manually entered command grants destructive intent", () => {
  const intent = new AppDiscardIntent();
  intent.input("", command, false);
  assert.equal(intent.readCommand(command, true), undefined);
  intent.input(command, command + " ", true);
  assert.equal(intent.readCommand(command, true), undefined, "typing after an App prefill does not authorize it");
  intent.input("", command.slice(0, 6), true);
  intent.input(command.slice(0, 6), command + " ", true);
  assert.equal(intent.readCommand(command, true), key);
  assert.equal(intent.readCommand(command, true), undefined, "a stale draft is not a fresh user command");
  intent.input("", command, true);
  assert.equal(intent.readCommand(command, false), undefined);
});

test("one-time authorization is bound to the submitted turn, conversation and target", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  const intent = new AppDiscardIntent();
  intent.issue(location, id, key, draft);
  for (const request of [{ ...event, mode: "save" as const }, { ...event, discardIntentId: undefined },
    { ...event, discardIntentId: "another-window" }, { ...event, agentId: "other" }, { ...event, sessionId: "other" },
    { ...event, target: { ...event.target, projectId: "other" } }]) assert.equal(intent.consume(request, key), undefined);
  assert.equal(intent.consume(event, "another:main"), undefined);
  assert.equal(intent.consume(event, key), draft);
  assert.equal(intent.consume(event, key), undefined);
  intent.issue(location, id, key, draft);
  t.mock.timers.tick(appUiDiscardIntentMs);
  assert.equal(intent.consume(event, key), undefined);
  intent.issue(location, id, key, draft);
  intent.revoke();
  assert.equal(intent.consume(event, key), undefined);
});

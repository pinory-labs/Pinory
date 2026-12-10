import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { recordedSystemPrompt } from "./recorded-system-prompt.ts";

test("prompt inspection replays only the selected branch and distinguishes empty from unrecorded", () => {
  const manager = SessionManager.inMemory();
  const prompt = () => recordedSystemPrompt(manager.buildSessionContext().messages);
  assert.equal(prompt(), null);
  const base = manager.appendMessage({ role: "system", content: "", sections: { preamble: "base" }, timestamp: 1 });
  manager.appendMessage({ role: "system", content: "", sections: { preamble: "left" }, timestamp: 2 });
  assert.equal(prompt(), "left");
  manager.branch(base);
  assert.equal(prompt(), "base");
  manager.appendMessage({ role: "system", content: "", sections: { preamble: null }, timestamp: 3 });
  assert.equal(prompt(), "");
});

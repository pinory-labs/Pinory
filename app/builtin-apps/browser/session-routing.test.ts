import test from "node:test";
import assert from "node:assert/strict";
import { browserSessionNamespace, publicBrowserResult } from "./session-routing.ts";

test("browser aliases belong to the caller conversation and cannot select another caller's handle", () => {
  const a = browserSessionNamespace({ sessionId: "a" });
  const b = browserSessionNamespace({ sessionId: "b" });
  const first = a.arguments({ session: "default" });
  const second = b.arguments({ session: "default" });
  assert.notEqual(first.session, second.session);
  assert.equal(a.arguments({ session: "default" }).session, first.session);
  assert.notEqual(b.arguments({ session: first.session }).session, first.session);
  assert.equal(a.owns(first.session), true); assert.equal(a.owns(second.session), false);
  assert.equal(a.arguments({ session: "x".repeat(64) }).session.length <= 64, true);
  assert.throws(() => a.arguments({ session: "../other" }), /invalid/);
});

test("public tool results retain simple session aliases in text and structured payloads", () => {
  const item = { session: "private-handle", sessionName: "default", sessionOwner: "private-owner", target: { id: "tab" } };
  const result = publicBrowserResult({ content: [{ type: "text", text: JSON.stringify(item) }], structuredContent: item });
  assert.deepEqual(result.structuredContent, { session: "default", target: { id: "tab" } });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});

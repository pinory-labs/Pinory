import assert from "node:assert/strict";
import test from "node:test";
import { requiresApiAuthentication } from "./api-auth-policy.ts";

test("all plugin panel and binary media routes remain behind API authentication", () => {
  for (const pathname of [
    "/api/extensions/ui-panel",
    "/api/extensions/ui-panel/project/session/plugin/panel/",
    "/api/extensions/ui-panel/runtime",
    "/api/extensions/ui-panel/media",
    "/api/extensions/ui-panel/action",
    "/api/review",
    "/api/review/diff",
    "/api/review/turn-diff",
    "/api/review/action",
    "/api/secrets/provider/manage",
    "/api/interactions/pending",
    "/api/interactions/pending/request-id/submit",
    "/api/interactions/pending/request-id/cancel",
    "/api/extensions/ui-runtime/project/session/plugin/panel/route"
  ]) {
    assert.equal(requiresApiAuthentication(pathname), true, pathname);
  }
  assert.equal(requiresApiAuthentication("/assets/panel.js"), false);
});

test("only opaque App sandbox paths omit cookie authentication", () => {
  assert.equal(requiresApiAuthentication("/api/apps/view/23fe8019-abcd-4def-8abc-abc123456789/module.js"), false);
  assert.equal(requiresApiAuthentication("/api/apps/assets/8vJ0xwM2f4J4nY8vQ0tJfJ8d0S6pL2aN5cR7uX1zK3Q/module.js"), false);
  for (const path of ["/api/apps/view/", "/api/apps/view/not-a-uuid/module.js", "/api/apps/open", "/api/apps/read", "/api/apps/events", "/api/apps/save"])
    assert.equal(requiresApiAuthentication(path), true, path);
});

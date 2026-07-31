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
    "/api/extensions/ui-runtime/project/session/plugin/panel/route"
  ]) {
    assert.equal(requiresApiAuthentication(pathname), true, pathname);
  }
  assert.equal(requiresApiAuthentication("/assets/panel.js"), false);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeConfigPanelPatch } from "./extension-config.ts";

test("configuration panel patches preserve unrelated unsaved fields", () => {
  const draft = { feishu: { appId: "old", callbackPort: 1234 }, other: { enabled: true } };
  assert.deepEqual(mergeConfigPanelPatch(draft, { feishu: { appId: "new" } }),
    { feishu: { appId: "new", callbackPort: 1234 }, other: { enabled: true } });
  assert.equal(draft.feishu.appId, "old");
});

test("configuration panel patches reject prototype keys", () => {
  assert.throws(() => mergeConfigPanelPatch({}, JSON.parse('{"__proto__":{"admin":true}}')), /Invalid configuration key/);
});

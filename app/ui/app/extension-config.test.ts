import assert from "node:assert/strict";
import { test } from "node:test";
import { flattenConfigFields, mergeConfigPanelPatch } from "./extension-config.ts";
import { diffConfig, mergeConfig, readConfigHints } from "../../core/extension-settings.ts";
import { sameJsonObject, setNestedConfigValue } from "./extension-config-values.ts";

test("configuration panel patches preserve unrelated unsaved fields", () => {
  const draft = { feishu: { appId: "old", callbackPort: 1234 }, other: { enabled: true } };
  assert.deepEqual(mergeConfigPanelPatch(draft, { feishu: { appId: "new" } }),
    { feishu: { appId: "new", callbackPort: 1234 }, other: { enabled: true } });
  assert.equal(draft.feishu.appId, "old");
});

test("configuration panel patches reject prototype keys", () => {
  assert.throws(() => mergeConfigPanelPatch({}, JSON.parse('{"__proto__":{"admin":true}}')), /Invalid configuration key/);
});

test("localized form hints can translate individual choices without changing field behavior or values", () => {
  const hints = readConfigHints({ mode: {
    label: "模式", help: "默认说明", advanced: true, sensitive: true, enumLabels: { keep: "保留", remove: "移除" },
    locales: { en: { label: "Mode", enumLabels: { keep: "Keep", remove: "Remove" } },
      "en-gb": { enumLabels: { remove: "Delete" }, advanced: false, sensitive: false, modelKind: "chat" } },
  } });
  const options = { mode: { type: "string", enum: ["keep", "remove"] } };
  const [field] = flattenConfigFields(options, hints, { mode: "keep" }, "", "en-GB");
  assert.equal(field.label, "Mode");
  assert.equal(field.help, "默认说明");
  assert.equal(field.value, "keep");
  assert.deepEqual(field.enumLabels, { keep: "Keep", remove: "Delete" });
  assert.deepEqual(field.enumValues, ["keep", "remove"]);
  assert.equal(field.advanced, true);
  assert.equal(field.sensitive, true);
  assert.equal(field.modelKind, undefined);
});

test("drafts distinguish clearing a string from inheriting and match the original when restored", () => {
  const original = { sourceDir: "", options: { hidden: false, order: ["name", "date"] }, empty: {} };
  const edited = setNestedConfigValue(original, "sourceDir", "Docs");
  assert.equal(sameJsonObject(edited, original), false);
  assert.ok(sameJsonObject(setNestedConfigValue(edited, "sourceDir", ""), original));
  assert.ok(sameJsonObject(original, { empty: {}, options: { order: ["name", "date"], hidden: false }, sourceDir: "" }));
  assert.equal(sameJsonObject(original, { ...original, options: { ...original.options, order: ["date", "name"] } }), false);
  const inherited = { channels: { prefix: "global " } };
  const clear = setNestedConfigValue(inherited, "channels.prefix", "");
  assert.deepEqual(mergeConfig(inherited, diffConfig(inherited, clear as typeof inherited)), { channels: { prefix: "" } });
  const reset = setNestedConfigValue(inherited, "channels.prefix", undefined);
  assert.deepEqual(mergeConfig(inherited, diffConfig(inherited, reset as typeof inherited)), inherited);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfigHints, configDefaults, mergeConfig } from "../../core/extension-settings.ts";
import { flattenConfigFields } from "./extension-config.ts";

test("host forms omit hidden fields and entire object subtrees without changing configuration", () => {
  const schema = { properties: {
    endpoint: { type: "string", default: "localhost" },
    workflow: { type: "object", properties: {
      enabled: { type: "boolean", default: false },
      timing: { type: "object", properties: { intervalMs: { type: "integer", default: 60000 } } }
    } },
    token: { type: "string", default: "" }
  } };
  const hints = readConfigHints({ workflow: { hidden: true }, token: { hidden: true },
    "workflow.enabled": { hidden: false }, endpoint: { label: "Endpoint", advanced: true } });
  const effective = mergeConfig(configDefaults(schema), { workflow: { enabled: true }, token: "saved" });
  const original = structuredClone(effective);
  const fields = flattenConfigFields(schema.properties, hints, effective, "");
  assert.deepEqual(fields.map(field => field.path), ["endpoint"]);
  assert.equal(fields[0]!.advanced, true);
  assert.deepEqual(effective, original);
  assert.deepEqual(effective.workflow, { enabled: true, timing: { intervalMs: 60000 } });
  assert.equal(readConfigHints({ field: { hidden: "true" } }).field?.hidden, false);
});

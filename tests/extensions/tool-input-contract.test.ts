import assert from "node:assert/strict";
import test from "node:test";
import { assertManifestToolInputs, toolInputError, ToolInputError } from "../../resources/extension-runtime/tool-input-contract.ts";
import { validateDistributionEntry, distributionManifest } from "../../resources/extension-runtime/package-contract.ts";

const broken = { type: "object", additionalProperties: false, properties: { kind: { type: "string" } }, required: ["kind", "title"] };
const fixed = { ...broken, properties: { ...broken.properties, title: { type: "string" } } };

test("check contradictions in schema positions, not property names or literal values", () => {
  assert.match(toolInputError("report_issue", broken)!.message, /report_issue: inputSchema.required.*title/);
  assert.equal(toolInputError("report_issue", fixed), undefined);
  const nested = { properties: { items: { type: "array", items: { anyOf: [fixed, broken] } } } };
  assert.match(toolInputError("nested", nested)!.message, /properties.items.items.anyOf\[1\].required.*title/);
  for (const schema of [
    { ...broken, additionalProperties: true },
    { ...broken, patternProperties: { "^ti": { type: "string" } } },
    { properties: { title: {}, required: { enum: [broken] }, properties: { const: broken } },
      anyOf: [{ required: ["title"] }], default: broken, examples: [broken] },
    { type: "object", properties: { sub: { type: ["object", "null"], additionalProperties: false } } },
  ]) assert.equal(toolInputError("valid", schema), undefined);
});

test("invalid declarations yield bounded diagnostics without copying literal values", () => {
  for (const schema of [null, [], { type: "array" }, { properties: [] }, { required: "name" },
    { required: [1] }, { required: ["a", "a"] }, { required: ["a"], properties: { a: false } },
    { properties: { x: { type: "bad" } } }, { anyOf: [] }, { $defs: { invalid: null } }]) {
    assert.ok(toolInputError("test", schema) instanceof ToolInputError);
  }
  let nested: unknown = { ...broken, default: "sensitive" };
  for (let depth = 0; depth < 65; depth++) nested = { properties: { ["long".repeat(100)]: nested } };
  const message = toolInputError("invalid\nname", nested)!.message;
  assert.match(message, /nesting/);
  assert.ok(message.length < 640);
  assert.doesNotMatch(message, /sensitive|\n/);
  assert.doesNotMatch(toolInputError("invalid", { ...broken, default: "sensitive" })!.message, /sensitive/);
});

test("static checks cover both MCP declarations and skip dynamic servers and Skills", () => {
  for (const adapter of [false, true]) {
    const manifest = (inputSchema?: unknown) => {
      const tools = [{ name: "report_issue", inputSchema }];
      return { mcp: { servers: { main: adapter ? { adapter: { tools } } : { tools } } } };
    };
    assert.throws(() => assertManifestToolInputs(manifest(broken)), adapter
      ? /main\.adapter\.tools\[0\].*report_issue.*title/ : /main\.tools\[0\].*report_issue.*title/);
    assert.throws(() => assertManifestToolInputs(manifest(null)), ToolInputError);
    if (adapter) assert.throws(() => assertManifestToolInputs(manifest()), ToolInputError);
    else assertManifestToolInputs(manifest());
    assertManifestToolInputs(manifest(fixed));
  }
  assertManifestToolInputs({ mcp: { servers: { dynamic: { command: "test" } } } });
  const record = distributionManifest.parse({ schemaVersion: 2, kind: "skill", id: "author/demo", extensionId: "demo",
    name: "Demo", entry: "SKILL.md", version: "1.0.0", requirements: { version: 1,
      environments: [{ modes: ["host-unrestricted"], platforms: ["win32"] }] } });
  validateDistributionEntry(record, "---\nname: demo\n---\nExample: " + JSON.stringify(broken));
});

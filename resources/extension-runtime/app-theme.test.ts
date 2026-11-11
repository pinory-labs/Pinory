import assert from "node:assert/strict";
import test from "node:test";
import { McpUiHostContextSchema } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  buildHostThemeVariables,
  createHostThemeContext,
  hostThemeTokens,
  selectHostThemeVariables,
} from "./app-theme.ts";

const expectedKeys = hostThemeTokens.map(({ key }) => key).sort();

test("theme is absent unless the App declares the optional host capability", () => {
  assert.equal(createHostThemeContext("light", false, () => "unused"), undefined);
});

test("host theme payload is a fixed semantic token subset with CSS fallbacks", () => {
  const variables = buildHostThemeVariables("dark", () => "");
  assert.deepEqual(Object.keys(variables).sort(), expectedKeys);
  assert.equal(variables["--color-background-primary"], "#151e28");
  assert.equal(variables["--color-ring-info"], "#78a9ed");
  assert.equal(variables["--color-background-danger"], "#352027");
});

test("host theme payload reads only its named CSS design tokens", () => {
  const context = createHostThemeContext("light", true, name => `token:${name}`);
  assert.deepEqual(Object.keys(context?.styles.variables ?? {}).sort(), expectedKeys);
  assert.equal(context?.styles.variables["--color-background-primary"], "token:--ui-surface");
  assert.equal(context?.styles.variables["--color-text-info"], "token:--ui-accent-text");
});

test("normalization keeps only defined variables in the Pinory theme contract", () => {
  const normalized = selectHostThemeVariables({
    "--color-background-primary": "#fff",
    "--font-sans": "unexpected",
    "--color-text-danger": undefined,
  });
  assert.deepEqual(normalized, { "--color-background-primary": "#fff" });
});

test("MCP schema may materialize absent standard keys as undefined without expanding the wire payload", () => {
  const source = buildHostThemeVariables("light", name => `token:${name}`);
  const parsed = McpUiHostContextSchema.parse({ theme: "light", styles: { variables: source } });
  const parsedVariables = parsed.styles?.variables;
  assert.ok(parsedVariables);
  assert.deepEqual(Object.entries(parsedVariables).filter(([, value]) => typeof value === "string").map(([key]) => key).sort(), expectedKeys);
  assert.deepEqual(selectHostThemeVariables(parsedVariables), source);
});

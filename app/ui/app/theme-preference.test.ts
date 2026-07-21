import assert from "node:assert/strict";
import test from "node:test";
import { resolveThemePreference } from "./theme-preference.ts";

test("restores an explicitly selected theme", () => {
  assert.equal(resolveThemePreference("dark", false), "dark");
  assert.equal(resolveThemePreference("light", true), "light");
});

test("uses the system preference when no valid selection is stored", () => {
  assert.equal(resolveThemePreference(null, true), "dark");
  assert.equal(resolveThemePreference(null, false), "light");
  assert.equal(resolveThemePreference("unknown", true), "dark");
});

import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostEnvironmentAliases, migrateHostNamespace, writeJsonAtomic } from "./brand-migration.ts";

test("namespace migration preserves unknown fields and references, uses new values and is idempotent", () => {
  const config: Record<string, unknown> = { providers: { untouched: true }, piagentui: {
    defaults: { a: 1, b: 2 }, secretRef: "piagentui-secret://old-id", extra: 42
  }, pinory: { defaults: { b: 3 } } };
  assert.equal(migrateHostNamespace(config), true);
  assert.deepEqual(config, { providers: { untouched: true }, pinory: {
    defaults: { a: 1, b: 3 }, secretRef: "piagentui-secret://old-id", extra: 42, hostConfigVersion: 1
  } });
  assert.equal(migrateHostNamespace(config), false);
});

test("atomic configuration replacement is valid JSON", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-migration-"));
  try {
    const file = join(root, "settings.json");
    writeJsonAtomic(file, { pinory: { hostConfigVersion: 1 } });
    writeJsonAtomic(file, { pinory: { hostConfigVersion: 1, enabled: true } });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).pinory.enabled, true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("new environment values win and legacy plugin aliases receive the same value", () => {
  assert.deepEqual(hostEnvironmentAliases({ PINORY_HOME: "new", PIAGENTUI_HOME: "old", PIAGENTUI_PORT: "30143" }), {
    PINORY_HOME: "new", PIAGENTUI_HOME: "new", PINORY_PORT: "30143", PIAGENTUI_PORT: "30143"
  });
});

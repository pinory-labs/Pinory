import assert from "node:assert/strict";
import test from "node:test";
import { importedPluginManifest } from "../../resources/extension-runtime/import-plugin-manifest.ts";

test("package imports preserve current contracts, secret permissions and directory declarations", () => {
  const raw = { id: "demo", contracts: { tools: ["inspect"] }, directoryAccess: "data", dataScopes: ["project"], secrets: { permissions: [{ actions: ["api_auth"], secretRefProvider: "local" }] }, toolMetadata: { inspect: { optional: true } } };
  const manifest = importedPluginManifest(raw, "fallback", ["index.ts"]);
  assert.deepEqual(manifest.contracts, raw.contracts);
  assert.deepEqual(manifest.secrets, raw.secrets);
  assert.deepEqual(manifest.dataScopes, ["project"]);
  assert.equal(manifest.directoryAccess, "data");
  assert.equal(manifest.capabilities, undefined);
  assert.equal(manifest.name, "demo");
});

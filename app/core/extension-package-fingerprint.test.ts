import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { hashExtensionPackage, hashNodeDependencyInputs } from "../../resources/extension-runtime/package-fingerprint.mjs";

test("package fingerprint is stable and changes with package source content", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-package-fingerprint-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "runtime"));
  writeFileSync(join(root, "package.json"), '{"dependencies":{"mssql":"11.0.1"}}\n');
  writeFileSync(join(root, "runtime", "mcp.mjs"), "export const ready = true;\n");
  const first = await hashExtensionPackage(root);
  assert.equal(await hashExtensionPackage(root), first);
  mkdirSync(join(root, "node_modules"));
  writeFileSync(join(root, "node_modules", "local-cache.txt"), "ignored mutable install cache");
  mkdirSync(join(root, ".pi"));
  writeFileSync(join(root, ".pi", "settings.json"), "ignored project state");
  assert.equal(await hashExtensionPackage(root), first, "mutable/runtime-private data must not invalidate the package copy");
  chmodSync(join(root, "runtime", "mcp.mjs"), 0o444);
  assert.equal(await hashExtensionPackage(root), first, "Windows and WSL permission bits do not describe different package content");
  chmodSync(join(root, "runtime", "mcp.mjs"), 0o666);
  writeFileSync(join(root, "runtime", "mcp.mjs"), "export const ready = false;\n");
  assert.notEqual(await hashExtensionPackage(root), first);
});

test("Node dependency fingerprints track installation inputs, not ordinary source", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-dependency-fingerprint-"));
  const outside = mkdtempSync(join(tmpdir(), "pinory-outside-dependency-"));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  mkdirSync(join(root, "vendor"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { fixture: "file:vendor" } }));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {
    "": { dependencies: { fixture: "file:vendor" } }, "node_modules/fixture": { resolved: "vendor", link: true },
    vendor: { version: "1.0.0" }
  } }));
  writeFileSync(join(root, "vendor", "index.js"), "module.exports = 1;");
  writeFileSync(join(root, "main.mjs"), "export const source = 1;");
  const first = await hashNodeDependencyInputs(root, "package-lock.json");
  writeFileSync(join(root, "main.mjs"), "export const source = 2;");
  assert.equal(await hashNodeDependencyInputs(root, "package-lock.json"), first);
  writeFileSync(join(root, "vendor", "index.js"), "module.exports = 2;");
  const localChange = await hashNodeDependencyInputs(root, "package-lock.json");
  assert.notEqual(localChange, first, "local dependency bytes are not protected by registry integrity hashes");
  writeFileSync(join(root, ".npmrc"), "legacy-peer-deps=true\n");
  assert.notEqual(await hashNodeDependencyInputs(root, "package-lock.json"), localChange);
  writeFileSync(join(root, "package.json"), JSON.stringify({ dependencies: { fixture: "file:../" + basename(outside) } }));
  await assert.rejects(hashNodeDependencyInputs(root, "package-lock.json"), /Path escapes extension package/);
});

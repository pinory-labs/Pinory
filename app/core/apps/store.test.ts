import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appSegment, readAppDeclarations } from "./manifest.ts";
import { checkAppSchema, checkAppValue } from "./validation.ts";
import { AppConflict, appDataDirectory, applyAppPatch, commitAppState, readAppState } from "./store.ts";

const declaration = readAppDeclarations([{ id: "test", label: "Protocol test", entry: "ui/index.html", adapterVersion: 1,
  instanceScope: "project", storageVersion: 1, initialState: { items: [] },
  stateSchema: { type: "object", properties: { items: { type: "array", items: { type: "string" } } }, required: ["items"], additionalProperties: false } }])[0]!;

test("invalid declarations and unsupported schemas fail closed", () => {
  assert.deepEqual(readAppDeclarations(undefined), []);
  for (const change of [{ adapterVersion: 2 }, { storageVersion: 0 }, { instanceScope: "session" }, { entry: "../index.html" },
    { capabilities: ["network"] }, { stateSchema: { $ref: "https://example.invalid/schema" } }, { initialState: { items: [1] } },
    { actions: [{ id: "x", operation: ["read"] }] }, { renderer: "files" }, { icon: "unknown" }, { icon: ["folder"] }]) assert.throws(() => readAppDeclarations([{ ...declaration, ...change }]));
  assert.equal(readAppDeclarations([{ ...declaration, icon: "folder" }])[0]!.icon, "folder");
  for (const id of ["CON", "nul.html", "../a", "trailing."]) assert.throws(() => appSegment(id));
  for (const schema of [{ type: "any" }, { minItems: -1 }, { pattern: "[" }, { allOf: [] }, { format: "uri" }]) assert.throws(() => checkAppSchema(schema));
  checkAppSchema({ anyOf: [{ type: "string" }, { type: "integer", minimum: 1 }], not: { const: 0 } });
  checkAppValue(2, { type: ["string", "integer"] });
  assert.throws(() => checkAppValue(1, false));
});

test("JSON validation rejects values serialization would lose and unsafe properties", () => {
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  for (const value of [undefined, NaN, Infinity, { x: undefined }, [undefined], new Date(), cyclic, Array(2),
    JSON.parse('{"__proto__":{}}'), "x".repeat(2 * 1024 * 1024)]) assert.throws(() => checkAppValue(value));
  assert.equal(checkAppValue({ a: null, n: 1, b: true }), '{"a":null,"n":1,"b":true}');
});

test("patches preserve the original, support dense arrays, and reject invalid paths", () => {
  const original = { items: ["a", "b"] };
  assert.deepEqual(applyAppPatch(original, [{ op: "remove", path: ["items", "0"] }, { op: "set", path: ["items", "1"], value: "c" }]), { items: ["b", "c"] });
  assert.deepEqual(original, { items: ["a", "b"] });
  for (const path of [["items", "-1"], ["items", "01"], ["items", "2x"], ["items", "4"], ["items", "length"], ["__proto__"], ["missing", "x"]])
    assert.throws(() => applyAppPatch(original, [{ op: "set", path, value: "c" }]));
});

test("concurrent writers conflict, retries are idempotent, and reopening restores committed data", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-app-store-"));
  try {
    const directory = appDataDirectory(root, "fixture", "test");
    const save = (requestId: string, state = { items: [requestId] }, expectedRevision = 0) => commitAppState({ directory, declaration, requestId, expectedRevision, state });
    const results = await Promise.allSettled([save("one"), save("two")]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const loser = results.find(r => r.status === "rejected") as PromiseRejectedResult;
    assert.ok(loser.reason instanceof AppConflict);
    assert.equal(loser.reason.snapshot.revision, 1);
    const id = results[0]!.status === "fulfilled" ? "one" : "two";
    assert.equal((await save(id)).revision, 1);
    await assert.rejects(save(id, { items: ["different"] }), /reused/);
    await assert.rejects(save("schema", { items: [5] } as never, 1), /结构/);
    await assert.rejects(commitAppState({ directory, declaration, requestId: "both", expectedRevision: 1, state: {}, patches: [] }), /both/);
    assert.equal(readAppState(directory, declaration).revision, 1);
    await commitAppState({ directory, declaration, requestId: "patch", expectedRevision: 1, patches: [{ op: "set", path: ["items", "1"], value: "next" }] });
    assert.deepEqual(readAppState(appDataDirectory(root, "fixture", "test"), declaration).state, { items: [id, "next"] });
    assert.throws(() => readAppState(directory, { ...declaration, storageVersion: 2 }), /版本/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("data directories and state files reject junction or symlink redirection", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-app-link-"));
  try {
    const outside = join(root, "outside"); mkdirSync(outside);
    symlinkSync(outside, join(root, ".pi"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => appDataDirectory(root, "fixture", "test"), /links/);
    const second = join(root, "second"); mkdirSync(second);
    const directory = appDataDirectory(second, "fixture", "test");
    const target = join(outside, "file"); writeFileSync(target, "{}");
    // A junction works without Windows symlink privileges and is rejected as a state file.
    symlinkSync(outside, join(directory, "state.json"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => readAppState(directory, declaration), /Invalid/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

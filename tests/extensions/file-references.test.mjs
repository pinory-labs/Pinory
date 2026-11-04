import assert from "node:assert/strict";
import test from "node:test";
import {
  createExtensionDataReference, createSharedFileReference,
  parseExtensionDataReference, parseSharedFileReference
} from "../../resources/extension-runtime/file-references.mjs";

test("shared references encode paths without exposing the host mount", () => {
  const id = "0379a152-86e9-43be-8419-46c81e6cc001";
  const reference = createSharedFileReference(id, "报价/商品 #1.csv");
  assert.equal(reference, "pinory-share://" + id + "/%E6%8A%A5%E4%BB%B7/%E5%95%86%E5%93%81%20%231.csv");
  assert.deepEqual(parseSharedFileReference(reference), { id, relativePath: "报价/商品 #1.csv" });
  assert.throws(() => parseSharedFileReference("pinory-share://" + id + "/%2e%2e/secret"), /Invalid shared file reference/);
});

test("extension data references bind identity, scope and relative file", () => {
  const reference = createExtensionDataReference("skill", "微店调价", "project", "runs/PO-1/result.json");
  assert.deepEqual(parseExtensionDataReference(reference), {
    kind: "skill", id: "微店调价", scope: "project", relativePath: "runs/PO-1/result.json"
  });
  assert.throws(() => createExtensionDataReference("app", "cashier", "project", "../other"), /Invalid extension data path/);
});

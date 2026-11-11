import assert from "node:assert/strict";
import test from "node:test";
import { createFilePathClient } from "../../resources/extension-runtime/file-path-client.ts";

test("file path client leaves project references alone and batches only process paths and stable aliases", async () => {
  const calls: unknown[] = [];
  const client = createFilePathClient({
    async path(input) {
      calls.push(input);
      return { paths: input.paths.map(path => input.direction === "native"
        ? path.replace("F:/project", "/workspace")
        : path.replace("/workspace/", "")) };
    }
  });

  assert.deepEqual(await client.toNative(["a.txt", "F:/project/a.txt"]), [
    "a.txt", "/workspace/a.txt"
  ]);
  assert.deepEqual(await client.toReference(["/workspace/a.txt", "/workspace/b.txt"]), ["a.txt", "b.txt"]);
  assert.deepEqual(await client.toReference(["a.txt", "pinory-data://app/files/project/state.json"]), [
    "a.txt", "pinory-data://app/files/project/state.json"
  ]);
  assert.deepEqual(calls, [
    { direction: "native", paths: ["F:/project/a.txt"] },
    { direction: "reference", paths: ["/workspace/a.txt", "/workspace/b.txt"] }
  ]);
  assert.deepEqual(await client.toNative([]), []);
  assert.deepEqual(await client.toNative(["pinory-share://share/report.csv"]), ['pinory-share://share/report.csv']);
  assert.deepEqual(calls.at(-1), { direction: 'native', paths: ['pinory-share://share/report.csv'] });
  assert.deepEqual(await client.toOperationPaths(["./report.csv", "pinory-share://share/report.csv", "F:/project/report.csv"]),
    ["./report.csv", "pinory-share://share/report.csv", "/workspace/report.csv"]);
  await assert.rejects(createFilePathClient({ path: async () => ({ paths: [] }) }).toNative(["/workspace/a.txt"]), /Invalid file path conversion response/);
});

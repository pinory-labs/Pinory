import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { createManagedMemoryConnection } from "../../resources/extensions/mempalace/managed-memory-mcp.ts";
import type { SecurityCommandHandle } from "../../resources/extension-runtime/pinory-host.ts";

function fixture(answer = true) {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough();
  let terminated = 0, cleaned = 0;
  const lines = createInterface({ input: stdin });
  lines.on("line", line => {
    if (!answer) return;
    const request = JSON.parse(line);
    stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: request.params.arguments.query }], isError: request.params.arguments.query === "failure" } }) + "\n");
  });
  const worker = { stdin, stdout, stderr, async terminate() { terminated++; lines.close(); stdout.end(); }, async cleanup() { cleaned++; } } as unknown as SecurityCommandHandle;
  return { worker, state: () => ({ terminated, cleaned }) };
}

test("modern MemPalace adapter projects business responses and closes its owned worker", async () => {
  const f = fixture(), connection = await createManagedMemoryConnection(f.worker, 1000);
  await connection.connect();
  const result = await connection.callTool({ name: "mempalace_search", arguments: { query: "hello" } });
  assert.equal(result.content[0].type, "text");
  assert.equal((result.content[0] as { text: string }).text, "hello");
  assert.equal((await connection.callTool({ name: "mempalace_search", arguments: { query: "failure" } })).isError, true);
  await connection.close(); await connection.close();
  assert.deepEqual(f.state(), { terminated: 1, cleaned: 1 });
});

test("a hung memory business worker fails within the deadline and is terminated", async () => {
  const f = fixture(false), connection = await createManagedMemoryConnection(f.worker, 50);
  await connection.connect();
  await assert.rejects(connection.callTool({ name: "mempalace_search", arguments: { query: "hung" } }), /timed out/);
  await connection.close();
  assert.deepEqual(f.state(), { terminated: 1, cleaned: 1 });
});

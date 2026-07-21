import assert from "node:assert/strict";
import test from "node:test";
import {
  acquireSharedMcpRuntime,
  releaseSharedMcpRuntimesForOwner
} from "./mcp-runtime-coordinator.ts";

test("shared MCP coordinator stops one in-flight start after its last owner releases", async () => {
  const id = `shared-start-release-${process.pid}-${Date.now()}`;
  const ownerId = `${id}:owner`;
  let resolveStart: ((value: { id: string }) => void) | undefined;
  let starts = 0;
  let stops = 0;
  const startPromise = new Promise<{ id: string }>((resolvePromise) => {
    resolveStart = resolvePromise;
  });

  const acquisition = acquireSharedMcpRuntime({
    id,
    ownerId,
    start() {
      starts += 1;
      return startPromise;
    },
    async stop(value) {
      assert.equal(value.id, id);
      stops += 1;
    }
  });
  await new Promise((resolveTurn) => setImmediate(resolveTurn));
  const release = releaseSharedMcpRuntimesForOwner(ownerId);
  resolveStart?.({ id });

  assert.deepEqual(await acquisition, { id });
  await release;
  assert.equal(starts, 1);
  assert.equal(stops, 1);
});

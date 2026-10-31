import assert from "node:assert/strict";
import test from "node:test";
import {
  acquireSharedMcpRuntime,
  acquireSharedMcpRuntimeTask,
  invalidateSharedMcpRuntimesForScope,
  releaseSharedMcpRuntimesForOwner
} from "./mcp-runtime-coordinator.ts";
import { registerProjectContainerTransitionHandler, runProjectTask, transitionProjectContainer } from "./project-execution-gate.ts";

test("a shared MCP startup can apply a container transition without waiting on itself or its callers", { timeout: 2000 }, async () => {
  const scope = "mcp-pending-boundary", id = "pending-boundary", ownerId = "pending-owner";
  const unregister = registerProjectContainerTransitionHandler(async (_project, apply) => {
    await invalidateSharedMcpRuntimesForScope(scope, { preservePendingStarts: true });
    await apply();
  }, scope);
  let starts = 0;
  const start = async () => {
    starts++;
    await transitionProjectContainer(scope, async () => {});
    return { ready: true };
  };
  try {
    const leases = await Promise.all([1, 2].map(() => runProjectTask(scope,
      () => acquireSharedMcpRuntimeTask({ id, ownerId, scope, start, stop: async () => {} }))));
    assert.equal(starts, 1);
    for (const lease of leases) { assert.deepEqual(lease.value, { ready: true }); lease.release(); }
  } finally { unregister(); await releaseSharedMcpRuntimesForOwner(ownerId); }
});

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

test("scope invalidation waits for submitted MCP tasks before stopping the shared runtime", async () => {
  const id = `shared-task-drain-${process.pid}-${Date.now()}`;
  const ownerId = `${id}:owner`;
  let stopped = false;
  const lease = await acquireSharedMcpRuntimeTask({
    id, ownerId, scope: "project-a", start: async () => ({ id }),
    stop: async value => { assert.equal(value.id, id); stopped = true; }
  });
  const invalidation = invalidateSharedMcpRuntimesForScope("project-a");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, false);
  lease.release();
  await invalidation;
  assert.equal(stopped, true);
});

test("calls submitted during a boundary switch wait and reconnect on the new runtime generation", async () => {
  const id = `shared-task-reconnect-${process.pid}-${Date.now()}`;
  const ownerId = `${id}:owner`;
  let starts = 0, stops = 0;
  const start = async () => ({ generation: ++starts });
  const stop = async () => { stops++; };
  const first = await acquireSharedMcpRuntimeTask({ id, ownerId, scope: "project-b", start, stop });
  const switching = invalidateSharedMcpRuntimesForScope("project-b");
  const next = acquireSharedMcpRuntimeTask({ id, ownerId, scope: "project-b", start, stop });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(starts, 1);
  first.release();
  await switching;
  const second = await next;
  assert.deepEqual(second.value, { generation: 2 });
  assert.equal(stops, 1);
  second.release();
  await releaseSharedMcpRuntimesForOwner(ownerId);
  assert.equal(stops, 2);
});

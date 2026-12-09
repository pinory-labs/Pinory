import assert from "node:assert/strict";
import { test } from "node:test";
import { withBotWorkerStartup } from "./task-launch.ts";
import { botContainerCpuCores } from "../security/sandbox/task-workspace.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("Bot worker startup capacity is scoped to the pool, and waiting cancellation does not consume it", { timeout: 3000 }, async () => {
  const signal = new AbortController().signal, cancelled = new AbortController();
  const starts = Array.from({ length: botContainerCpuCores }, deferred);
  const running = starts.map(start => withBotWorkerStartup("project-a", signal, () => start.promise));
  const abandoned = withBotWorkerStartup("project-a", cancelled.signal, async () => assert.fail("cancelled start was admitted"));
  const rejected = assert.rejects(abandoned, { name: "AbortError" });
  const entered = deferred();
  const remaining = withBotWorkerStartup("project-a", signal, async () => entered.resolve());
  assert.equal(await withBotWorkerStartup("project-b", signal, async () => "independent"), "independent");
  cancelled.abort();
  await rejected;
  starts[0]!.resolve();
  await entered.promise;
  for (const start of starts) start.resolve();
  await Promise.all([...running, remaining]);
});

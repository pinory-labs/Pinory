import assert from "node:assert/strict";
import test from "node:test";
import { removeContainer } from "./container-cleanup.ts";
import { assertContainerEngineReady, type ContainerCommandResult } from "./container-command.ts";

test("container cleanup waits for Docker's automatic --rm removal", async () => {
  const calls: string[][] = [];
  const results = [
    { code: 1, stderr: "removal of container pinory-test is already in progress" },
    { code: 1, stderr: "Error: No such container: pinory-test" }
  ];
  await removeContainer("docker", "pinory-test", async (_runtime, args) => {
    calls.push(args);
    return results.shift()!;
  }, async () => {});
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["rm", "-f", "pinory-test"]);
  assert.deepEqual(calls[1], ["inspect", "--type", "container", "pinory-test"]);
});

test("container cleanup accepts an already absent container", async () => {
  await removeContainer("docker", "pinory-test", async () => ({
    code: 1, stderr: "Error: No such container: pinory-test"
  }));
});

test("container cleanup preserves unrelated Docker failures", async () => {
  await assert.rejects(removeContainer("docker", "pinory-test", async () => ({
    code: 1, stderr: "permission denied"
  })), /permission denied/);
});

test("cleanup confirms absence after a removal command times out", async () => {
  const calls: string[][] = [];
  const results: ContainerCommandResult[] = [
    { code: null, stderr: "", timedOut: true },
    { code: 1, stderr: "Error: No such container: pinory-test" }
  ];
  await removeContainer("docker", "pinory-test", async (_runtime, args) => { calls.push(args); return results.shift()!; });
  assert.deepEqual(calls, [["rm", "-f", "pinory-test"], ["inspect", "--type", "container", "pinory-test"]]);
});

test("an unresponsive engine never counts as successful cleanup", async () => {
  await assert.rejects(removeContainer("docker", "pinory-test", async () => ({ code: null, stderr: "", timedOut: true })), /容器引擎无响应.*尚未确认任务停止/);
});

test("a timed-out removal is retried when the container still exists", async () => {
  const results: ContainerCommandResult[] = [
    { code: null, stderr: "", timedOut: true },
    { code: 0, stderr: "" },
    { code: 0, stderr: "" }
  ];
  await removeContainer("docker", "pinory-test", async () => results.shift()!, async () => {});
  assert.equal(results.length, 0);
});

test("engine readiness fails before startup and can recover on the next attempt", async () => {
  const calls: string[][] = [];
  const results: ContainerCommandResult[] = [{ code: null, stderr: "", timedOut: true }, { code: 0, stderr: "" }];
  const run = async (_runtime: import("./container-engine.ts").ContainerRuntime, args: string[]) => { calls.push(args); return results.shift()!; };
  await assert.rejects(assertContainerEngineReady("docker", run), /容器引擎检测超时.*不会启动项目任务/);
  await assertContainerEngineReady("docker", run);
  assert.deepEqual(calls, [
    ["version", "--format", "{{.Server.Version}}"],
    ["version", "--format", "{{.Server.Version}}"],
  ]);
});

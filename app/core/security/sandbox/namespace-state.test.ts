import test from "node:test";
import assert from "node:assert/strict";
import { inspectContainerNamespace } from "./namespace-state.ts";

test("container namespace recovery requires a positive daemon proof of absence", async () => {
  const id = "fee74f3b945c";
  assert.equal(await inspectContainerNamespace("docker", id, async () => ({ code: 0, stderr: "" })), "present");
  assert.equal(await inspectContainerNamespace("docker", id, async () => ({ code: 1, stderr: `Error: No such object: ${id}` })), "absent");
  assert.equal(await inspectContainerNamespace("podman", id, async () => ({ code: 1, stderr: `Error: No such container: ${id}` })), "absent");
  for (const stderr of ["permission denied", "cannot connect to Docker daemon", "No such object: aaaaaaaaaaaa"]) {
    assert.equal(await inspectContainerNamespace("docker", id, async () => ({ code: 1, stderr })), "unknown");
  }
  assert.equal(await inspectContainerNamespace("docker", "--bad", async () => { throw new Error("must not execute"); }), "unknown");
});

test("task namespace checks one supervisor identity and fails closed on unknown replies", async () => {
  const container = "fee74f3b945c", task = "11111111-2222-3333-4444-555555555555";
  for (const state of ["present", "absent", "unknown", "garbage"]) {
    const calls: string[][] = [];
    const result = await inspectContainerNamespace("docker", `${container}-${task}`, async (_, args) => {
      calls.push(args);
      return { code: 0, stderr: "", stdout: args[0] === "inspect" ? "[]" : state };
    }, "/pinory/runtime/node/bin/node");
    assert.equal(result, ["present", "absent"].includes(state) ? state : "unknown");
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1]!.slice(0, 4), ["exec", container, "/pinory/runtime/node/bin/node", "-e"]);
    assert.equal(calls[1]!.at(-1), task);
    assert.doesNotMatch(calls[1]![4]!, /readdir|docker/);
  }
});

test("container restart proves the previous execution absent even when its container ID is unchanged", async () => {
  const run = async () => ({ code: 0, stderr: "", stdout: JSON.stringify([{ State: { StartedAt: "2026-11-12T01:27:33Z" } }]) });
  assert.equal(await inspectContainerNamespace("docker", "fee74f3b945c", run, undefined, "2026-11-11T23:47:12Z"), "absent");
  assert.equal(await inspectContainerNamespace("docker", "fee74f3b945c", run, undefined, "2026-11-12T01:28:12Z"), "present");
});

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

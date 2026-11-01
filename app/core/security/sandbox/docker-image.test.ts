import assert from "node:assert/strict";
import test from "node:test";
import type { RunContainerCommand } from "./container-command.ts";
import { DEFAULT_SUPERVISOR_IMAGE, ensureContainerImage } from "./docker.ts";
import type { ContainerEngine } from "./container-engine.ts";

const engine: ContainerEngine = { name: "docker", executable: "docker-fixture" };

function fakeRunner(handler: (args: string[]) => Promise<{ code: number | null; stderr: string; stdout?: string; timedOut?: boolean }> | { code: number | null; stderr: string; stdout?: string; timedOut?: boolean }) {
  const calls: string[][] = [];
  const run: RunContainerCommand = async (_runtime, args) => {
    calls.push(args);
    return handler(args);
  };
  return { calls, run };
}

test("default Supervisor image is built locally and its contract is verified", async () => {
  const { calls, run } = fakeRunner(args => {
    if (args[0] === "image" && args[1] === "inspect" && args[2] !== "--format")
      return { code: 1, stderr: `Error: No such image: ${DEFAULT_SUPERVISOR_IMAGE}` };
    if (args[0] === "build") return { code: 0, stderr: "" };
    if (args[0] === "image" && args[2] === "--format") return { code: 0, stdout: "2", stderr: "" };
    throw new Error(`Unexpected container command: ${args.join(" ")}`);
  });

  await ensureContainerImage({ ...engine, executable: "docker-fixture-default" }, DEFAULT_SUPERVISOR_IMAGE, run);
  assert.equal(calls.filter(args => args[0] === "build").length, 1);
  assert.equal(calls.some(args => args[0] === "pull"), false);
});

test("custom image pull failure never falls back to Pinory's Dockerfile", async () => {
  const { calls, run } = fakeRunner(args => {
    if (args[0] === "image" && args[1] === "inspect" && args[2] !== "--format")
      return { code: 1, stderr: "Error: No such image: registry.example.test/custom:2" };
    if (args[0] === "pull") return { code: 1, stderr: "registry unavailable" };
    throw new Error(`Unexpected container command: ${args.join(" ")}`);
  });

  await assert.rejects(ensureContainerImage({ ...engine, executable: "docker-fixture-pull-failure" }, "registry.example.test/custom:2", run), /自定义隔离镜像拉取失败/);
  assert.equal(calls.some(args => args[0] === "build"), false);
});

test("concurrent image preparations are isolated by engine and image", async () => {
  const { calls, run } = fakeRunner(async args => {
    await new Promise(resolve => setTimeout(resolve, 5));
    if (args[0] === "image" && args[1] === "inspect" && args[2] !== "--format")
      return { code: 1, stderr: `Error: No such image: ${args.at(-1)}` };
    if (args[0] === "pull") return { code: 0, stderr: "" };
    if (args[0] === "image" && args[2] === "--format") return { code: 0, stdout: "2", stderr: "" };
    throw new Error(`Unexpected container command: ${args.join(" ")}`);
  });
  const firstRuntime = { ...engine, executable: "docker-fixture-parallel" };

  await Promise.all([
    ensureContainerImage(firstRuntime, "registry.example.test/one:2", run),
    ensureContainerImage(firstRuntime, "registry.example.test/two:2", run),
    ensureContainerImage({ ...firstRuntime, executable: "docker-fixture-other-engine" }, "registry.example.test/one:2", run)
  ]);
  assert.equal(calls.filter(args => args[0] === "pull").length, 3);
});

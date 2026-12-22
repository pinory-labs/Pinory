import assert from "node:assert/strict";
import test from "node:test";
import type { RunContainerCommand } from "./container-command.ts";
import { DEFAULT_SUPERVISOR_IMAGE, ensureContainerImage, isContainerImageUnavailable, runnerImageBuildArguments } from "./docker.ts";
import type { ContainerEngine } from "./container-engine.ts";

const engine: ContainerEngine = { name: "docker", executable: "docker-fixture" };

test("automatic Runner builds share release mirror overrides", () => {
  assert.deepEqual(runnerImageBuildArguments({
    PINORY_DOCKER_NODE_IMAGE: " registry.example.test/library/node:22 ",
    PINORY_DOCKER_RUNNER_BASE_IMAGE: "registry.example.test/library/debian:bookworm-slim",
    PINORY_DOCKER_FILE_PROTOCOL_BUILDER_IMAGE: "registry.example.test/library/golang:1.27-alpine",
    PINORY_DOCKER_GO_PROXY: "https://go.example.test,direct",
    PINORY_DOCKER_DEBIAN_MIRROR: "https://packages.example.test/debian",
    PINORY_DOCKER_DEBIAN_SECURITY_MIRROR: "https://packages.example.test/debian-security"
  }), [
    "--build-arg", "NODE_IMAGE=registry.example.test/library/node:22",
    "--build-arg", "RUNNER_BASE_IMAGE=registry.example.test/library/debian:bookworm-slim",
    "--build-arg", "FILE_PROTOCOL_BUILDER_IMAGE=registry.example.test/library/golang:1.27-alpine",
    "--build-arg", "FILE_PROTOCOL_GOPROXY=https://go.example.test,direct",
    "--build-arg", "DEBIAN_MIRROR=https://packages.example.test/debian",
    "--build-arg", "DEBIAN_SECURITY_MIRROR=https://packages.example.test/debian-security"
  ]);
  assert.deepEqual(runnerImageBuildArguments({ PINORY_DOCKER_NODE_IMAGE: " " }), []);
});

test("only a missing image invalidates a previously validated Runner image", () => {
  assert.equal(isContainerImageUnavailable(new Error("Error response from daemon: No such image: pinory-runner")), true);
  assert.equal(isContainerImageUnavailable(new Error("network timeout while resolving Docker Hub")), false);
  assert.equal(isContainerImageUnavailable(new Error("task authorization denied")), false);
});

function fakeRunner(handler: (args: string[]) => Promise<{ code: number | null; stderr: string; stdout?: string; timedOut?: boolean }> | { code: number | null; stderr: string; stdout?: string; timedOut?: boolean }) {
  const calls: string[][] = [];
  const run: RunContainerCommand = async (_runtime, args) => {
    calls.push(args);
    return handler(args);
  };
  return { calls, run };
}

test("a cached Supervisor image is used without building or pulling", async () => {
  const { calls, run } = fakeRunner(args => ({ code: 0, stdout: args[2] === "--format" ? "6" : "[]", stderr: "" }));
  await ensureContainerImage({ ...engine, executable: "docker-fixture-cached" }, DEFAULT_SUPERVISOR_IMAGE, run);
  assert.equal(calls.length, 1, "one targeted inspection checks both existence and the Supervisor version");
  await ensureContainerImage({ ...engine, executable: "docker-fixture-cached" }, DEFAULT_SUPERVISOR_IMAGE, run);
  assert.equal(calls.length, 1, "a validated image is not inspected on every task start");
});

test("default Supervisor image is built locally and its contract is verified", async () => {
  let built = false;
  const { calls, run } = fakeRunner(args => {
    if (args[0] === "image" && args[2] === "--format")
      return built ? { code: 0, stdout: "6", stderr: "" } : { code: 1, stderr: `Error: No such image: ${DEFAULT_SUPERVISOR_IMAGE}` };
    if (args[0] === "build") { built = true; return { code: 0, stderr: "" }; }
    throw new Error(`Unexpected container command: ${args.join(" ")}`);
  });

  await ensureContainerImage({ ...engine, executable: "docker-fixture-default" }, DEFAULT_SUPERVISOR_IMAGE, run);
  assert.equal(calls.filter(args => args[0] === "build").length, 1);
  assert.equal(calls.some(args => args[0] === "pull"), false);
});

test("custom image pull failure never falls back to Pinory's Dockerfile", async () => {
  const { calls, run } = fakeRunner(args => {
    if (args[0] === "image" && args[1] === "inspect" && args[2] === "--format")
      return { code: 1, stderr: "Error: No such image: registry.example.test/custom:2" };
    if (args[0] === "pull") return { code: 1, stderr: "registry unavailable" };
    throw new Error(`Unexpected container command: ${args.join(" ")}`);
  });

  await assert.rejects(ensureContainerImage({ ...engine, executable: "docker-fixture-pull-failure" }, "registry.example.test/custom:2", run), /自定义隔离镜像拉取失败/);
  assert.equal(calls.some(args => args[0] === "build"), false);
});

test("concurrent image preparations are isolated by engine and image", async () => {
  const pulled = new Set<string>();
  const calls: string[][] = [];
  const run: RunContainerCommand = async (runtime, args) => {
    calls.push(args);
    await new Promise(resolve => setTimeout(resolve, 5));
    const key = JSON.stringify([runtime, args.at(-1)]);
    if (args[0] === "image" && args[2] === "--format") return pulled.has(key)
      ? { code: 0, stdout: "6", stderr: "" } : { code: 1, stderr: `Error: No such image: ${args.at(-1)}` };
    if (args[0] === "pull") { pulled.add(key); return { code: 0, stderr: "" }; }
    throw new Error(`Unexpected container command: ${args.join(" ")}`);
  };
  const firstRuntime = { ...engine, executable: "docker-fixture-parallel" };

  await Promise.all([
    ensureContainerImage(firstRuntime, "registry.example.test/one:2", run),
    ensureContainerImage(firstRuntime, "registry.example.test/two:2", run),
    ensureContainerImage({ ...firstRuntime, executable: "docker-fixture-other-engine" }, "registry.example.test/one:2", run)
  ]);
  assert.equal(calls.filter(args => args[0] === "pull").length, 3);
});

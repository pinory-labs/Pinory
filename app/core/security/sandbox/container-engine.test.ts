import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { ContainerEngineHoldPool, containerInvocation, isContainerEngineUnavailable, mapWslPaths, parseWslDistributions, parseWslVersion, resolveRunningWslDockerEngine, wslDockerSocket, type ContainerEngineHoldChild } from "./container-engine.ts";
import { resolveWslEngineForStop, waitForWslDockerAvailability, wslDockerNeedsSetup } from "./wsl-engine.ts";

test("stopping a retained project never boots WSL or selects another running distro", async () => {
  const config = { runtime: "docker" };
  const running = (names: string) => async (args: string[]) => {
    assert.equal(args[0], "--list");
    return Buffer.from(args.includes("--running") ? names : "Ubuntu\r\nWork Linux\r\n", "utf16le");
  };
  assert.equal(await resolveRunningWslDockerEngine(config, running("")), undefined);
  assert.equal(await resolveRunningWslDockerEngine(config, running("Work Linux\r\n")), undefined);
  assert.equal((await resolveRunningWslDockerEngine(config, running("Ubuntu\r\n")))?.distribution, "Ubuntu");
  assert.equal((await resolveRunningWslDockerEngine({ ...config, wslDistribution: "Work Linux" }, running("Work Linux\r\n")))?.distribution, "Work Linux");
  await assert.rejects(resolveRunningWslDockerEngine(config, async () => { throw new Error("timeout"); }), /无法确认 WSL/);
  await assert.rejects(resolveRunningWslDockerEngine(config, async args => {
    if (args.includes("--running")) return Buffer.from("Ubuntu");
    throw new Error("discovery failed");
  }), /无法确认 WSL/);
});

test("mode switch waits for Docker readiness and never probes a stopped WSL distribution", async () => {
  const engine = { name: "docker" as const, executable: "wsl.exe", distribution: "Ubuntu" };
  assert.equal(await resolveWslEngineForStop(async () => undefined, async () => assert.fail("would wake WSL")), undefined);
  let finishBoot!: (ready: boolean) => void;
  const boot = new Promise<boolean>(resolve => { finishBoot = resolve; });
  let finished = false;
  const pending = resolveWslEngineForStop(async () => engine, () => boot).then(value => { finished = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  finishBoot(true);
  assert.equal(await pending, engine);
  await assert.rejects(resolveWslEngineForStop(async () => engine, async () => false), /Docker 尚未就绪/);
  const stopped = await resolveWslEngineForStop(async config => {
    if (!config) return engine;
    assert.equal(config.wslDistribution, engine.distribution);
    return undefined;
  }, async () => false);
  assert.equal(stopped, undefined);
});

test("WSL discovery excludes Desktop and handles UTF-16 output", () => {
  assert.deepEqual(parseWslDistributions("Ubuntu\r\nPinory\r\ndocker-desktop\r\ndocker-desktop-data\r\n"), ["Ubuntu", "Pinory"]);
  assert.deepEqual(parseWslDistributions("U\0b\0u\0n\0t\0u\0\r\0\n\0"), ["Ubuntu"]);
});
test("WSL invocation reuses the distribution Docker engine and translates only host bind sources", async () => {
  const engine = { name: "docker" as const, executable: "wsl.exe", distribution: "Ubuntu" };
  let mappedSources: string[] = [];
  const command = await containerInvocation(engine, ["create", "--mount", "type=bind,source=F:/a b,target=/workspace", "--mount", "type=bind,source=D:/runtime,target=/runtime,readonly", "--mount", "type=volume,source=pinory-extension-data,target=/pinory/extension-data", "--env", "TEST=F:/unchanged", "--env", "MCP_URL=https://example.test/F:/orders?source=F:/runtime", "image"], async paths => {
    mappedSources = [...paths];
    return paths.map(path => path.startsWith("F:") ? "/mnt/f/a b" : "/mnt/d/runtime");
  });
  assert.equal(command.executable, "wsl.exe");
  assert.equal(wslDockerSocket, "unix:///var/run/docker.sock");
  assert.deepEqual(command.arguments.slice(0, 10), ["--distribution", "Ubuntu", "--user", "root", "--cd", "/", "--exec", "docker", "--host", wslDockerSocket]);
  assert.ok(command.arguments.includes("type=bind,source=/mnt/f/a b,target=/workspace"));
  assert.deepEqual(mappedSources, ["F:/a b", "D:/runtime"], "all host bind sources are sent together; volumes are excluded");
  assert.ok(command.arguments.includes("type=volume,source=pinory-extension-data,target=/pinory/extension-data"));
  assert.ok(command.arguments.includes("type=bind,source=/mnt/d/runtime,target=/runtime,readonly"));
  assert.ok(command.arguments.includes("TEST=F:/unchanged"));
  assert.ok(command.arguments.includes("MCP_URL=https://example.test/F:/orders?source=F:/runtime"), "URLs and their query strings are not filesystem paths");
});

test("native engines keep argument boundaries and do not invoke WSL", async () => {
  assert.deepEqual(await containerInvocation({ name: "podman", executable: "/usr/bin/podman" }, ["info"]), { executable: "/usr/bin/podman", arguments: ["info"] });
});

test("WSL path translation accepts asynchronous mapping without changing non-mount arguments", async () => {
  const command = await containerInvocation({ name: "docker", executable: "wsl.exe", distribution: "Ubuntu" },
    ["create", "--mount", "type=bind,source=F:/project,target=/workspace", "--env", "PATH=C:/not-a-path", "image"], async paths => {
      await new Promise(resolve => setTimeout(resolve, 1));
      return paths.map(() => "/mnt/f/project");
    });
  assert.ok(command.arguments.includes("type=bind,source=/mnt/f/project,target=/workspace"));
  assert.ok(command.arguments.includes("PATH=C:/not-a-path"));
});

test("concurrent WSL path lookups share one asynchronous conversion", async () => {
  let calls = 0;
  const run = async (_args: string[], _timeout: number, input?: string) => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 5));
    return Buffer.from((input ?? "").split("\n").filter(Boolean).map(path => path.replace("F:/", "/mnt/f/")).join("\n") + "\n");
  };
  const [first, second] = await Promise.all([
    mapWslPaths(["F:/pinory-async-map/project", "F:/pinory-async-map/runtime"], "pinory-async-map-test", run),
    mapWslPaths(["F:/pinory-async-map/project"], "pinory-async-map-test", run),
  ]);
  assert.deepEqual(first, ["/mnt/f/pinory-async-map/project", "/mnt/f/pinory-async-map/runtime"]);
  assert.deepEqual(second, ["/mnt/f/pinory-async-map/project"]);
  assert.equal(calls, 1);
});

test("only explicit Docker or WSL transport failures invalidate engine readiness", () => {
  assert.equal(isContainerEngineUnavailable(new Error("Cannot connect to the Docker daemon at unix:///var/run/docker.sock")), true);
  assert.equal(isContainerEngineUnavailable(new Error("无法检测项目环境：引擎超时")), true);
  assert.equal(isContainerEngineUnavailable(new Error("connect ECONNREFUSED database.example:1433")), false);
  assert.equal(isContainerEngineUnavailable(new Error("file is outside the authorized project roots")), false);
});

test("WSL version detection supports spaces and localized status labels", () => {
  assert.equal(parseWslVersion("  NAME STATE VERSION\n* Ubuntu Running 2\n  My Linux 已停止 1\n", "Ubuntu"), 2);
  assert.equal(parseWslVersion("  My Linux 已停止 1\n", "My Linux"), 1);
  assert.equal(parseWslVersion("  Ubuntu Running 2\n", "Missing"), undefined);
});

test("backend and project leases share one WSL keepalive until the final release", () => {
  const children: Array<EventEmitter & { stdin: EventEmitter & { ended?: boolean; end(): void; unref(): void }; unref(): void }> = [];
  const pool = new ContainerEngineHoldPool(() => {
    const child = new EventEmitter() as EventEmitter & { stdin: EventEmitter & { ended?: boolean; end(): void; unref(): void }; unref(): void };
    child.stdin = new EventEmitter() as EventEmitter & { ended?: boolean; end(): void; unref(): void };
    child.stdin.end = () => { child.stdin.ended = true; };
    child.stdin.unref = () => {};
    child.unref = () => {};
    children.push(child);
    return child as unknown as ContainerEngineHoldChild;
  });
  const engine = { name: "docker" as const, executable: "wsl.exe", distribution: "Ubuntu" };
  const backend = pool.hold(engine);
  const project = pool.hold(engine);
  assert.equal(children.length, 1);
  assert.equal(pool.isHeld(engine), true);
  backend();
  assert.equal(pool.isHeld(engine), true, "stopping a project does not release the backend lease");
  project();
  project();
  assert.equal(children[0]!.stdin.ended, true);
  assert.equal(pool.isHeld(engine), false);

  const replacement = pool.hold(engine);
  assert.equal(children.length, 2);
  children[1]!.emit("exit", 0);
  assert.equal(pool.isHeld(engine), false, "an externally stopped WSL distro invalidates its keepalive");
  replacement();
});

test("WSL prewarm waits for Docker to finish booting before claiming readiness", async () => {
  let probes = 0;
  const ready = await waitForWslDockerAvailability(async () => {
    probes++;
    return probes < 3
      ? { code: 1, stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" }
      : { code: 0, stderr: "" };
  }, { timeoutMs: 1000, intervalMs: 1 });
  assert.equal(ready, true);
  assert.equal(probes, 3);
});

test("WSL prewarm fails quickly when Docker is not installed in the selected distribution", async () => {
  let probes = 0;
  const ready = await waitForWslDockerAvailability(async () => {
    probes++;
    return { code: 127, stderr: "/bin/sh: docker: not found" };
  }, { timeoutMs: 1000, intervalMs: 1 });
  assert.equal(ready, false);
  assert.equal(probes, 1);
});

test("WSL cold-start probe can use the remaining readiness deadline", async () => {
  const ready = await waitForWslDockerAvailability(async timeoutMs => {
    assert.ok(timeoutMs > 30_000 && timeoutMs <= 60_000, "a cold WSL launch must get the Docker startup budget");
    return { code: 0, stderr: "" };
  });
  assert.equal(ready, true);
});

test("a slow or broken WSL transport never authorizes installation or distribution restart", () => {
  assert.equal(wslDockerNeedsSetup({ code: null, stderr: "Cannot connect to the Docker daemon", timedOut: true }), false);
  assert.equal(wslDockerNeedsSetup({ code: -1, stderr: "", stdout: "Wsl/Service/E_UNEXPECTED" }), false);
  assert.equal(wslDockerNeedsSetup({ code: 1, stderr: "template parsing error: unsupported field" }), false);
  assert.equal(wslDockerNeedsSetup({ code: 0, stderr: "", stdout: "29.4.3" }), false);
  assert.equal(wslDockerNeedsSetup({ code: 127, stderr: "/bin/sh: docker: not found" }), true);
  assert.equal(wslDockerNeedsSetup({ code: 1, stderr: "Cannot connect to the Docker daemon at unix:///var/run/docker.sock" }), true);
});

import assert from "node:assert/strict";
import test from "node:test";
import { containerInvocation, parseWslDistributions, parseWslVersion, wslDockerSocket } from "./container-engine.ts";

test("WSL discovery excludes Desktop and handles UTF-16 output", () => {
  assert.deepEqual(parseWslDistributions("Ubuntu\r\nPinory\r\ndocker-desktop\r\ndocker-desktop-data\r\n"), ["Ubuntu", "Pinory"]);
  assert.deepEqual(parseWslDistributions("U\0b\0u\0n\0t\0u\0\r\0\n\0"), ["Ubuntu"]);
});
test("WSL invocation reuses the distribution Docker engine and translates only host mount sources", () => {
  const engine = { name: "docker" as const, executable: "wsl.exe", distribution: "Ubuntu" };
  const command = containerInvocation(engine, ["create", "--mount", "type=bind,source=F:/a b,target=/workspace", "--env", "TEST=F:/unchanged", "image"], _path => "/mnt/f/a b");
  assert.equal(command.executable, "wsl.exe");
  assert.equal(wslDockerSocket, "unix:///var/run/docker.sock");
  assert.deepEqual(command.arguments.slice(0, 8), ["--distribution", "Ubuntu", "--user", "root", "--exec", "docker", "--host", wslDockerSocket]);
  assert.ok(command.arguments.includes("type=bind,source=/mnt/f/a b,target=/workspace"));
  assert.ok(command.arguments.includes("TEST=F:/unchanged"));
});
test("native engines keep argument boundaries and do not invoke WSL", () => {
  assert.deepEqual(containerInvocation({ name: "podman", executable: "/usr/bin/podman" }, ["info"]), { executable: "/usr/bin/podman", arguments: ["info"] });
});

test("WSL version detection supports spaces and localized status labels", () => {
  assert.equal(parseWslVersion("  NAME STATE VERSION\n* Ubuntu Running 2\n  My Linux 已停止 1\n", "Ubuntu"), 2);
  assert.equal(parseWslVersion("  My Linux 已停止 1\n", "My Linux"), 1);
  assert.equal(parseWslVersion("  Ubuntu Running 2\n", "Missing"), undefined);
});

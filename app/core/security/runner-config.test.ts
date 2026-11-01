import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_SUPERVISOR_IMAGE, RunnerConfigStore, effectiveRunnerConfig, parseRunnerProbeTarget, validateRunnerConfig } from "./runner-config.ts";

test("container configuration persists and rejects command injection or invalid runtime", () => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-runner-config-"));
  try {
    const file = join(directory, "runner.json"), store = new RunnerConfigStore(file);
    assert.deepEqual(store.read(), { runtime: "auto", image: DEFAULT_SUPERVISOR_IMAGE, network: "bridge", dnsServers: [], probeTarget: "" });
    store.save({ runtime: "podman", image: " registry.example/pinory:local " });
    assert.deepEqual(new RunnerConfigStore(file).read(), { runtime: "podman", image: "registry.example/pinory:local", network: "bridge", dnsServers: [], probeTarget: "" });
    const workerStore = new RunnerConfigStore(file);
    workerStore.read();
    store.save({ runtime: "podman", image: "pinory:updated" });
    assert.equal(workerStore.read().image, "pinory:updated", "Existing workers must observe newly saved host configuration");
    for (const value of ["--privileged", "image;whoami", "image name", "image\n--network=host"]) assert.throws(() => validateRunnerConfig({ runtime: "docker", image: value }));
    assert.throws(() => validateRunnerConfig({ runtime: "docker", image: "pinory", network: "agents;whoami" }));
    assert.equal(validateRunnerConfig({ runtime: "docker", image: "pinory", network: "host" }).network, "host");
    assert.throws(() => validateRunnerConfig({ runtime: "docker", image: "pinory", dnsServers: ["resolver.example"] }));
    assert.throws(() => validateRunnerConfig({ runtime: "docker", image: "pinory", probeTarget: "db.example:99999" }));
    assert.deepEqual(parseRunnerProbeTarget("[fd00::1]:1433"), { host: "fd00::1", port: 1433 });
    assert.throws(() => store.save({ runtime: "powershell", image: "test" }));
    assert.equal(store.read().runtime, "podman");
    writeFileSync(file, "not-json");
    assert.throws(() => new RunnerConfigStore(file).read());
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("deployment environment overrides saved container configuration", () => {
  const names = ["PINORY_CONTAINER_RUNTIME", "PINORY_CONTAINER_IMAGE", "PINORY_CONTAINER_NETWORK", "PINORY_CONTAINER_DNS", "PINORY_CONTAINER_PROBE_TARGET"];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    process.env.PINORY_CONTAINER_RUNTIME = "docker";
    process.env.PINORY_CONTAINER_IMAGE = "pinory:test";
    process.env.PINORY_CONTAINER_NETWORK = "agents";
    process.env.PINORY_CONTAINER_DNS = "100.64.0.1,fd00::1";
    process.env.PINORY_CONTAINER_PROBE_TARGET = "db.internal:1433";
    const effective = effectiveRunnerConfig();
    assert.equal(effective.runtime, "docker"); assert.equal(effective.image, "pinory:test");
    assert.equal(effective.network, "agents"); assert.deepEqual(effective.dnsServers, ["100.64.0.1", "fd00::1"]);
    assert.equal(effective.probeTarget, "db.internal:1433");
    assert.deepEqual(effective.overridden, { runtime: true, image: true, network: true, dnsServers: true, probeTarget: true });
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name]!;
    }
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RunnerConfigStore, effectiveRunnerConfig, validateRunnerConfig } from "./runner-config.ts";

test("container configuration persists and rejects command injection or invalid runtime", () => {
  const directory = mkdtempSync(join(tmpdir(), "pinory-runner-config-"));
  try {
    const file = join(directory, "runner.json"), store = new RunnerConfigStore(file);
    assert.deepEqual(store.read(), { runtime: "auto", image: "" });
    store.save({ runtime: "podman", image: " registry.example/pinory:local " });
    assert.deepEqual(new RunnerConfigStore(file).read(), { runtime: "podman", image: "registry.example/pinory:local" });
    const workerStore = new RunnerConfigStore(file);
    workerStore.read();
    store.save({ runtime: "podman", image: "pinory:updated" });
    assert.equal(workerStore.read().image, "pinory:updated", "Existing workers must observe newly saved host configuration");
    for (const value of ["--privileged", "image;whoami", "image name", "image\n--network=host"]) assert.throws(() => validateRunnerConfig({ runtime: "docker", image: value }));
    assert.throws(() => store.save({ runtime: "powershell", image: "test" }));
    assert.equal(store.read().runtime, "podman");
    writeFileSync(file, "not-json");
    assert.throws(() => new RunnerConfigStore(file).read());
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("deployment environment overrides saved container configuration", () => {
  const runtime = process.env.PINORY_CONTAINER_RUNTIME, image = process.env.PINORY_CONTAINER_IMAGE;
  try {
    process.env.PINORY_CONTAINER_RUNTIME = "docker";
    process.env.PINORY_CONTAINER_IMAGE = "pinory:test";
    const effective = effectiveRunnerConfig();
    assert.equal(effective.runtime, "docker"); assert.equal(effective.image, "pinory:test");
    assert.deepEqual(effective.overridden, { runtime: true, image: true });
  } finally {
    if (runtime === undefined) delete process.env.PINORY_CONTAINER_RUNTIME; else process.env.PINORY_CONTAINER_RUNTIME = runtime;
    if (image === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = image;
  }
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { stopProjectPluginServicesForPlugin } from "./plugin-supervisor.ts";

type TestProjectService = {
  pluginId: string;
  serviceId: string;
  cwd: string;
  entryPath: string;
  modulePromise: Promise<Record<string, unknown>>;
  startPromise: Promise<void>;
  stopName?: string;
  stopping?: boolean;
};

test("strict plugin shutdown keeps an uninterruptible project service tracked", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "piagentui-plugin-supervisor-"));
  const service: TestProjectService = {
    pluginId: "demo",
    serviceId: "worker",
    cwd: resolve(projectDir),
    entryPath: join(projectDir, "worker.mjs"),
    modulePromise: Promise.resolve({}),
    startPromise: Promise.resolve()
  };
  const key = `${resolve(projectDir).toLowerCase()}|demo|worker`;
  const registry = new Map<string, TestProjectService>([[key, service]]);
  const globals = globalThis as typeof globalThis & {
    __piAgentUiProjectPluginServices?: Map<string, TestProjectService>;
  };
  globals.__piAgentUiProjectPluginServices = registry;

  try {
    await assert.rejects(
      stopProjectPluginServicesForPlugin(projectDir, "demo", "reload"),
      /Failed to stop project services.*stop handler/is
    );
    assert.equal(registry.get(key), service);
    assert.equal(service.stopping, false);
  } finally {
    registry.clear();
    delete globals.__piAgentUiProjectPluginServices;
    rmSync(projectDir, { recursive: true, force: true });
  }
});

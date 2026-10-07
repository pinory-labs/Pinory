import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { assertProjectPluginServiceExecutionAllowed, stopProjectPluginServicesForPlugin } from "./plugin-supervisor.ts";

type TestProjectService = {
  extensionKind: "app" | "plugin";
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
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-supervisor-"));
  const service: TestProjectService = {
    extensionKind: "plugin",
    pluginId: "demo",
    serviceId: "worker",
    cwd: resolve(projectDir),
    entryPath: join(projectDir, "worker.mjs"),
    modulePromise: Promise.resolve({}),
    startPromise: Promise.resolve()
  };
  const key = `${resolve(projectDir).toLowerCase()}|plugin|demo|worker`;
  const registry = new Map<string, TestProjectService>([[key, service]]);
  const globals = globalThis as typeof globalThis & {
    __pinoryProjectPluginServices?: Map<string, TestProjectService>;
  };
  globals.__pinoryProjectPluginServices = registry;

  try {
    await assert.rejects(
      stopProjectPluginServicesForPlugin(projectDir, "demo", "reload"),
      /Failed to stop project services.*stop handler/is
    );
    assert.equal(registry.get(key), service);
    assert.equal(service.stopping, false);
  } finally {
    registry.clear();
    delete globals.__pinoryProjectPluginServices;
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("strict mode refuses to load project plugin services in the host process", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "pinory-plugin-strict-"));
  try {
    mkdirSync(join(projectDir, ".pi"), { recursive: true });
    writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ pinory: { executionProfile: "isolated-strict" } }));
    assert.throws(
      () => assertProjectPluginServiceExecutionAllowed(projectDir, "demo", "worker"),
      /尚未接入 Runner worker|isolated-strict/
    );
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

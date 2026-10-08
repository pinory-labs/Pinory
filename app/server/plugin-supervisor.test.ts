import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { assertProjectPluginServiceExecutionAllowed, stopProjectPluginServicesForPlugin, stopProjectExtensionServices } from "./plugin-supervisor.ts";
import { createExtensionHostApi, type PinoryHostApi } from "../core/extension-host-api.ts";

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
  hostApi?: PinoryHostApi;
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

test("stopping a disabled App uses its retained host and does not stop a same-ID plugin", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pinory-app-lifecycle-"));
  const calls: string[] = [];
  const registry = new Map<string, TestProjectService>();
  const globals = globalThis as typeof globalThis & { __pinoryProjectPluginServices?: Map<string, TestProjectService> };
  try {
    for (const kind of ["app", "plugin"] as const) {
      const directory = join(cwd, ".pi", kind === "app" ? "apps" : "extensions", "demo"); mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${kind}.json`), JSON.stringify({ id: "demo", name: kind, ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Demo", entry: "index.html", server: "main", resourceUri: "ui://fixture/main.html",  instanceScope: "project" }] } : {}) }));
      writeFileSync(join(directory, "index.html"), "<html></html>");
    }
    const settings = join(cwd, ".pi", "settings.json");
    writeFileSync(settings, JSON.stringify({ plugins: { entries: { demo: { enabled: true } } }, apps: { entries: { demo: { enabled: true } } } }));
    for (const kind of ["app", "plugin"] as const) {
      const hostApi = createExtensionHostApi({ extensionId: "demo", extensionKind: kind, cwd });
      registry.set(`${resolve(cwd).toLowerCase()}|${kind}|demo|worker`, { extensionKind: kind, pluginId: "demo", serviceId: "worker", cwd: resolve(cwd), entryPath: join(cwd, "entry.mjs"), hostApi,
        startPromise: Promise.resolve(), stopName: "stop", modulePromise: Promise.resolve({ stop: async ({ pinory }: { pinory: PinoryHostApi }) => { calls.push(pinory.extensionKind); await pinory.background.stopServices(); } }) });
    }
    globals.__pinoryProjectPluginServices = registry;
    writeFileSync(settings, JSON.stringify({ plugins: { entries: { demo: { enabled: true } } }, apps: { entries: { demo: { enabled: false } } } }));
    await stopProjectExtensionServices(cwd, "demo", "app", "reload");
    assert.deepEqual(calls, ["app"]);
    assert.equal(registry.size, 1); assert.equal([...registry.values()][0]?.extensionKind, "plugin");
  } finally { registry.clear(); delete globals.__pinoryProjectPluginServices; rmSync(cwd, { recursive: true, force: true }); }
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

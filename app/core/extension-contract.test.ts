import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverExtensionResources, extensionConfigState } from "./extension-discovery.ts";
import { createExtensionHostApi } from "./extension-host-api.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { startBackgroundService, getBackgroundServiceHandle, stopBackgroundServices } from "./background-service-host.ts";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { collectMcpServerPlans } from "./mcp-plan.ts";
import { createMcpAuthorizer } from "./mcp-authorization.ts";
import { mcpServerPlanFingerprint } from "./mcp-cache.ts";
import { clearSecurityRuntime } from "./security/runtime.ts";
import { createWorkerExtensionApi } from "./security/extension-worker-api.ts";
import type { WorkerRpc } from "./security/worker-rpc.ts";

test("same-ID App and plugin keep independent configuration, data and service instances", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-extension-contract-"));
  const agent = join(root, "global", ".pi"); mkdirSync(agent, { recursive: true });
  try {
    for (const kind of ["app", "plugin"] as const) {
      const dir = join(root, ".pi", kind === "app" ? "apps" : "extensions", "sample"); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${kind}.json`), JSON.stringify({ id: "sample", name: kind,
        mcp: { servers: { echo: { transport: "stdio", command: "node", tools: [] } } },
        configSchema: { type: "object", properties: { value: { type: "string", default: "default" } } },
        ...(kind === "app" ? { mcp: { servers: { main: { transport: "streamable-http", protocolVersion: "2026-07-28", url: "http://localhost:1234/mcp" } } }, apps: [{ id: "main", label: "Sample", entry: "ui.html", server: "main", resourceUri: "ui://fixture/main.html",  instanceScope: "project" }] } : {}) }));
      writeFileSync(join(dir, "ui.html"), "<html></html>");
    }
    writeFileSync(join(agent, "settings.json"), JSON.stringify({ plugins: { entries: { sample: { config: { value: "must-not-inherit" } } } } }));
    writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ apps: { entries: { sample: { enabled: true, config: { value: "app" } } } }, plugins: { entries: { sample: { enabled: true, config: { value: "plugin" } } } } }));
    const resources = discoverExtensionResources({ cwd: root, agentDir: agent }).filter(r => r.manifest.id === "sample");
    assert.equal(resources.length, 2);
    for (const kind of ["app", "plugin"] as const) {
      const selected = discoverExtensionResources({ cwd: root, agentDir: agent, kind });
      assert.ok(selected.every(resource => resource.kind === kind));
      assert.deepEqual(selected.filter(resource => resource.manifest.id === "sample"), resources.filter(resource => resource.kind === kind));
    }
    for (const resource of resources) assert.equal(extensionConfigState(root, agent, resource).effective.value, resource.kind);
    assert.notEqual(extensionDataPath(root, "sample", "app"), extensionDataPath(root, "sample", "plugin"));
    const plans = (await collectMcpServerPlans({ cwd: root, agentDir: agent, settingsManager: SettingsManager.create(root, agent) }))
      .filter(plan => plan.pluginId === "sample");
    assert.equal(plans.length, 2);
    assert.notEqual(plans[0]!.toolPrefix, plans[1]!.toolPrefix);
    assert.notEqual(mcpServerPlanFingerprint(plans[0]!), mcpServerPlanFingerprint(plans[1]!));
    for (const plan of plans) {
      const authorize = createMcpAuthorizer(plan, root);
      const allowed = await authorize({ projectDir: root, capability: "file-read", source: "mcp", resource: join(root, "inside.txt") });
      assert.equal(allowed.request.principal.chain.at(-1)?.kind, plan.extensionKind);
      await assert.rejects(async () => authorize({ projectDir: root, capability: "file-read", source: "mcp", resource: join(root, "..", "outside.txt") }), /范围|directory|roots/);
    }
    const handles = { app: { stop() {} }, plugin: { stop() {} } };
    for (const kind of ["app", "plugin"] as const) await startBackgroundService({ cwd: root, pluginId: "sample", extensionKind: kind, serviceId: "sync", signature: "same", start: () => handles[kind] });
    await stopBackgroundServices({ cwd: root, pluginId: "sample", extensionKind: "app" });
    assert.equal(getBackgroundServiceHandle({ cwd: root, pluginId: "sample", extensionKind: "app", serviceId: "sync" }), undefined);
    assert.equal(getBackgroundServiceHandle({ cwd: root, pluginId: "sample", serviceId: "sync" }), handles.plugin);
    const app = createExtensionHostApi({ extensionId: "sample", extensionKind: "app", cwd: root });
    assert.equal("nativePath" in app.files, false);
    assert.equal("referencePath" in app.files, false);
    assert.equal(typeof app.files.path, "function");
    const own = resources.find(r => r.kind === "app")!;
    assert.ok(app.extensions.discoverResources({ cwd: root, agentDir: agent, kind: "app" }).every(item => item.kind === "app"));
    const workerCalls: Array<{ method: string; value: unknown }> = [];
    const worker = createWorkerExtensionApi({ call(method: string, value: unknown) {
      workerCalls.push({ method, value });
      if (method === "files.path") return Promise.resolve({ paths: (value as { paths: string[] }).paths.map(path => `/workspace/${path}`) });
      throw new Error("Discovery must not request a host capability");
    } } as unknown as WorkerRpc,
      { projectDir: root, pluginId: "sample", pluginPath: own.path, resource: own, config: extensionConfigState(root, agent, own), data: {},
        hostPaths: { agentDir: agent, globalModelsFile: join(agent, "models.json") } });
    assert.deepEqual(worker.api.extensions.discoverResources({ cwd: root, agentDir: agent, kind: "plugin" }), []);
    assert.deepEqual(worker.api.extensions.discoverResources({ cwd: root, agentDir: agent, kind: "app" }), [own]);
    assert.deepEqual(await worker.api.files.path({ direction: "native", paths: ["notes.md", "other.md"] }), { paths: ["/workspace/notes.md", "/workspace/other.md"] });
    assert.deepEqual(workerCalls.at(-1), { method: "files.path", value: { direction: "native", paths: ["notes.md", "other.md"] } });
    assert.equal("nativePath" in worker.api.files, false);
    assert.equal("referencePath" in worker.api.files, false);
    assert.equal(app.extensions.readManifest(resources.find(r => r.kind === "app")!.path).id, "sample");
    assert.deepEqual(await app.files.path({ direction: "native", paths: ["notes.md"] }), { paths: [join(root, "notes.md")] });
    assert.deepEqual(await app.files.path({ direction: "reference", paths: [join(root, "notes.md")] }), { paths: ["notes.md"] });
    await assert.rejects(app.security.enforceExecution({ projectDir: join(root, "outside"), source: "plugin", capability: "file-read" }), /bound to its project/);
    assert.throws(() => createExtensionHostApi({ extensionId: "missing", cwd: root }), /Extension unavailable/);
  } finally { clearSecurityRuntime(root); await stopBackgroundServices({ cwd: root }); rmSync(root, { recursive: true, force: true }); }
});
